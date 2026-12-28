// The AI director's memory in the mod's data file (1 MB cap): one direction per
// song (about 1 KB), most recently used first, plus per-endpoint request
// quirks, audio tempo/key snapshots and usage totals. A song heard before costs nothing.

const SONG_PREFIX = 'dir:';
const AUDIO_PREFIX = 'aud:';
const AUDIO_INDEX = 'audIndex';
const INDEX_KEY = 'index';
const MAX_SONGS = 500;

export const createStore = (storage, log, { readOnly = false } = {}) => {
  let index = null; // direction song keys, most recent first
  let audioIndex = null; // audio snapshot song keys, most recent first

  const safeGet = (key) => {
    try {
      return Promise.resolve(storage.get(key)).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  };
  const safeDelete = (key) => {
    if (readOnly) return Promise.resolve();
    try {
      return Promise.resolve(storage.delete(key)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };
  const rawSet = (key, value) => {
    if (readOnly) return Promise.resolve();
    try {
      return Promise.resolve(storage.set(key, value));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const loadList = async (cache, key) => {
    if (cache) return cache;
    const stored = await safeGet(key);
    return Array.isArray(stored) ? stored : [];
  };
  const loadIndex = async () => {
    index = await loadList(index, INDEX_KEY);
    return index;
  };
  const loadAudioIndex = async () => {
    audioIndex = await loadList(audioIndex, AUDIO_INDEX);
    return audioIndex;
  };

  /* A write past the 1 MB cap fails: drop the oldest third of both audio and direction caches and retry. */
  const safeSet = async (key, value) => {
    if (readOnly) return;
    try {
      await rawSet(key, value);
    } catch (error) {
      log.warn('写入数据文件失败，清理最旧的三分之一后重试', { message: String(error?.message ?? error) });
      const audKeys = await loadAudioIndex();
      if (audKeys.length > 0) {
        const droppedAud = audKeys.splice(Math.floor((audKeys.length * 2) / 3));
        await Promise.all(droppedAud.map((songKey) => safeDelete(`${AUDIO_PREFIX}${songKey}`)));
        await rawSet(AUDIO_INDEX, audKeys).catch(() => {});
      }
      const dirKeys = await loadIndex();
      if (dirKeys.length > 0) {
        const droppedDir = dirKeys.splice(Math.floor((dirKeys.length * 2) / 3));
        await Promise.all(droppedDir.map((songKey) => safeDelete(`${SONG_PREFIX}${songKey}`)));
        await rawSet(INDEX_KEY, dirKeys).catch(() => {});
      }
      await rawSet(key, value);
    }
  };

  const touchList = async (list, indexKey, prefix, songKey) => {
    const at = list.indexOf(songKey);
    if (at !== -1) list.splice(at, 1);
    list.unshift(songKey);
    const evicted = list.splice(MAX_SONGS);
    if (evicted.length > 0) {
      await Promise.all(evicted.map((key) => safeDelete(`${prefix}${key}`)));
    }
    await safeSet(indexKey, list);
  };

  return {
    /** `{ fp, d, at }`: the lyric fingerprint it was made for, the direction, when. */
    getDirection: async (songKey) => (songKey ? (await safeGet(`${SONG_PREFIX}${songKey}`)) ?? null : null),
    putDirection: async (songKey, fingerprint, direction) => {
      if (readOnly) return;
      await safeSet(`${SONG_PREFIX}${songKey}`, { fp: fingerprint, d: direction, at: Date.now() });
      await touchList(await loadIndex(), INDEX_KEY, SONG_PREFIX, songKey);
    },
    forget: async (songKey) => {
      if (readOnly) return;
      await safeDelete(`${SONG_PREFIX}${songKey}`);
      const keys = await loadIndex();
      const at = keys.indexOf(songKey);
      if (at !== -1) {
        keys.splice(at, 1);
        await safeSet(INDEX_KEY, keys);
      }
    },
    /** Tempo and key heard for a song (`{ f: features, s: rhythm snapshot }`), kept for the last MAX_SONGS songs. */
    getAudio: async (songKey) => (songKey ? (await safeGet(`${AUDIO_PREFIX}${songKey}`)) ?? null : null),
    putAudio: async (songKey, record) => {
      if (readOnly) return;
      await safeSet(`${AUDIO_PREFIX}${songKey}`, record);
      await touchList(await loadAudioIndex(), AUDIO_INDEX, AUDIO_PREFIX, songKey);
    },
    count: async () => (await loadIndex()).length,
    get: (key) => safeGet(key),
    set: (key, value) => safeSet(key, value),
  };
};
