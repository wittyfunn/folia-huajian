// Cryptographic salted key-origin binding gate, secret fragment redaction, and
// wire-boundary origin/header firewall for OpenAI-compatible AI requests.
// Zero plaintext or unsalted key hashes ever touch storage, logs, errors, or HUD.

import { INSECURE_HTTP_ERROR, isLoopbackHostname, isSecureTransportUrl } from './providers.mjs';

const BINDING_STORAGE_KEY = 'keyBinding';
const BINDING_VERSION = 1;
const UNCONFIRMED_KEY_TARGET = '__unconfirmed_key__';
const LEGACY_UNCONFIRMED_TARGET = '__legacy_unconfirmed__';

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const encoder = new TextEncoder();
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

const bytesToHex = (bytes) => {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
};

/* Pure-JS FIPS 180-4 SHA-256 so salted HMAC works identically in Node, HTTPS, file://, and custom Electron schemes. */
export const sha256Bytes = (inputBytes) => {
  const len = inputBytes.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(paddedLen);
  buf.set(inputBytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array(SHA256_H0);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, H[i] >>> 0, false);
  return out;
};

/** RFC 2104 HMAC-SHA-256 keyed digest (hex), irreversible without the per-install random salt. */
export const hmacSha256Hex = (salt, message) => {
  let keyBytes = encoder.encode(String(salt ?? ''));
  if (keyBytes.length > 64) keyBytes = sha256Bytes(keyBytes);
  const msgBytes = encoder.encode(String(message ?? ''));
  const innerInput = new Uint8Array(64 + msgBytes.length);
  const outerInput = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i += 1) {
    const k = i < keyBytes.length ? keyBytes[i] : 0;
    innerInput[i] = k ^ 0x36;
    outerInput[i] = k ^ 0x5c;
  }
  innerInput.set(msgBytes, 64);
  const innerHash = sha256Bytes(innerInput);
  outerInput.set(innerHash, 64);
  return bytesToHex(sha256Bytes(outerInput));
};

export const generateSaltHex = (byteLength = 32) => {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256) ^ ((Date.now() >>> (i % 24)) & 0xff);
    }
  }
  return bytesToHex(bytes);
};

export const normalizeSecret = (raw) => {
  if (typeof raw !== 'string') return '';
  return raw.trim();
};

export const fingerprintApiKey = (saltHex, rawApiKey) => {
  const key = normalizeSecret(rawApiKey);
  if (!key || !saltHex) return null;
  return `hmac-sha256:${hmacSha256Hex(saltHex, key)}`;
};

const isUnconfirmedMarker = (targetId) => !targetId || targetId === UNCONFIRMED_KEY_TARGET || targetId === LEGACY_UNCONFIRMED_TARGET;

/** Joint salted HMAC authenticating `(origin, targetId, localAuth, apiKey)` so plaintext storage edits cannot redirect bound keys. */
export const computeBindingMac = (saltHex, rawApiKey, { targetId, origin, localAuth } = {}) => {
  const key = normalizeSecret(rawApiKey);
  if (!key || !saltHex || isUnconfirmedMarker(targetId) || typeof origin !== 'string' || !origin) {
    return null;
  }
  return `hmac-sha256:${hmacSha256Hex(saltHex, `v2|${origin}|${targetId}|${localAuth ? 1 : 0}|${key}`)}`;
};

const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Scrubs full API keys, URL-encoded keys, partial key prefixes/suffixes/chunks echoed by upstream 401 bodies
 * (e.g. `sk-proj-abcd****xyz9` or hex/UUID `a1b2****wxyz`), and common credential/header patterns.
 */
export const redactSecret = (text, apiKey = '') => {
  let out = String(text ?? '');
  if (!out) return '';
  const raw = typeof apiKey === 'string' ? apiKey : '';
  const trimmed = raw.trim();

  for (const candidate of [raw, trimmed]) {
    if (!candidate) continue;
    if (out.includes(candidate)) out = out.split(candidate).join('[已隐藏]');
    try {
      const encoded = encodeURIComponent(candidate);
      if (encoded && encoded !== candidate && out.includes(encoded)) out = out.split(encoded).join('[已隐藏]');
    } catch {
      // Ignore malformed surrogate pairs.
    }
  }

  // Scrub non-sk `prefix4****suffix4` / `prefix4...suffix4` masked echoes of the active key.
  if (trimmed.length >= 8) {
    const pre4 = escapeRegExp(trimmed.slice(0, 4));
    const suf4 = escapeRegExp(trimmed.slice(-4));
    const maskedEchoRe = new RegExp(`${pre4}[*.\\u2026]{2,}[A-Za-z0-9_-]{0,16}${suf4}`, 'g');
    out = out.replace(maskedEchoRe, '[已隐藏]');
  }

  // Scrub partial fragments (step-1 sliding 6-char substrings covering both odd & even offsets) of the active API key.
  if (trimmed.length >= 6) {
    const windowLen = Math.min(6, trimmed.length);
    const scanSlice = trimmed.slice(0, 256);
    const fragments = new Set();
    for (let i = 0; i <= scanSlice.length - windowLen; i += 1) fragments.add(scanSlice.slice(i, i + windowLen));
    fragments.add(trimmed.slice(-windowLen));
    for (const frag of fragments) {
      if (frag && out.includes(frag)) out = out.split(frag).join('[已隐藏]');
    }
  } else if (trimmed.length >= 3 && out.includes(trimmed)) {
    out = out.split(trimmed).join('[已隐藏]');
  }

  return out
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1[已隐藏]')
    .replace(/(Basic\s+)[A-Za-z0-9+/=]{4,}/gi, '$1[已隐藏]')
    .replace(/\b(?:sk|rk|pk|ak|gsk|xai|hf|tvly)-[A-Za-z0-9_*-]{3,}(?:[*.\u2026]+[A-Za-z0-9_-]+)?/gi, '[已隐藏]')
    .replace(/\bAIza[0-9A-Za-z_-]{6,}/g, '[已隐藏]')
    .replace(/("?(?:api[_-]?key|x-api-key|authorization|access[_-]?token|secret|token)"?\s*[:=]\s*"?)[^"\s,&}]{4,}/gi, '$1[已隐藏]');
};

const isValidSalt = (salt) => typeof salt === 'string' && /^[0-9a-f]{32,128}$/i.test(salt);

const isAllowedTransportUrl = (input) => isSecureTransportUrl(input instanceof URL ? input.toString() : input);

const hasValidBoundOrigin = (saved) => {
  if (!saved || typeof saved.targetId !== 'string' || isUnconfirmedMarker(saved.targetId) || typeof saved.origin !== 'string') {
    return false;
  }
  if (!isAllowedTransportUrl(saved.origin) || !isAllowedTransportUrl(saved.targetId)) return false;
  try {
    return new URL(saved.targetId).origin === saved.origin;
  } catch {
    return false;
  }
};

const formatUnconfirmedMessage = (target, previousLabel, isUnverifiedKey = false) => {
  const nextName = target?.label || target?.origin || '新接口';
  if (isUnverifiedKey) {
    return `检测到已有 API 密钥尚未确认来源（当前接口「${nextName}」）：为防止旧密钥误发至新服务商，已暂停携带密钥请求。请更换新密钥（或先清空再重填），或在设置中开启“确认将当前密钥用于新接口”`;
  }
  const prevName = previousLabel && !isUnconfirmedMarker(previousLabel) ? `（原绑定于「${previousLabel}」）` : '';
  return `接口来源已变更为「${nextName}」${prevName}：为防止旧 API 密钥泄露，已暂停携带旧密钥请求。请更换新密钥（或先清空再重填），或在设置中开启“确认将当前密钥用于新接口”`;
};

/**
 * Unified non-reversible salted key <-> canonical endpoint target gate.
 * All AI outbound paths (auto-analysis, prefetch, manual reanalyze, testConnection, requestDirection)
 * MUST obtain credentials exclusively through this gate.
 */
export const createKeyBindingGate = ({ store, getSecret, hasSecret = null, resolveTarget, isMainContext = () => true }) => {
  let state = null;
  let bootSecretVerified = false;
  let initialBootSecretPromise = null;
  let sessionAwaitingTargetFp = null;
  let lockChain = Promise.resolve();

  const withLock = (fn) => {
    const next = lockChain.then(fn, fn);
    lockChain = next.catch(() => {});
    return next;
  };

  const persist = async (nextState) => {
    if (!isMainContext()) return;
    state = {
      ...nextState,
      localAuth: Boolean(nextState.localAuth),
      bindingMac: typeof nextState.bindingMac === 'string' ? nextState.bindingMac : null,
      awaitingTarget: false,
    };
    await store.set(BINDING_STORAGE_KEY, {
      v: BINDING_VERSION,
      salt: state.salt,
      keyFp: state.keyFp,
      targetId: state.targetId,
      origin: state.origin,
      label: state.label,
      localAuth: state.localAuth,
      bindingMac: state.bindingMac,
      awaitingTarget: false,
      updatedAt: state.updatedAt,
    });
  };

  const readCurrentSecret = async () => {
    if (!isMainContext()) return { ok: false, value: '' };
    try {
      const raw = await getSecret();
      if (raw === null || raw === undefined) {
        if (typeof hasSecret === 'function') {
          const exists = await hasSecret();
          if (exists === true) {
            return { ok: false, value: '' };
          }
        }
        return { ok: true, value: '' };
      }
      return { ok: true, value: normalizeSecret(raw) };
    } catch {
      return { ok: false, value: '' };
    }
  };

  const ensureBootedLocked = async () => {
    if (!isMainContext() || bootSecretVerified) return;
    const secretPromise = initialBootSecretPromise ?? readCurrentSecret();
    initialBootSecretPromise = null;
    const [saved, secretRes] = await Promise.all([
      store.get(BINDING_STORAGE_KEY),
      secretPromise,
    ]);
    const validSaved = Boolean(saved && typeof saved === 'object' && saved.v === BINDING_VERSION && isValidSalt(saved.salt));
    const salt = validSaved ? saved.salt : generateSaltHex(32);

    if (validSaved && !state) {
      const validOrigin = hasValidBoundOrigin(saved);
      state = {
        v: BINDING_VERSION,
        salt,
        keyFp: typeof saved.keyFp === 'string' ? saved.keyFp : null,
        targetId: validOrigin ? saved.targetId : (saved.keyFp ? UNCONFIRMED_KEY_TARGET : null),
        origin: validOrigin ? saved.origin : null,
        label: validOrigin && typeof saved.label === 'string' ? saved.label : null,
        localAuth: Boolean(validOrigin && saved.localAuth),
        bindingMac: validOrigin && typeof saved.bindingMac === 'string' ? saved.bindingMac : null,
        awaitingTarget: false,
        updatedAt: Number(saved.updatedAt) || Date.now(),
      };
    }

    // Fail-closed on transient secret store error (or undecryptable null while `hasSecret` is true): preserve existing binding intact!
    if (!secretRes.ok) return;

    const currentFp = fingerprintApiKey(salt, secretRes.value);
    bootSecretVerified = true;
    sessionAwaitingTargetFp = null;

    if (!currentFp) {
      if (!validSaved || state?.keyFp !== null || state?.targetId !== null) {
        await persist({
          v: BINDING_VERSION,
          salt,
          keyFp: null,
          targetId: null,
          origin: null,
          label: null,
          localAuth: false,
          bindingMac: null,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      }
      return;
    }

    // Preserve existing binding ONLY when `saved` is valid, its bound origin is safe, `keyFp` matches, AND joint `bindingMac` authenticates `(origin, targetId, localAuth)`.
    const expectedMac = validSaved ? computeBindingMac(salt, secretRes.value, saved) : null;
    if (
      validSaved
      && state?.keyFp === currentFp
      && hasValidBoundOrigin(saved)
      && expectedMac
      && typeof saved.bindingMac === 'string'
      && saved.bindingMac === expectedMac
    ) {
      state.bindingMac = expectedMac;
      return;
    }

    // Upgrade without `keyBinding`, missing/tampered `bindingMac`, malformed `keyBinding`, or startup key fingerprint mismatch:
    // Mark pre-existing key of unproven origin as pending confirmation (`UNCONFIRMED_KEY_TARGET`) and pause keyed requests.
    await persist({
      v: BINDING_VERSION,
      salt,
      keyFp: currentFp,
      targetId: UNCONFIRMED_KEY_TARGET,
      origin: null,
      label: null,
      localAuth: false,
      bindingMac: null,
      awaitingTarget: false,
      updatedAt: Date.now(),
    });
  };

  /* Read-side synchronization: NEVER silently auto-binds an existing or mismatched key to a remote endpoint. */
  const syncLocked = async (config, { clearSessionAwaiting = false } = {}) => {
    const target = resolveTarget(config);
    await ensureBootedLocked();
    if (clearSessionAwaiting && sessionAwaitingTargetFp) {
      sessionAwaitingTargetFp = null;
      if (state && state.keyFp && state.targetId === null) {
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: state.keyFp,
          targetId: UNCONFIRMED_KEY_TARGET,
          origin: null,
          label: null,
          localAuth: false,
          bindingMac: null,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      }
    }
    if (!bootSecretVerified || !state) {
      return { target, rawKey: '', currentFp: null, secretUnavailable: true };
    }
    const secretRes = await readCurrentSecret();
    if (!secretRes.ok) {
      return { target, rawKey: '', currentFp: null, secretUnavailable: true };
    }
    const rawKey = secretRes.value;
    const currentFp = fingerprintApiKey(state.salt, rawKey);

    if (!currentFp) {
      sessionAwaitingTargetFp = null;
      if (state.keyFp !== null || state.targetId !== null) {
        await persist({ v: BINDING_VERSION, salt: state.salt, keyFp: null, targetId: null, origin: null, label: null, localAuth: false, bindingMac: null, awaitingTarget: false, updatedAt: Date.now() });
      }
      return { target, rawKey: '', currentFp: null, secretUnavailable: false };
    }

    if (currentFp !== state.keyFp) {
      // Secret changed outside an explicit user save event: quarantine as pending confirmation rather than silently binding!
      sessionAwaitingTargetFp = null;
      await persist({
        v: BINDING_VERSION,
        salt: state.salt,
        keyFp: currentFp,
        targetId: UNCONFIRMED_KEY_TARGET,
        origin: null,
        label: null,
        localAuth: false,
        bindingMac: null,
        awaitingTarget: false,
        updatedAt: Date.now(),
      });
      return { target, rawKey, currentFp, secretUnavailable: false };
    }

    // Complete one-time binding ONLY if the user explicitly saved a new key while URL was empty earlier in this active session,
    // AND immediately revoke `sessionAwaitingTargetFp` if the target leaves `no-endpoint` for local/invalid URLs!
    if (sessionAwaitingTargetFp) {
      if (sessionAwaitingTargetFp === currentFp && state.targetId === null && target.ok && !target.isLocal && isAllowedTransportUrl(target.origin)) {
        sessionAwaitingTargetFp = null;
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: currentFp,
          targetId: target.targetId,
          origin: target.origin,
          label: target.label,
          localAuth: false,
          bindingMac: computeBindingMac(state.salt, rawKey, { targetId: target.targetId, origin: target.origin, localAuth: false }),
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
      } else if (!(!target.ok && target.code === 'no-endpoint')) {
        sessionAwaitingTargetFp = null;
        if (state.targetId === null) {
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: UNCONFIRMED_KEY_TARGET,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        }
      }
    }
    return { target, rawKey, currentFp, secretUnavailable: false };
  };

  const evaluateDecision = ({ target, rawKey, currentFp, secretUnavailable }) => {
    if (!target.ok) {
      return { allowed: false, code: target.code, apiKey: null, omitAuth: true, target, message: target.error };
    }
    if (!isAllowedTransportUrl(target.origin)) {
      return { allowed: false, code: 'insecure-http', apiKey: null, omitAuth: true, target, message: INSECURE_HTTP_ERROR };
    }
    if (secretUnavailable || !state || !bootSecretVerified) {
      return {
        allowed: false,
        code: 'secret-unavailable',
        apiKey: null,
        omitAuth: true,
        target,
        message: '暂时无法读取加密密钥库，已暂停在线 AI 请求',
      };
    }
    const activeBindingMac = currentFp ? computeBindingMac(state.salt, rawKey, state) : null;
    const hasAuthenticatedBinding = Boolean(
      activeBindingMac
      && typeof state.bindingMac === 'string'
      && state.bindingMac === activeBindingMac,
    );
    if (target.isLocal) {
      const explicitLocalAuth = Boolean(
        currentFp
        && state.localAuth
        && hasAuthenticatedBinding
        && state.keyFp === currentFp
        && !isUnconfirmedMarker(state.targetId)
        && state.targetId === target.targetId
        && state.origin === target.origin,
      );
      return {
        allowed: true,
        code: explicitLocalAuth ? 'local-confirmed-auth' : 'local-no-auth',
        apiKey: explicitLocalAuth ? rawKey : null,
        omitAuth: !explicitLocalAuth,
        target,
        boundOrigin: explicitLocalAuth ? state.origin : null,
        boundTargetId: explicitLocalAuth ? state.targetId : null,
        message: '',
      };
    }
    if (!currentFp) {
      return {
        allowed: false,
        code: 'no-key',
        apiKey: null,
        omitAuth: true,
        target,
        message: '尚未填写 API 密钥（本机免密服务请选择 Ollama / LM Studio 或填写 localhost 地址）',
      };
    }
    if (
      hasAuthenticatedBinding
      && state.keyFp === currentFp
      && !isUnconfirmedMarker(state.targetId)
      && state.targetId === target.targetId
      && state.origin === target.origin
    ) {
      return {
        allowed: true,
        code: 'bound-match',
        apiKey: rawKey,
        omitAuth: false,
        target,
        boundOrigin: state.origin,
        boundTargetId: state.targetId,
        message: '',
      };
    }
    const unverifiedOrigin = isUnconfirmedMarker(state.targetId) || !state.origin;
    return {
      allowed: false,
      code: 'key-unconfirmed',
      apiKey: null,
      omitAuth: true,
      target,
      unverifiedOrigin,
      previousOrigin: state.origin,
      previousLabel: state.label,
      message: formatUnconfirmedMessage(target, state.label || state.origin, unverifiedOrigin),
    };
  };

  return {
    /** Captures initial startup secret snapshot immediately before any user settings events fire. */
    boot() {
      if (!isMainContext()) return Promise.resolve();
      initialBootSecretPromise ??= readCurrentSecret();
      return withLock(() => ensureBootedLocked());
    },

    /** Authorizes an outbound AI operation for `config`; returns `{ allowed, code, apiKey, omitAuth, target, message }`. */
    authorize(config, options = {}) {
      if (!isMainContext()) {
        const target = resolveTarget(config);
        return Promise.resolve({
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target,
          message: '导出或预览窗口不发起在线 AI 请求',
        });
      }
      return withLock(async () => evaluateDecision(await syncLocked(config, options)));
    },

    /** Explicit user-initiated secret save/clear event from `folium.secrets.subscribe`: binds ONLY a genuinely new/changed key to active remote HTTPS target. */
    bindSavedSecret(config) {
      if (!isMainContext()) {
        const target = resolveTarget(config);
        return Promise.resolve({
          allowed: false,
          code: 'not-main-context',
          apiKey: null,
          omitAuth: true,
          target,
          message: '导出或预览窗口不发起在线 AI 请求',
        });
      }
      return withLock(async () => {
        const target = resolveTarget(config);
        await ensureBootedLocked();
        if (!bootSecretVerified || !state) {
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: true });
        }
        const previousKeyFp = state.keyFp;
        const secretRes = await readCurrentSecret();
        if (!secretRes.ok) {
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: true });
        }
        const rawKey = secretRes.value;
        const currentFp = fingerprintApiKey(state.salt, rawKey);
        if (!currentFp) {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: null,
            targetId: null,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
          return evaluateDecision({ target, rawKey: '', currentFp: null, secretUnavailable: false });
        }

        // Guard against initial `secrets.subscribe` replay or no-op save notifications where the key fingerprint did NOT change!
        if (previousKeyFp && currentFp === previousKeyFp) {
          return evaluateDecision({ target, rawKey, currentFp, secretUnavailable: false });
        }

        if (target.ok && !target.isLocal && isAllowedTransportUrl(target.origin)) {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: target.targetId,
            origin: target.origin,
            label: target.label,
            localAuth: false,
            bindingMac: computeBindingMac(state.salt, rawKey, { targetId: target.targetId, origin: target.origin, localAuth: false }),
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        } else if (!target.ok && target.code === 'no-endpoint') {
          sessionAwaitingTargetFp = currentFp;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: null,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        } else {
          sessionAwaitingTargetFp = null;
          await persist({
            v: BINDING_VERSION,
            salt: state.salt,
            keyFp: currentFp,
            targetId: UNCONFIRMED_KEY_TARGET,
            origin: null,
            label: null,
            localAuth: false,
            bindingMac: null,
            awaitingTarget: false,
            updatedAt: Date.now(),
          });
        }
        return evaluateDecision({ target, rawKey, currentFp, secretUnavailable: false });
      });
    },

    /** Explicit user-initiated confirmation: binds the current API key's salted HMAC to the active endpoint target. */
    confirmCurrentTarget(config) {
      if (!isMainContext()) {
        return Promise.resolve({
          ok: false,
          code: 'not-main-context',
          target: resolveTarget(config),
          message: '导出或预览窗口不支持密钥绑定操作',
        });
      }
      return withLock(async () => {
        const target = resolveTarget(config);
        await ensureBootedLocked();
        if (!target.ok) {
          return { ok: false, code: target.code, target, message: target.error };
        }
        if (!isAllowedTransportUrl(target.origin)) {
          return { ok: false, code: 'insecure-http', target, message: INSECURE_HTTP_ERROR };
        }
        const secretRes = await readCurrentSecret();
        if (!secretRes.ok || !state || !bootSecretVerified) {
          return { ok: false, code: 'secret-unavailable', target, message: '暂时无法读取加密密钥库，请稍后重试' };
        }
        const currentFp = fingerprintApiKey(state.salt, secretRes.value);
        if (!currentFp) {
          if (target.isLocal) {
            return { ok: true, code: 'local-no-key', target, message: `本机接口「${target.label}」无需密钥即可直接使用` };
          }
          return { ok: false, code: 'no-key', target, message: '当前尚未填写 API 密钥，请先在设置中填写 API 密钥' };
        }
        const nextLocalAuth = Boolean(target.isLocal);
        const nextBindingMac = computeBindingMac(state.salt, secretRes.value, {
          targetId: target.targetId,
          origin: target.origin,
          localAuth: nextLocalAuth,
        });
        if (
          !target.isLocal
          && state.keyFp === currentFp
          && state.bindingMac === nextBindingMac
          && !isUnconfirmedMarker(state.targetId)
          && state.targetId === target.targetId
          && state.origin === target.origin
        ) {
          return { ok: true, code: 'already-bound', target, message: `当前密钥已绑定至「${target.label}」，无需重复确认` };
        }
        sessionAwaitingTargetFp = null;
        await persist({
          v: BINDING_VERSION,
          salt: state.salt,
          keyFp: currentFp,
          targetId: target.targetId,
          origin: target.origin,
          label: target.label,
          localAuth: nextLocalAuth,
          bindingMac: nextBindingMac,
          awaitingTarget: false,
          updatedAt: Date.now(),
        });
        return {
          ok: true,
          code: 'confirmed',
          target,
          message: `已确认将当前密钥绑定至「${target.label}」，AI 导演已恢复连接`,
        };
      });
    },
  };
};

const createFirewallError = (message, code = 'security-blocked') => {
  const error = new Error(message);
  error.name = 'LlmError';
  error.code = code;
  error.retryable = false;
  return error;
};

/**
 * Wraps a raw `fetch` with a hard wire-boundary firewall:
 * 1. Verifies the outgoing request URL's canonical origin & path prefix strictly match `decision.target`;
 * 2. Strips `Authorization` / `x-api-key` unconditionally when `decision.omitAuth` is true (e.g. local passwordless services);
 * 3. Verifies any request carrying an `Authorization` header matches `decision.boundOrigin` & `decision.boundTargetId`.
 */
export const createGatedFetch = (rawFetch, decision) => {
  if (!decision?.allowed || !decision.target?.ok) {
    return async () => {
      throw createFirewallError(decision?.message || '请求未通过密钥来源安全校验', decision?.code || 'security-blocked');
    };
  }
  const { target, omitAuth, apiKey, boundOrigin, boundTargetId } = decision;
  if (!isAllowedTransportUrl(target.origin)) {
    return async () => {
      throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
    };
  }

  return async (requestUrl, init = {}) => {
    const rawUrlStr = String(requestUrl ?? '');
    let parsed;
    try {
      parsed = new URL(rawUrlStr);
    } catch {
      throw createFirewallError('请求地址格式无效', 'invalid-url');
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || !parsed.hostname) {
      throw createFirewallError('请求协议或内嵌凭据不合法', 'invalid-protocol');
    }
    if (parsed.protocol === 'http:' && (!isLoopbackHostname(parsed.hostname) || !isSecureTransportUrl(rawUrlStr))) {
      throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
    }
    if (parsed.origin !== target.origin || !(parsed.pathname === target.basePath || parsed.pathname.startsWith(`${target.basePath}/`))) {
      throw createFirewallError(`安全拦截：请求目标（${parsed.origin}${parsed.pathname}）与已授权接口来源（${target.canonicalUrl}）不一致`, 'origin-mismatch');
    }

    const cleanHeaders = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) {
      const lower = k.toLowerCase();
      if (omitAuth && (lower === 'authorization' || lower === 'x-api-key' || lower === 'api-key')) continue;
      cleanHeaders[k] = v;
    }

    const hasAuthHeader = Object.keys(cleanHeaders).some((k) => {
      const lower = k.toLowerCase();
      return lower === 'authorization' || lower === 'x-api-key' || lower === 'api-key';
    });
    if (hasAuthHeader) {
      if (parsed.protocol === 'http:' && !isLoopbackHostname(parsed.hostname)) {
        throw createFirewallError(INSECURE_HTTP_ERROR, 'insecure-http');
      }
      if (omitAuth || !apiKey || boundOrigin !== parsed.origin || boundTargetId !== target.targetId) {
        throw createFirewallError('安全拦截：禁止向未绑定来源附带授权请求头', 'auth-header-blocked');
      }
    }

    const safeInit = { ...init, headers: cleanHeaders };
    return rawFetch(parsed.toString(), safeInit);
  };
};
