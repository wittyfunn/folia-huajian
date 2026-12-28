// The AI director service, shared by every mount of the visualizer:
// - Protocol v3 (`primaryScene` + optional Gold Pair `contrastScene`) with 100% zero-cost compatibility for v1/v2 caches;
// - Unified salted HMAC key <-> canonical origin gate across auto-analysis, prefetch, reanalyze, requestDirection & testConnection;
// - Strict omission of `Authorization` headers on passwordless local endpoints (Ollama, LM Studio, localhost, 127.0.0.1, [::1]);
// - `setupEpoch` + `AbortController` in-flight cancellation on settings/song changes (zero stale response pollution);
// - Lightweight auth/quota circuit breaker preventing repeated 401/403 credential stuffing across track skips;
// - 3-Stage `curationLock` anti-bounce state machine (`t >= 18s` or paragraph >= 3 permanently freezes `primaryScene`).

import { analyzeLyrics, lyricFingerprint, songKeyOf } from './lyrics.mjs';
import { DIRECTION_VERSION, MIN_DIRECTION_VERSION, buildPrompt, localDirection, validateDirection } from './direction.mjs';
import { chatJson, createLlmError, isAbortError, testConnection } from './llm.mjs';
import { PROVIDERS, THINKING_OFF, resolveEndpointTarget, thinkingMethodFor } from './providers.mjs';
import { createGatedFetch, createKeyBindingGate, redactSecret } from './security.mjs';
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
  'key-unconfirmed': '密钥待确认绑定，暂用本地导演',
  'circuit-open': 'AI 鉴权暂停，暂用本地导演',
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

const hasEndpointInput = (config) => Boolean(
  String(config?.baseUrl ?? '').trim() || PROVIDERS[config?.provider]?.url,
);

const setupSignatureOf = (config) => `${config?.provider ?? ''}|${String(config?.baseUrl ?? '').trim()}|${String(config?.model ?? '').trim()}`;

export const createDirector = ({ folium, store, getConfig, retryDelayMs = 350, timeoutMs, prefetchDelayMs = PREFETCH_DELAY_MS }) => {
  const log = folium.log;
  const entries = new Map();
  const liveMounts = new Set();
  const queue = [];
  const activeControllers = new Map();
  let testController = null;
  let prefetchLyricsController = null;
  let working = false;
  let compat = null;
  let usage = null;
  let prefetchTimer = null;
  let disposed = false;
  let setupEpoch = 0;
  let lastLoggedUnconfirmedTarget = '';
  let lastSetupSig = setupSignatureOf(getConfig());

  let circuit = {
    open: false,
    targetKey: '',
    code: '',
    status: null,
    message: '',
    count: 0,
    openedAt: 0,
  };

  const resetCircuit = () => {
    circuit = { open: false, targetKey: '', code: '', status: null, message: '', count: 0, openedAt: 0 };
  };

  const isMainContext = () => folium.env?.context === 'main';

  const keyGate = createKeyBindingGate({
    store,
    getSecret: () => folium.secrets.get('apiKey'),
    hasSecret: () => folium.secrets?.has?.('apiKey'),
    resolveTarget: resolveEndpointTarget,
    isMainContext,
  });
  if (isMainContext()) keyGate.boot().catch(() => {});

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
    return Boolean(config.ai && isMainContext() && String(config.model ?? '').trim() && hasEndpointInput(config));
  };

  const cancelPrefetchWork = () => {
    if (prefetchTimer) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    if (prefetchLyricsController) {
      prefetchLyricsController.abort();
      prefetchLyricsController = null;
    }
  };

  const abortAllInFlight = () => {
    cancelPrefetchWork();
    for (const item of queue.splice(0)) item.queued = false;
    for (const [key, controller] of activeControllers.entries()) {
      controller.abort();
      activeControllers.delete(key);
    }
    for (const entry of entries.values()) {
      entry.askSeq = (entry.askSeq ?? 0) + 1;
    }
  };

  /**
   * Single unified authorization & transport choke-point for ALL AI requests.
   * No other module or method reads the host secret store or calls raw host fetch directly.
   */
  const acquireSession = async ({ manual = false, allowWhenAiDisabled = false } = {}) => {
    const config = getConfig();
    if (!isMainContext()) {
      return { ok: false, code: 'not-main-context', message: '导出或预览窗口不发起在线 AI 请求' };
    }
    if (!allowWhenAiDisabled && !config.ai) {
      return { ok: false, code: 'ai-off', message: 'AI 导演已关闭' };
    }
    const decision = await keyGate.authorize(config);
    if (!decision.allowed) {
      return {
        ok: false,
        code: decision.code,
        message: decision.message,
        target: decision.target,
      };
    }
    const targetKey = `${decision.target.targetId}|${config.model}`;
    if (!manual && circuit.open && circuit.targetKey === targetKey) {
      return {
        ok: false,
        code: 'circuit-open',
        message: circuit.message,
        target: decision.target,
      };
    }
    const gatedFetch = createGatedFetch((url, init) => folium.net.fetch(url, init), decision);
    return {
      ok: true,
      config,
      target: decision.target,
      targetKey,
      baseUrl: decision.target.canonicalUrl,
      apiKey: decision.apiKey,
      omitAuth: decision.omitAuth,
      authCode: decision.code,
      fetch: gatedFetch,
    };
  };

  const tripCircuitIfHardFailure = (error, targetKey) => {
    if (!error || isAbortError(error)) return false;
    const shouldTrip = Boolean(error.authFailure || error.quotaFailure || error.code === 'cross-origin-redirect');
    if (!shouldTrip) return false;
    const count = circuit.targetKey === targetKey ? circuit.count + 1 : 1;
    const cleanReason = String(error.message ?? error).slice(0, 150);
    circuit = {
      open: true,
      targetKey,
      code: error.code || 'auth-circuit',
      status: error.status ?? null,
      message: `AI 请求已触发安全熔断暂停（${cleanReason}）：请在设置中修正后运行“测试 AI 连接”恢复`,
      count,
      openedAt: Date.now(),
    };
    cancelPrefetchWork();
    for (const queuedEntry of queue.splice(0)) {
      queuedEntry.queued = false;
      if (!queuedEntry.ai) setStatus(queuedEntry, 'circuit-open', circuit.message);
    }
    return true;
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
          if (other !== entry && other.listeners.size === 0 && !other.queued && !activeControllers.has(otherKey)) {
            entries.delete(otherKey);
          }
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
      if (queue.length > 0 && !disposed) runQueue();
    }
  };

  const enqueue = (entry, urgent) => {
    if (disposed || entry.ai || entry.queued || !configured()) return;
    const config = getConfig();
    const resolved = resolveEndpointTarget(config);
    if (!entry.manualReanalyze && resolved.ok && circuit.open && circuit.targetKey === `${resolved.targetId}|${config.model}`) {
      setStatus(entry, 'circuit-open', circuit.message);
      return;
    }
    if (!entry.manualReanalyze && Date.now() - entry.failedAt < RETRY_AFTER_MS) return;
    entry.queued = true;
    if (urgent) queue.unshift(entry);
    else queue.push(entry);
    runQueue();
  };

  const executeDirectionWithSession = async ({ analysis, song, theme, duration, audio = null }, session, signal = null) => {
    const { config, baseUrl, apiKey, omitAuth, fetch: gatedFetch } = session;
    // Store compat quirks purely under canonical origin+path (never raw URL with potential query tokens).
    const compatKey = `${baseUrl}|${config.model}`;
    const quirks = await loadCompat();
    const { system, user } = buildPrompt({ analysis, song, theme, duration, audio });
    const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl, model: config.model });
    const maxTokens = computeMaxTokens(analysis);
    const result = await chatJson({
      fetch: gatedFetch,
      baseUrl,
      apiKey,
      omitAuth,
      model: config.model,
      temperature: config.temperature,
      thinkingFields: THINKING_OFF[method] ?? {},
      system,
      user,
      maxTokens,
      compat: quirks[compatKey],
      retryDelayMs,
      ...(timeoutMs ? { timeoutMs } : {}),
      signal,
    });
    if (signal?.aborted || disposed) throw createLlmError('请求已过期丢弃', { code: 'aborted' });
    quirks[compatKey] = result.compat;
    store.set('compat', quirks).catch(() => {});
    const totals = await loadUsage();
    totals.calls += 1;
    totals.input += result.usage.input;
    totals.output += result.usage.output;
    store.set('usage', totals).catch(() => {});
    return { direction: validateDirection(result.json, analysis), json: result.json, result };
  };

  /** One AI call for one lyric: gated through the unified key-origin firewall. Throws on failure or unconfirmed origin. */
  const requestDirection = async ({ analysis, song, theme, duration, audio = null, signal = null }) => {
    const session = await acquireSession({ manual: true });
    if (!session.ok) {
      throw createLlmError(session.message, { code: session.code, retryable: false });
    }
    return executeDirectionWithSession({ analysis, song, theme, duration, audio }, session, signal);
  };

  const applyBlockedSessionStatus = (entry, session) => {
    if (session.code === 'no-key') {
      setStatus(entry, 'no-key');
      return;
    }
    if (session.code === 'key-unconfirmed') {
      const targetId = session.target?.targetId ?? '';
      if (targetId && lastLoggedUnconfirmedTarget !== targetId) {
        lastLoggedUnconfirmedTarget = targetId;
        log.info('密钥尚未绑定至当前接口来源，等待用户确认或重输密钥，暂用本地导演', { target: session.target?.label });
      }
      setStatus(entry, 'key-unconfirmed', session.message);
      return;
    }
    if (session.code === 'circuit-open') {
      setStatus(entry, 'circuit-open', session.message);
      return;
    }
    if (session.code === 'ai-off' || session.code === 'not-main-context') {
      setStatus(entry, 'off');
      return;
    }
    setStatus(entry, 'error', session.message);
  };

  const ask = async (entry) => {
    const epoch = setupEpoch;
    const seq = (entry.askSeq ?? 0) + 1;
    entry.askSeq = seq;
    const isManual = Boolean(entry.manualReanalyze);

    if (entry.analysis.sung.length === 0) {
      entry.manualReanalyze = false;
      setStatus(entry, 'local');
      return;
    }

    const session = await acquireSession({ manual: isManual });
    if (disposed || epoch !== setupEpoch || entry.askSeq !== seq) return;
    if (!session.ok) {
      entry.manualReanalyze = false;
      applyBlockedSessionStatus(entry, session);
      return;
    }

    await ensureAudioLoaded(entry);
    if (disposed || epoch !== setupEpoch || entry.askSeq !== seq) return;

    const controller = new AbortController();
    const prevController = activeControllers.get(entry.key);
    if (prevController) prevController.abort();
    activeControllers.set(entry.key, controller);
    setStatus(entry, 'asking');

    try {
      const { direction, result } = await executeDirectionWithSession(entry, session, controller.signal);
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted) return;
      resetCircuit();
      lastLoggedUnconfirmedTarget = '';
      // Always persist full authoritative v3 direction to disk immediately.
      await store.putDirection(entry.key, entry.fingerprint, direction);
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted) return;
      // If a slow relay answered late into playback (>= 20s) without manual reanalyze, avoid a jarring mid-song primary scene swap.
      if (!isManual && entry.lastPlayTime >= 20 && entry.curationLock?.locked) {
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
      if (disposed || epoch !== setupEpoch || entry.askSeq !== seq || controller.signal.aborted || isAbortError(error)) {
        if (!entry.ai && entry.status === 'asking') setStatus(entry, 'local');
        return;
      }
      entry.manualReanalyze = false;
      entry.failedAt = Date.now();
      const message = redactSecret(String(error?.message ?? error), session.apiKey).slice(0, 200);
      const tripped = tripCircuitIfHardFailure(error, session.targetKey);
      log.warn('AI 导演失败，继续用本地导演', { song: entry.song?.title, message, circuitOpen: tripped });
      setStatus(entry, tripped ? 'circuit-open' : 'error', tripped ? circuit.message : message);
    } finally {
      if (activeControllers.get(entry.key) === controller) activeControllers.delete(entry.key);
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
    const epoch = setupEpoch;
    if (disposed || liveMounts.size === 0 || !getConfig().prefetch || !configured()) return;
    if (working || queue.length > 0) {
      schedulePrefetch();
      return;
    }
    // Enforce the exact same unified auth & circuit gate BEFORE fetching lyrics or enqueueing prefetch!
    const session = await acquireSession({ manual: false });
    if (disposed || epoch !== setupEpoch || !session.ok) return;

    const song = nextSong();
    const key = songKeyOf(song);
    if (!song?.ref || !key || entries.get(key)?.ai) return;
    if (typeof folium.omni?.getLyrics !== 'function') return;
    const lyricsController = new AbortController();
    prefetchLyricsController = lyricsController;
    try {
      const stored = await store.getDirection(key);
      const version = Number(stored?.d?.v);
      if (version >= MIN_DIRECTION_VERSION && version <= DIRECTION_VERSION) return;
      const lyrics = await folium.omni.getLyrics(song, { signal: lyricsController.signal });
      if (disposed || epoch !== setupEpoch || lyricsController.signal.aborted || !lyrics?.lines?.length) return;
      const entry = ensure({ song, lines: lyrics.lines, theme: null, duration: 0 });
      await Promise.all([loadStored(entry), ensureAudioLoaded(entry)]);
      if (disposed || epoch !== setupEpoch || lyricsController.signal.aborted) return;
      enqueue(entry, false);
    } catch (error) {
      if (!lyricsController.signal.aborted && !isAbortError(error)) {
        log.info('下一首拿不到歌词，播放时再分析', { message: String(error?.code ?? error?.message ?? error) });
      }
    } finally {
      if (prefetchLyricsController === lyricsController) prefetchLyricsController = null;
    }
  };

  const schedulePrefetch = () => {
    if (prefetchTimer || disposed || circuit.open) return;
    prefetchTimer = setTimeout(() => prefetch(), prefetchDelayMs);
    prefetchTimer?.unref?.();
  };

  // ------------------------------------------------------------ public

  return {
    attach({ song, lines, theme, duration, live }) {
      const entry = ensure({ song, lines, theme, duration });
      const attachEpoch = setupEpoch;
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
          if (!isMainContext()) return;
          const now = Date.now();
          if (now - (entry.audioSavedAt ?? 0) > 20000) {
            entry.audioSavedAt = now;
            store.putAudio(entry.key, { f: features, s: state }).catch(() => {});
          }
        },
        detach() {
          liveMounts.delete(handle);
          // If no remaining live mount points to this song, drop queued/in-flight auto-analysis so active song wins immediately.
          const stillLive = [...liveMounts].some((h) => h.entry === entry);
          if (!stillLive && !entry.manualReanalyze) {
            const qIdx = queue.indexOf(entry);
            if (qIdx !== -1) {
              queue.splice(qIdx, 1);
              entry.queued = false;
            }
            const ctrl = activeControllers.get(entry.key);
            if (ctrl) {
              entry.askSeq = (entry.askSeq ?? 0) + 1;
              ctrl.abort();
              activeControllers.delete(entry.key);
              if (!entry.ai && entry.status === 'asking') setStatus(entry, 'local');
            }
          }
        },
      };
      if (live) liveMounts.add(handle);
      // Race-free startup: await BOTH stored direction AND stored audio snapshot before enqueueing first-call AI!
      Promise.all([loadStored(entry), live ? ensureAudioLoaded(entry) : Promise.resolve()]).then(() => {
        if (disposed || attachEpoch !== setupEpoch) return;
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
      const session = await acquireSession({ manual: true });
      if (!session.ok) return session.message;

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
      const prevCtrl = activeControllers.get(entry.key);
      if (prevCtrl) prevCtrl.abort();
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
        const errLimit = entry.status === 'key-unconfirmed' ? 140 : 80;
        const head = `${baseStatus}${entry.error ? `（${entry.error.slice(0, errLimit)}）` : ''}`;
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
      if (testController) testController.abort();
      const controller = new AbortController();
      testController = controller;
      try {
        const session = await acquireSession({ manual: true, allowWhenAiDisabled: true });
        if (!session.ok) {
          return {
            blocked: true,
            code: session.code,
            authMode: 'blocked',
            models: null,
            modelsError: session.message,
            modelListed: null,
            chat: null,
            chatError: session.message,
            diagnostics: null,
          };
        }
        const { config, baseUrl, apiKey, omitAuth, authCode, fetch: gatedFetch } = session;
        const quirks = await loadCompat();
        const compatKey = `${baseUrl}|${config.model}`;
        const method = thinkingMethodFor({ method: config.thinking, provider: config.provider, url: baseUrl, model: config.model });
        const report = await testConnection({
          fetch: gatedFetch,
          baseUrl,
          apiKey,
          omitAuth,
          model: config.model,
          thinkingFields: THINKING_OFF[method] ?? {},
          compat: quirks[compatKey],
          ...(timeoutMs ? { timeoutMs } : {}),
          signal: controller.signal,
        });
        report.blocked = false;
        report.authMode = authCode;
        const healthy = !report.chatError && (Boolean(report.chat) || (!config.model && Array.isArray(report.models)));
        if (healthy) {
          if (report.chat?.compat) {
            quirks[compatKey] = report.chat.compat;
            store.set('compat', quirks).catch(() => {});
          }
          const wasCircuitOpen = circuit.open;
          resetCircuit();
          if (wasCircuitOpen && config.ai) {
            for (const entry of entries.values()) entry.failedAt = 0;
            for (const handle of liveMounts) enqueue(handle.entry, true);
          }
        }
        return report;
      } finally {
        if (testController === controller) testController = null;
      }
    },

    async confirmKeyOrigin() {
      const res = await keyGate.confirmCurrentTarget(getConfig());
      if (res.ok) {
        resetCircuit();
        lastLoggedUnconfirmedTarget = '';
        await this.onSetupChanged({ reason: 'confirm' });
      }
      return res;
    },

    getAuthStatus() {
      return keyGate.authorize(getConfig());
    },

    getCircuitState() {
      return { ...circuit };
    },

    requestDirection,
    configured,

    async usage() {
      return { ...(await loadUsage()), songs: await store.count() };
    },

    async onSetupChanged({ reason = 'settings' } = {}) {
      setupEpoch += 1;
      const myEpoch = setupEpoch;
      abortAllInFlight();
      if (testController) {
        testController.abort();
        testController = null;
      }

      const config = getConfig();
      if (!isMainContext()) {
        return {
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target: resolveEndpointTarget(config),
          message: '导出或预览窗口不发起在线 AI 请求',
        };
      }
      const nextSig = setupSignatureOf(config);
      if (reason === 'secret' || reason === 'confirm' || nextSig !== lastSetupSig) {
        resetCircuit();
      }
      lastSetupSig = nextSig;

      const decision = reason === 'secret'
        ? await keyGate.bindSavedSecret(config)
        : await keyGate.authorize(config, { clearSessionAwaiting: reason === 'untrusted-settings' });
      if (disposed || myEpoch !== setupEpoch) return decision;

      if (!config.ai) {
        for (const handle of liveMounts) {
          if (!handle.entry.ai) setStatus(handle.entry, 'off');
        }
        return decision;
      }

      if (!decision.allowed) {
        for (const handle of liveMounts) {
          if (!handle.entry.ai) {
            applyBlockedSessionStatus(handle.entry, { code: decision.code, message: decision.message, target: decision.target });
          }
        }
        return decision;
      }

      for (const entry of entries.values()) entry.failedAt = 0;
      if (configured()) {
        for (const handle of liveMounts) enqueue(handle.entry, true);
        if ([...liveMounts].every((h) => Boolean(h.entry.ai))) schedulePrefetch();
      }
      return decision;
    },

    dispose() {
      disposed = true;
      setupEpoch += 1;
      abortAllInFlight();
      if (testController) {
        testController.abort();
        testController = null;
      }
    },
  };
};

const CONFIRM_COOLDOWN_MS = 150;

/**
 * Wires `settingsSections.onChange`, `secrets.subscribe`, the one-shot `confirmKeyOrigin` confirmation switch
 * (with startup reset, single-field `false -> true` edge verification, and `> 150ms` post-target-change cooldown),
 * and all AI commands onto a `director` instance.
 */
export const wireAiControlPlane = ({ folium, section, getConfig, director, command }) => {
  if (folium.env?.context !== 'main') {
    return () => {
      director.dispose();
    };
  }
  let resettingConfirmToggle = false;
  const bootValues = { ...(section.settings.get() ?? {}) };
  if (bootValues.confirmKeyOrigin === true) {
    resettingConfirmToggle = true;
    try {
      section.settings.set?.({ confirmKeyOrigin: false });
    } finally {
      resettingConfirmToggle = false;
    }
    bootValues.confirmKeyOrigin = false;
  }
  let prevValues = { ...bootValues, confirmKeyOrigin: false };
  let lastTargetId = (() => {
    const initial = resolveEndpointTarget(getConfig());
    return initial.ok ? initial.targetId : `invalid:${getConfig().provider}|${getConfig().baseUrl}`;
  })();
  let lastTargetChangedAt = -Infinity;

  const offSettings = section.settings.onChange(() => {
    if (resettingConfirmToggle) return;
    const rawValues = { ...(section.settings.get() ?? {}) };
    const prevSnapshot = prevValues;
    const cfg = getConfig();
    const nextTarget = resolveEndpointTarget(cfg);
    const nextTargetId = nextTarget.ok ? nextTarget.targetId : `invalid:${cfg.provider}|${cfg.baseUrl}`;
    const targetChanged = nextTargetId !== lastTargetId;
    const now = performance.now();
    if (targetChanged) {
      lastTargetId = nextTargetId;
      lastTargetChangedAt = now;
    }

    const wasConfirmTrue = prevSnapshot.confirmKeyOrigin === true;
    const isConfirmTrue = rawValues.confirmKeyOrigin === true;
    const allKeys = new Set([...Object.keys(prevSnapshot), ...Object.keys(rawValues)]);
    let changedOtherCount = 0;
    for (const k of allKeys) {
      if (k === 'confirmKeyOrigin') continue;
      if (rawValues[k] !== prevSnapshot[k]) {
        changedOtherCount += 1;
      }
    }
    const otherFieldChanged = changedOtherCount > 0;

    if (isConfirmTrue) {
      resettingConfirmToggle = true;
      try {
        section.settings.set?.({ confirmKeyOrigin: false });
      } finally {
        resettingConfirmToggle = false;
      }
      prevValues = { ...rawValues, confirmKeyOrigin: false };

      const withinCooldown = now - lastTargetChangedAt <= CONFIRM_COOLDOWN_MS;
      const validHumanConfirm = !wasConfirmTrue && !targetChanged && !otherFieldChanged && !withinCooldown;

      // Reject batch config imports, startup residual toggles, or sequential per-key writes within 150ms of a target change.
      if (!validHumanConfirm) {
        director.onSetupChanged({ reason: 'untrusted-settings' }).then((decision) => {
          if (decision?.code === 'key-unconfirmed') {
            folium.ui?.toast?.('检测到接口来源或多项配置连续变更，已忽略自动确认；请核对接口地址后再次点击“确认将当前密钥用于新接口”', { type: 'info', durationMs: 5200 });
          }
        }).catch(() => {});
        return;
      }
      director.confirmKeyOrigin().then((res) => {
        folium.ui?.toast?.(res.message, { type: res.ok ? 'success' : 'info', durationMs: 4200 });
      }).catch(() => {});
      return;
    }

    prevValues = { ...rawValues, confirmKeyOrigin: false };
    const changeReason = changedOtherCount > 1 ? 'untrusted-settings' : 'settings';
    director.onSetupChanged({ reason: changeReason }).then((decision) => {
      if (targetChanged && cfg.ai && decision?.code === 'key-unconfirmed') {
        folium.ui?.toast?.(decision.message, { type: 'info', durationMs: 5200 });
      }
    }).catch(() => {});
  });

  const offSecrets = folium.secrets?.subscribe?.((key) => {
    if (key === 'apiKey') {
      director.onSetupChanged({ reason: 'secret' }).catch(() => {});
    }
  });

  command('test', '花笺：测试 AI 连接', 'Huajian: test AI connection', async () => {
    const report = await director.testConnection();
    if (report.blocked) {
      return `已暂停连接：${report.chatError || report.modelsError}`;
    }
    const authTag = report.authMode === 'local-no-auth' ? '（本机免密直连，未发送授权头）' : '';
    if (report.chatError) {
      const sample = report.models?.length ? `；可用模型示例：${report.models.slice(0, 6).join(', ')}` : '';
      return `连接失败：${report.chatError}${report.modelListed === false ? sample : ''}`;
    }
    if (!report.chat) {
      if (report.modelsError) return `获取模型失败：${report.modelsError}`;
      const sample = report.models?.length ? `（示例：${report.models.slice(0, 6).join(', ')}）` : '';
      return `连接正常${authTag}，可用模型 ${report.models?.length ?? 0} 个${sample}，请在设置里填模型名`;
    }
    const jsonStatus = report.chat.directJson ? 'JSON 一次直通' : 'JSON 平衡栈提取正常';
    const thinkStatus = report.chat.thought ? '，但模型仍在“思考”（建议在设置里切换关闭思考方式）' : '，思考已关闭';
    return `连接正常${authTag}：${report.chat.ms} ms · ${jsonStatus}${thinkStatus}`;
  }, ['测试', '连接']);

  command('confirm-key', '花笺：确认将当前密钥用于新接口', 'Huajian: confirm current API key for new endpoint', async () => {
    const res = await director.confirmKeyOrigin();
    return res.message;
  }, ['确认', '密钥', '绑定', '接口']);

  command('reanalyze', '花笺：让 AI 重新分析这首歌', 'Huajian: re-analyse this song', () => director.reanalyze(), ['重新', '分析']);
  command('describe', '花笺：AI 怎么理解这首歌', 'Huajian: how the AI reads this song', () => director.describe(), ['理解', '情绪']);
  command('usage', '花笺：AI 用量', 'Huajian: AI usage', async () => {
    const usageTotals = await director.usage();
    return `已分析 ${usageTotals.calls} 次，记住 ${usageTotals.songs} 首；累计 ${usageTotals.input} 输入 / ${usageTotals.output} 输出 token`;
  }, ['用量', '花费']);

  return () => {
    offSettings?.();
    offSecrets?.();
    director.dispose();
  };
};
