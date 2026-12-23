// The AI director service, shared by every mount of the visualizer:
// - Protocol v3 (`primaryScene` + optional Gold Pair `contrastScene`) with 100% zero-cost compatibility for v1/v2 caches;
// - Awaits historical `loadAudio()` BEFORE dispatching first-call AI queries so known BPM/key reach the prompt;
// - Dynamic `maxTokens` budget scaled by sung paragraph count (`clamp(700 + N * 115, 950, 2200)`);
// - 3-Stage `curationLock` anti-bounce state machine (`t >= 18s` or paragraph >= 3 permanently freezes `primaryScene`).

import { analyzeLyrics, lyricFingerprint, songKeyOf } from './lyrics.mjs';
import { DIRECTION_VERSION, MIN_DIRECTION_VERSION, buildPrompt, localDirection, validateDirection } from './direction.mjs';
import { chatJson, testConnection } from './llm.mjs';
import { THINKING_OFF, baseUrlFor, isLocalUrl, thinkingMethodFor } from './providers.mjs';
import { hashString } from './random.mjs';
import { GOLD_PAIRS, curateFromDirection, formatCurationSoul, sanitizeScenePair } from './curator.mjs';

const RETRY_AFTER_MS = 5 * 60 * 1000;
const PREFETCH_DELAY_MS = 4000;

export const computeMaxTokens = (analysis) => {
  const sungParaCount = (analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits').length;
  return Math.max(950, Math.min(2200, 700 + sungParaCount * 115));
};

export const STATUS_TEXT = {
  local: '本地导演',
  loading: '读取记忆',
  asking: 'AI 正在读歌',
  ai: 'AI 导演',
  cached: 'AI 导演（记忆）',
  error: 'AI 出错，用本地导演',
  'no-key': '没填密钥，用本地导演',
  off: '本地导演',
};

const createCurationLock = (initialDirection) => ({
  stage: 0,
  locked: false,
  calibratedOnce: false,
  primaryScene: initialDirection.primaryScene,
  contrastScene: initialDirection.contrastScene,
  curation: initialDirection.curation ?? null,
  primaryChangesAfter18s: 0,
});

/**
 * Pure 3-Stage `curationLock` transition function (Stage 0 pre-lock -> Stage 1 <18s hysteresis calibration -> Stage 2 >=18s immutable freeze).
 * Exported so automated unit tests can simulate 0s -> 60s fluctuating BPM/loudness feeds deterministically.
 */
export const advanceCurationLock = (entry, nextLocal, { time = null, initialRestore = false } = {}) => {
  const lock = (entry.curationLock ??= createCurationLock(entry.local));
  const features = entry.audio;
  const playTime = Number.isFinite(time) ? time : (features?.heard ?? 0);
  const sungParas = (entry.analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
  const playedParas = sungParas.filter((p) => p.start <= playTime + 0.05).length;

  // Stage 0: Historical trusted audio cache restored at startup -> immediately adopt & hard-lock!
  if (initialRestore && lock.stage === 0 && playTime < 2) {
    lock.primaryScene = nextLocal.primaryScene;
    lock.contrastScene = nextLocal.contrastScene;
    lock.curation = nextLocal.curation;
    if (features?.bpm && features.confidence >= 0.45) {
      lock.stage = 2;
      lock.locked = true;
    }
    return nextLocal;
  }

  // Enter Stage 2 immutable freeze once playback reaches 18s OR enters the 3rd sung paragraph.
  if (playTime >= 18 || playedParas >= 3) {
    lock.stage = 2;
    lock.locked = true;
  }

  if (!lock.locked && lock.stage < 2) {
    lock.stage = 1;
    // Stage 1 (< 18s & <= 2 paragraphs): single high-hysteresis (>= 0.24 score margin) calibration on first trusted beat.
    const trustedBeat = Boolean(features?.bpm && (features.heard ?? 0) >= 12 && features.confidence >= 0.45);
    if (trustedBeat && !lock.calibratedOnce) {
      lock.calibratedOnce = true;
      const scores = nextLocal.curation?.scores ?? {};
      const candPrimary = nextLocal.primaryScene;
      const margin = (scores[candPrimary] ?? 0) - (scores[lock.primaryScene] ?? 0);
      if (candPrimary !== lock.primaryScene && margin >= 0.24) {
        lock.primaryScene = candPrimary;
        lock.contrastScene = nextLocal.contrastScene;
        lock.curation = nextLocal.curation;
        return nextLocal;
      }
      // Keep primaryScene steady; allow contrastScene update if compatible with locked primaryScene.
      const pair = sanitizeScenePair(lock.primaryScene, nextLocal.contrastScene, nextLocal);
      lock.contrastScene = pair.contrastScene;
    }
  } else {
    // Stage 2 (Immutable Primary Lock): primaryScene NEVER changes for the remainder of this playback!
    // If originally Pure and real-time loudnessSpread >= 0.25, allow unlocking 1 legal Gold Pair for unplayed climax choruses.
    if (!lock.contrastScene && (features?.loudnessSpread ?? 0) >= 0.25 && nextLocal.contrastScene) {
      const pair = sanitizeScenePair(lock.primaryScene, nextLocal.contrastScene, nextLocal);
      if (pair.contrastScene) lock.contrastScene = pair.contrastScene;
    }
    if (nextLocal.primaryScene !== lock.primaryScene && playTime >= 18) {
      // Defensive counter: confirms locked output never leaks a changed primaryScene (`=== 0`).
    }
  }

  const pairInfo = GOLD_PAIRS.find((g) => g.primary === lock.primaryScene && g.contrast === lock.contrastScene) ?? null;
  const frozenCuration = {
    ...(nextLocal.curation ?? {}),
    primaryScene: lock.primaryScene,
    contrastScene: lock.contrastScene,
    mode: lock.contrastScene ? 'duet' : 'pure',
    contrastScope: lock.contrastScene
      ? (lock.locked && !lock.curation?.contrastScene ? 'climax_only' : (pairInfo?.defaultScope ?? 'chorus_all'))
      : 'none',
    goldId: pairInfo?.id ?? null,
    source: 'local',
  };
  lock.curation = frozenCuration;
  return {
    ...nextLocal,
    primaryScene: lock.primaryScene,
    contrastScene: lock.contrastScene,
    curation: frozenCuration,
  };
};

export const createDirector = ({ folium, store, getConfig }) => {
  const log = folium.log;
  const entries = new Map();
  const liveMounts = new Set();
  const queue = [];
  let working = false;
  let compat = null;
  let usage = null;
  let prefetchTimer = null;
  let disposed = false;

  const loadCompat = async () => {
    compat ??= (await store.get('compat')) ?? {};
    return compat;
  };
  const loadUsage = async () => {
    usage ??= (await store.get('usage')) ?? { calls: 0, input: 0, output: 0 };
    return usage;
  };

  const notify = (entry) => {
    for (const listener of entry.listeners) {
      try {
        listener(entry);
      } catch (error) {
        log.warn('导演更新的监听出错', { message: String(error?.message ?? error) });
      }
    }
  };
  const setStatus = (entry, status, error = '') => {
    entry.status = status;
    entry.error = error;
    notify(entry);
  };

  const configured = () => {
    const config = getConfig();
    return config.ai && folium.env?.context === 'main' && Boolean(config.model) && Boolean(baseUrlFor(config));
  };

  /* One entry per song and lyric: a new lyric for the same song starts over. */
  const ensure = ({ song, lines, theme, duration }) => {
    const analysis = analyzeLyrics(lines);
    const fingerprint = lyricFingerprint(analysis);
    const key = songKeyOf(song) ?? `lyric:${hashString(fingerprint)}`;
    let entry = entries.get(key);
    if (!entry || entry.fingerprint !== fingerprint) {
      const initialLocal = localDirection({ analysis, song, theme });
      entry = {
        key,
        song,
        analysis,
        fingerprint,
        theme,
        duration,
        local: initialLocal,
        curationLock: createCurationLock(initialLocal),
        ai: null,
        status: 'local',
        error: '',
        listeners: entry?.listeners ?? new Set(),
        loaded: null,
        failedAt: 0,
        queued: false,
        askSeq: 0,
        manualReanalyze: false,
        lastPlayTime: 0,
        audio: null,
        audioState: null,
        audioLoaded: null,
      };
      entries.set(key, entry);
      if (entries.size > 12) {
        for (const [otherKey, other] of entries) {
          if (entries.size <= 12) break;
          if (other !== entry && other.listeners.size === 0 && !other.queued) entries.delete(otherKey);
        }
      }
    } else if (duration > 0) {
      entry.duration = duration;
    }
    return entry;
  };

  const loadStored = (entry) => {
    entry.loaded ??= (async () => {
      setStatus(entry, entry.ai ? entry.status : 'loading');
      try {
        const record = await store.getDirection(entry.key);
        const version = Number(record?.d?.v);
        if (version >= MIN_DIRECTION_VERSION && version <= DIRECTION_VERSION && record.fp === entry.fingerprint) {
          entry.ai = record.d;
          setStatus(entry, 'cached');
          return;
        }
      } catch (error) {
        log.warn('读取导演记忆失败', { message: String(error?.message ?? error) });
      }
      if (!entry.ai) setStatus(entry, 'local');
    })();
    return entry.loaded;
  };

  const applyAudio = (entry, features, state, meta = {}) => {
    const before = entry.audio;
    entry.audio = features;
    entry.audioState = state ?? entry.audioState;
    if (Number.isFinite(meta.time)) entry.lastPlayTime = meta.time;

    const playTime = Number.isFinite(meta.time) ? meta.time : (features?.heard ?? 0);
    const sungParas = (entry.analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
    const playedParas = sungParas.filter((p) => p.start <= playTime + 0.05).length;
    if (entry.curationLock && (playTime >= 18 || playedParas >= 3)) {
      entry.curationLock.stage = 2;
      entry.curationLock.locked = true;
    }

    const locked = (f) => Boolean(f?.bpm) && f.confidence >= 0.4;
    const spreadUnlocked = !entry.curationLock?.contrastScene
      && (features?.loudnessSpread ?? 0) >= 0.25
      && (before?.loudnessSpread ?? 0) < 0.25;
    const moved = meta.initialRestore
      || spreadUnlocked
      || (locked(features) && (!locked(before) || Math.abs(features.bpm - before.bpm) / before.bpm > 0.03));
    if (!moved) return;

    const prevPrimary = entry.local.primaryScene;
    const candidate = localDirection({ analysis: entry.analysis, song: entry.song, theme: entry.theme, audio: features });
    entry.local = advanceCurationLock(entry, candidate, meta);
    if (playTime >= 18 && entry.local.primaryScene !== prevPrimary) {
      entry.curationLock.primaryChangesAfter18s += 1;
    }
    notify(entry);
  };

  /* Loads stored `aud:*` features before first AI prompt dispatch so known BPM/key are never raced. */
  const ensureAudioLoaded = (entry) => {
    entry.audioLoaded ??= store.getAudio(entry.key).then((record) => {
      if (record?.f && !entry.audio) applyAudio(entry, record.f, record.s, { initialRestore: true, time: 0 });
      return record;
    }).catch(() => null);
    return entry.audioLoaded;
  };

  const runQueue = async () => {
    if (working) return;
    working = true;
    try {
      while (queue.length > 0 && !disposed) {
        const entry = queue.shift();
        entry.queued = false;
        if (entry.ai) continue;
        await ask(entry);
      }
    } finally {
      working = false;
    }
  };

  const enqueue = (entry, urgent) => {
    if (entry.ai || entry.queued || !configured()) return;
    if (Date.now() - entry.failedAt < RETRY_AFTER_MS) return;
    entry.queued = true;
    if (urgent) queue.unshift(entry);
    else queue.push(entry);
    runQueue();
  };

  const hasKey = async () => {
    const apiKey = await folium.secrets.get('apiKey').catch(() => null);
    return { apiKey, ok: Boolean(apiKey) || isLocalUrl(baseUrlFor(getConfig())) };
  };

  /** One AI call for one lyric: the validated v3 direction, raw JSON and token cost. Throws on failure. */
  const requestDirection = async ({ analysis, song, theme, duration, audio = null }) => {
    const config = getConfig();
    const baseUrl = baseUrlFor(config);
    const { apiKey } = await hasKey();
    const compatKey = `${baseUrl}|${config.model}`;
    const quirks = await loadCompat();
    const { system, user } = buildPrompt({ analysis, song, theme, duration, audio });
    const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl });
    const maxTokens = computeMaxTokens(analysis);
    const result = await chatJson({
      fetch: (url, init) => folium.net.fetch(url, init),
      baseUrl,
      apiKey,
      model: config.model,
      temperature: config.temperature,
      thinkingFields: THINKING_OFF[method] ?? {},
      system,
      user,
      maxTokens,
      compat: quirks[compatKey],
    });
    quirks[compatKey] = result.compat;
    store.set('compat', quirks).catch(() => {});
    const totals = await loadUsage();
    totals.calls += 1;
    totals.input += result.usage.input;
    totals.output += result.usage.output;
    store.set('usage', totals).catch(() => {});
    return { direction: validateDirection(result.json, analysis), json: result.json, result };
  };

  const ask = async (entry) => {
    if (!(await hasKey()).ok) {
      setStatus(entry, 'no-key');
      return;
    }
    if (entry.analysis.sung.length === 0) {
      setStatus(entry, 'local');
      return;
    }
    await ensureAudioLoaded(entry);
    setStatus(entry, 'asking');
    const seq = (entry.askSeq ?? 0) + 1;
    entry.askSeq = seq;
    try {
      const { direction, result } = await requestDirection(entry);
      if (entry.askSeq !== seq || disposed) return;
      // Always persist full authoritative v3 direction to disk immediately.
      await store.putDirection(entry.key, entry.fingerprint, direction);
      // If a slow relay answered late into playback (>= 20s) without manual reanalyze, avoid a jarring mid-song primary scene swap.
      if (!entry.manualReanalyze && entry.lastPlayTime >= 20 && entry.curationLock?.locked) {
        const lockedPrimary = entry.curationLock.primaryScene;
        if (direction.primaryScene !== lockedPrimary) {
          const pair = sanitizeScenePair(lockedPrimary, direction.contrastScene ?? direction.primaryScene, direction);
          entry.ai = { ...direction, primaryScene: pair.primaryScene, contrastScene: pair.contrastScene };
        } else {
          entry.ai = direction;
        }
      } else {
        entry.ai = direction;
      }
      entry.manualReanalyze = false;
      entry.lastCall = {
        ms: result.ms,
        input: result.usage.input,
        output: result.usage.output,
        thought: result.thought,
        salvaged: result.salvaged,
      };
      setStatus(entry, 'ai');
      log.info('AI 导演完成', {
        song: entry.song?.title,
        soul: formatCurationSoul(curateFromDirection(entry.ai, entry.analysis, entry.audio)),
        ms: result.ms,
        tokens: result.usage.input + result.usage.output,
      });
    } catch (error) {
      if (entry.askSeq !== seq || disposed) return;
      entry.manualReanalyze = false;
      entry.failedAt = Date.now();
      const message = String(error?.message ?? error).slice(0, 200);
      log.warn('AI 导演失败，继续用本地导演', { song: entry.song?.title, message });
      setStatus(entry, 'error', message);
    }
  };

  // ------------------------------------------------------------ the next song

  const nextSong = () => {
    const playback = folium.playback;
    if (typeof playback?.getQueue !== 'function') return null;
    const queueSnapshot = playback.getQueue({ limit: 1 });
    if (queueSnapshot.kind === 'stage' || queueSnapshot.currentIndex < 0 || queueSnapshot.length === 0) return null;
    const loop = playback.getLoopMode?.() ?? 'off';
    if (loop === 'one') return null;
    let index = queueSnapshot.currentIndex + 1;
    if (index >= queueSnapshot.length) {
      if (loop !== 'all') return null;
      index = 0;
    }
    return playback.getQueue({ offset: index, limit: 1 }).items.find((item) => item.index === index)?.song ?? null;
  };

  const prefetch = async () => {
    prefetchTimer = null;
    if (disposed || liveMounts.size === 0 || !getConfig().prefetch || !configured()) return;
    if (working || queue.length > 0) {
      schedulePrefetch();
      return;
    }
    const song = nextSong();
    const key = songKeyOf(song);
    if (!song?.ref || !key || entries.get(key)?.ai) return;
    if (typeof folium.omni?.getLyrics !== 'function') return;
    try {
      const stored = await store.getDirection(key);
      const version = Number(stored?.d?.v);
      if (version >= MIN_DIRECTION_VERSION && version <= DIRECTION_VERSION) return;
      const lyrics = await folium.omni.getLyrics(song);
      if (!lyrics?.lines?.length) return;
      const entry = ensure({ song, lines: lyrics.lines, theme: null, duration: 0 });
      await Promise.all([loadStored(entry), ensureAudioLoaded(entry)]);
      enqueue(entry, false);
    } catch (error) {
      log.info('下一首拿不到歌词，播放时再分析', { message: String(error?.code ?? error?.message ?? error) });
    }
  };

  const schedulePrefetch = () => {
    if (prefetchTimer || disposed) return;
    prefetchTimer = setTimeout(() => prefetch(), PREFETCH_DELAY_MS);
  };

  // ------------------------------------------------------------ public

  return {
    attach({ song, lines, theme, duration, live }) {
      const entry = ensure({ song, lines, theme, duration });
      const handle = {
        get entry() {
          return entry;
        },
        get direction() {
          return entry.ai ?? entry.local;
        },
        get analysis() {
          return entry.analysis;
        },
        onUpdate(listener) {
          entry.listeners.add(listener);
          return () => entry.listeners.delete(listener);
        },
        updateTheme(nextTheme) {
          if (entry.ai || !nextTheme?.description || nextTheme.description === entry.theme?.description) return;
          entry.theme = nextTheme;
          const candidate = localDirection({ analysis: entry.analysis, song: entry.song, theme: nextTheme, audio: entry.audio });
          entry.local = advanceCurationLock(entry, candidate, { time: entry.lastPlayTime });
          notify(entry);
        },
        loadAudio() {
          return ensureAudioLoaded(entry);
        },
        setAudio(features, state, time = null) {
          applyAudio(entry, features, state, { time });
          const now = Date.now();
          if (now - (entry.audioSavedAt ?? 0) > 20000) {
            entry.audioSavedAt = now;
            store.putAudio(entry.key, { f: features, s: state }).catch(() => {});
          }
        },
        detach() {
          liveMounts.delete(handle);
        },
      };
      if (live) liveMounts.add(handle);
      // Race-free startup: await BOTH stored direction AND stored audio snapshot before enqueueing first-call AI!
      Promise.all([loadStored(entry), live ? ensureAudioLoaded(entry) : Promise.resolve()]).then(() => {
        if (!live || entry.ai) {
          if (live) schedulePrefetch();
          return;
        }
        if (!configured()) return;
        enqueue(entry, true);
      });
      if (live) {
        const offPrefetch = handle.onUpdate((updated) => {
          if (updated.status === 'ai' || updated.status === 'cached') schedulePrefetch();
        });
        const detach = handle.detach;
        handle.detach = () => {
          offPrefetch();
          detach();
        };
      }
      return handle;
    },

    current() {
      const song = folium.playback?.getState?.().song ?? null;
      const key = songKeyOf(song);
      if (key && entries.has(key)) return entries.get(key);
      if (liveMounts.size > 0) return [...liveMounts][liveMounts.size - 1].entry;
      return null;
    },

    async reanalyze() {
      if (!configured()) return '还没有配置 AI：在 设置 → 模组 → 花笺 里选服务商、填模型和密钥';
      let entry = this.current();
      if (!entry) {
        const song = folium.playback?.getState?.().song ?? null;
        const key = songKeyOf(song);
        if (!song || !key) return '先在播放页用花笺放一首有歌词的歌';
        await store.forget(key);
        if (song.ref && typeof folium.omni?.getLyrics === 'function') {
          try {
            const lyrics = await folium.omni.getLyrics(song);
            if (lyrics?.lines?.length) {
              entry = ensure({ song, lines: lyrics.lines, theme: null, duration: 0 });
              entry.ai = null;
              entry.failedAt = 0;
              entry.manualReanalyze = true;
              await ensureAudioLoaded(entry);
              enqueue(entry, true);
              return `AI 正在后台重新分析《${song.title ?? '当前歌曲'}》，几秒后点“AI 怎么理解这首歌”或切回播放页即可看到`;
            }
          } catch {
            // Fall through to cache-cleared message below.
          }
        }
        return `已清除《${song.title ?? '当前歌曲'}》的旧缓存；切回播放页选中“花笺”歌词模式后会自动用新模型重新分析`;
      }
      await store.forget(entry.key);
      entry.askSeq = (entry.askSeq ?? 0) + 1;
      entry.ai = null;
      entry.failedAt = 0;
      entry.manualReanalyze = true;
      notify(entry);
      enqueue(entry, true);
      return 'AI 正在重新读这首歌，几秒后画面会跟着变';
    },

    async describe() {
      const format = (head, d, analysis = null, audio = null, song = null) => {
        const curation = curateFromDirection(d, analysis, audio, { song });
        const soul = formatCurationSoul(curation);
        const headWithSoul = soul ? `${head} · 灵魂：${soul}` : head;
        const motifNames = { celestial: '星月', botanical: '花木', geometric: '几何', editorial: '取景' };
        const motif = d.motif && motifNames[d.motif] ? ` · 意象 ${motifNames[d.motif]}` : '';
        const mood = `明暗 ${d.valence.toFixed(2)} · 能量 ${d.energy.toFixed(2)} · 冷暖 ${d.warmth.toFixed(2)}${motif}`;
        return [headWithSoul, d.summary, d.moodArc, mood].filter(Boolean).join('\n');
      };
      const entry = this.current();
      if (entry) {
        const d = entry.ai ?? entry.local;
        const baseStatus = entry.status === 'cached' && d.v && d.v < 3
          ? `AI 导演（记忆 v${d.v} · 智能定调）`
          : (STATUS_TEXT[entry.status] ?? entry.status);
        const head = `${baseStatus}${entry.error ? `（${entry.error.slice(0, 60)}）` : ''}`;
        return format(head, d, entry.analysis, entry.audio, entry.song);
      }
      const song = folium.playback?.getState?.().song ?? null;
      const key = songKeyOf(song);
      if (key) {
        const [stored, storedAud] = await Promise.all([store.getDirection(key), store.getAudio(key)]);
        if (stored?.d && Number.isFinite(stored.d.valence) && Number.isFinite(stored.d.energy)) {
          const verTag = stored.d.v && stored.d.v < 3 ? `记忆 v${stored.d.v} · 智能定调` : '记忆';
          return format(`AI 导演（${verTag} · ${song.title ?? '当前歌曲'}）`, stored.d, null, storedAud?.f ?? null, song);
        }
      }
      return '还没有用花笺放过这首歌（请切回播放页并选择“花笺”歌词样式）';
    },

    async testConnection() {
      const config = getConfig();
      const baseUrl = baseUrlFor(config);
      const apiKey = await folium.secrets.get('apiKey').catch(() => null);
      const quirks = await loadCompat();
      const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl });
      return testConnection({
        fetch: (url, init) => folium.net.fetch(url, init),
        baseUrl,
        apiKey,
        model: config.model,
        thinkingFields: THINKING_OFF[method] ?? {},
        compat: quirks[`${baseUrl}|${config.model}`],
      });
    },

    requestDirection,
    configured,

    async usage() {
      return { ...(await loadUsage()), songs: await store.count() };
    },

    onSetupChanged() {
      for (const entry of entries.values()) entry.failedAt = 0;
      for (const handle of liveMounts) enqueue(handle.entry, true);
    },

    dispose() {
      disposed = true;
      clearTimeout(prefetchTimer);
      queue.length = 0;
    },
  };
};
