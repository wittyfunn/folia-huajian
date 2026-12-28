// OpenAI-compatible chat calls through `folium.net.fetch` (host-side, no CORS,
// timeout capped), hardened for official, local & third-party relay endpoints:
// - Strict omission of `Authorization` when `omitAuth` / passwordless local;
// - `redirect: 'manual'` + cross-origin 301/302/303/307/308 interception (zero credential leak);
// - Hard JS timeout + `AbortSignal` cancellation without passing uncloneable objects over IPC;
// - Strict separation of non-retryable (401/402/403/404/invalid-param 400) vs transient (429 Retry-After / 5xx);
// - `<think>...</think>`, server-prefilled `</think>`, `<thought>`, comments & Partial JSON Salvage;
// - Full + partial fragment secret redaction on every diagnostic path.

import { INSECURE_HTTP_ERROR, endpointUrl, isLoopbackHostname, isSecureTransportUrl, parseEndpointBase, prefersMaxCompletionTokens } from './providers.mjs';
import { redactSecret } from './security.mjs';

const DEFAULT_TIMEOUT_MS = 40000;
const LIST_MODELS_TIMEOUT_MS = 15000;
const MAX_TOKENS = 1400;
const MAX_COMPAT_STEPS = 5;
const MAX_TRANSIENT_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 12000;
const MAX_SAME_ORIGIN_REDIRECTS = 2;
const OPTIONAL_FIELDS = ['response_format', 'thinking', 'enable_thinking', 'reasoning_effort', 'temperature'];

export const createLlmError = (message, meta = {}) => {
  const error = new Error(message);
  error.name = 'LlmError';
  error.code = meta.code ?? 'llm-error';
  error.status = meta.status ?? null;
  error.retryable = Boolean(meta.retryable);
  error.authFailure = Boolean(meta.authFailure);
  error.quotaFailure = Boolean(meta.quotaFailure);
  return error;
};

export const createAbortError = (reason = '请求已取消') => {
  const error = new Error(reason);
  error.name = 'AbortError';
  error.code = 'aborted';
  return error;
};

export const isAbortError = (error) => Boolean(
  error?.name === 'AbortError' || error?.code === 'aborted',
);

const abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(createAbortError());
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    reject(createAbortError());
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener?.('abort', onAbort);
    resolve();
  }, Math.max(0, ms));
  timer?.unref?.();
  signal?.addEventListener?.('abort', onAbort, { once: true });
});

const readHeader = (headers, targetName) => {
  if (!headers) return '';
  const wanted = targetName.toLowerCase();
  if (typeof headers.get === 'function') return String(headers.get(targetName) ?? headers.get(wanted) ?? '').trim();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted && v !== undefined && v !== null) return String(v).trim();
  }
  return '';
};

export const parseRetryAfterMs = (headers, now = Date.now()) => {
  const raw = readHeader(headers, 'retry-after');
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.round(Number(raw) * 1000));
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - now);
  return null;
};

/* String-aware cleaner: strips `//` and `/* ... * /` comments and structural trailing commas outside strings. */
const cleanJsonSyntax = (text) => {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length) out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }

  // Second pass on comment-free text: strip structural trailing commas before `}` or `]`.
  let finalOut = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (inString) {
      finalOut += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      finalOut += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    finalOut += ch;
  }
  return finalOut;
};

/* Strips `<think>...</think>`, `<thought>...</thought>`, server-prefilled stray `</think>`, unclosed `<think>`, and Markdown fences. */
const stripReasoningAndFences = (raw) => {
  let text = String(raw ?? '').trim();
  let hadWrapper = false;
  if (/<\/?(?:think|thought)>/i.test(text)) {
    hadWrapper = true;
    text = text.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, '').trim();
    // Handle server-prefilled reasoning templates that omit opening `<think>` and emit `...reasoning...</think>{...}`.
    const closeMatch = /<\/(?:think|thought)>/gi;
    let match;
    let lastCloseEnd = -1;
    while ((match = closeMatch.exec(text)) !== null) {
      lastCloseEnd = match.index + match[0].length;
    }
    if (lastCloseEnd !== -1) text = text.slice(lastCloseEnd).trim();
    // Handle unclosed leading `<think>` / `<thought>` reasoning block followed by the JSON object.
    if (/^<(?:think|thought)>/i.test(text)) {
      const jsonKeyMatch = /\{\s*"(?:summary|primaryScene|valence|ok)"/.exec(text);
      if (jsonKeyMatch) text = text.slice(jsonKeyMatch.index).trim();
      else text = text.replace(/^<(?:think|thought)>/i, '').trim();
    }
  }
  if (text.startsWith('```')) {
    hadWrapper = true;
    text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/\s*```[\s\S]*$/, '').trim();
  } else {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fenced && fenced[1].includes('{')) {
      hadWrapper = true;
      text = fenced[1].trim();
    }
  }
  return { text, hadWrapper };
};

/* String-aware balanced-brace scanner: yields every balanced top-level `{ ... }` candidate in order,
 * ignoring non-JSON `{braces}` in preambles AND trailing `{braces}` commentary after the JSON object. */
const scanBalancedCandidates = (text) => {
  const candidates = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('{', cursor);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closedAt = -1;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closedAt = i;
          break;
        }
      }
    }
    if (closedAt !== -1) {
      const hadNoise = start > 0 || text.slice(closedAt + 1).trim().length > 0;
      candidates.push({ slice: text.slice(start, closedAt + 1), complete: true, hadNoise });
      cursor = closedAt + 1;
    } else {
      candidates.push({ slice: text.slice(start), complete: false, hadNoise: start > 0 });
      break;
    }
  }
  return candidates;
};

/**
 * Partial JSON Salvage for `finish_reason === 'length'`:
 * Recovers a truncated response ONLY when the top-level song curation header (`primaryScene` or `summary`+`palette`)
 * and at least 1 complete `{...}` item inside `"sections": [` have already been emitted.
 */
export const salvagePartialJson = (raw) => {
  const { text } = stripReasoningAndFences(raw);
  const start = text.indexOf('{');
  if (start === -1) return null;
  const body = cleanJsonSyntax(text.slice(start));
  const hasCurationHeader = /"primaryScene"\s*:\s*"[a-zA-Z\u4e00-\u9fa5]+"/.test(body)
    || (/"summary"\s*:\s*"/.test(body) && /"palette"\s*:\s*\[/.test(body));
  if (!hasCurationHeader) return null;

  const secMatch = /"sections"\s*:\s*\[/.exec(body);
  if (!secMatch) return null;
  const arrayOpenIdx = secMatch.index + secMatch[0].length - 1;

  let inString = false;
  let escaped = false;
  let objDepth = 0;
  let lastClosedSectionEnd = -1;
  let completedSections = 0;

  for (let i = arrayOpenIdx + 1; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') objDepth += 1;
    else if (ch === '}') {
      if (objDepth > 0) {
        objDepth -= 1;
        if (objDepth === 0) {
          lastClosedSectionEnd = i;
          completedSections += 1;
        }
      }
    } else if (ch === ']' && objDepth === 0) {
      break;
    }
  }

  if (completedSections < 1 || lastClosedSectionEnd < 0) return null;
  const candidate = cleanJsonSyntax(`${body.slice(0, lastClosedSectionEnd + 1)}]}`);
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

export const inspectExtractJson = (raw, { allowPartial = false } = {}) => {
  const { text, hadWrapper } = stripReasoningAndFences(raw);
  if (!text) throw new SyntaxError('empty content after stripping reasoning');
  const candidates = scanBalancedCandidates(text);
  let lastError = null;
  for (const { slice, complete, hadNoise } of candidates) {
    if (!complete) continue;
    try {
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { json: parsed, directJson: !hadWrapper && !hadNoise, salvaged: false };
      }
    } catch (error) {
      lastError = error;
      try {
        const cleaned = cleanJsonSyntax(slice);
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { json: parsed, directJson: false, salvaged: false };
        }
      } catch (cleanErr) {
        lastError = cleanErr;
      }
    }
  }
  if (allowPartial) {
    const salvaged = salvagePartialJson(raw);
    if (salvaged) return { json: salvaged, directJson: false, salvaged: true };
  }
  if (lastError) throw lastError;
  const fallback = cleanJsonSyntax(candidates[0]?.slice ?? text);
  return { json: JSON.parse(fallback), directJson: false, salvaged: false };
};

export const extractJson = (raw, options = {}) => inspectExtractJson(raw, options).json;

const contentOf = (message) => {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  return '';
};

/** Token counts, cache hits and reasoning tokens under the field names in use. */
export const usageOf = (usage) => ({
  input: Number(usage?.prompt_tokens) || 0,
  output: Number(usage?.completion_tokens) || 0,
  cached: Number(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens) || 0,
  reasoning: Number(usage?.completion_tokens_details?.reasoning_tokens) || 0,
});

const assertSecureRequestUrl = (rawUrl) => {
  const rawStr = String(rawUrl ?? '');
  let parsed;
  try {
    parsed = new URL(rawStr);
  } catch {
    throw createLlmError('接口地址格式无效，请填写如 https://api.example.com/v1 的完整地址', { code: 'invalid-url', retryable: false });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createLlmError('接口地址仅支持 https:// 或本机 http:// 协议', { code: 'invalid-protocol', retryable: false });
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    throw createLlmError('接口地址不支持内嵌账号密码或缺少有效主机名', { code: 'userinfo-in-url', retryable: false });
  }
  if (parsed.protocol === 'http:' && (!isLoopbackHostname(parsed.hostname) || !isSecureTransportUrl(rawStr))) {
    throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', retryable: false });
  }
  return parsed;
};

/**
 * Builds clean HTTP headers. When `omitAuth` is true or `apiKey` is empty,
 * `Authorization` is strictly absent (`'Authorization' in headers === false`).
 * Rejects non-loopback `http:` target URLs before attaching credentials.
 */
export const headersFor = (apiKey, omitAuth = false, targetUrl = '') => {
  if (targetUrl) assertSecureRequestUrl(targetUrl);
  const headers = { 'Content-Type': 'application/json' };
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!omitAuth && trimmed) headers.Authorization = `Bearer ${trimmed}`;
  return headers;
};

const isHardQuotaError = (errorText) => /insufficient_quota|quota[_\s-]*exceeded|余额不足|欠费|账户余额|billing|arrears|credit\s*balance/i.test(errorText);
const isAuthErrorBody = (errorText) => /api[_ -]?key.*(?:invalid|not\s+valid|expired|incorrect|unauthorized)|invalid[_ -]?api[_ -]?key|authentication\s+fails|密钥无效|令牌无效|无效的令牌/i.test(errorText);
const isModelErrorBody = (errorText) => /model[_\s-]*(?:not[_\s-]*found|not[_\s-]*exist|invalid|unsupported)|does\s+not\s+exist.*model|model.*does\s+not\s+exist|无此模型|模型不存在/i.test(errorText);

const diagnoseHttpFailure = (status, errorText, model = '') => {
  if (status === 401 || isAuthErrorBody(errorText)) {
    return {
      code: 'auth-invalid',
      authFailure: true,
      quotaFailure: false,
      hint: 'API 密钥无效或已过期，请核对设置中的密钥',
    };
  }
  if (status === 402 || isHardQuotaError(errorText)) {
    return {
      code: 'quota-exhausted',
      authFailure: false,
      quotaFailure: true,
      hint: '账户余额不足或套餐额度已用尽，请前往服务商后台检查额度',
    };
  }
  if (status === 403) {
    return {
      code: 'auth-forbidden',
      authFailure: true,
      quotaFailure: false,
      hint: 'API 密钥没有权限访问该接口或模型（请检查模型权限或地区限制）',
    };
  }
  if (isModelErrorBody(errorText)) {
    return {
      code: 'model-not-found',
      authFailure: false,
      quotaFailure: false,
      hint: `模型名称${model ? `「${model}」` : ''}不存在或未开放（可运行“花笺：测试 AI 连接”查看可用模型）`,
    };
  }
  if (status === 404) {
    return {
      code: 'endpoint-not-found',
      authFailure: false,
      quotaFailure: false,
      hint: '接口路径或模型名不存在（请检查接口地址是否填错，或运行“测试连接”核对可用模型）',
    };
  }
  if (status === 429) {
    return {
      code: 'rate-limited',
      authFailure: false,
      quotaFailure: false,
      hint: '请求过于频繁触发限流，请稍后再试',
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: 'bad-request',
      authFailure: false,
      quotaFailure: false,
      hint: '请求参数不被该接口或模型接受，请检查模型名或关闭“思考”方式',
    };
  }
  if (status >= 500) {
    return {
      code: 'server-error',
      authFailure: false,
      quotaFailure: false,
      hint: '服务商或中转站内部繁忙出错，请稍后再试',
    };
  }
  return { code: `http-${status}`, authFailure: false, quotaFailure: false, hint: '' };
};

/** The request body for this attempt, from the compat record. */
const bodyFor = ({ model, temperature, thinkingFields, system, user, maxTokens = MAX_TOKENS }, compat) => {
  const defaultMaxField = prefersMaxCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens';
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature,
    stream: false,
    response_format: { type: 'json_object' },
    ...thinkingFields,
  };
  body[compat.maxTokensField ?? defaultMaxField] = maxTokens;
  if (compat.reasoningEffort && 'reasoning_effort' in body) body.reasoning_effort = compat.reasoningEffort;
  for (const field of compat.drop ?? []) delete body[field];
  return body;
};

/* Reads a 400/422 body ONLY when it complains about an unsupported optional field.
 * Never retries invalid-key, quota, or model-not-found 400 responses! */
const nextCompat = (compat, body, errorText, model) => {
  if (isAuthErrorBody(errorText) || isHardQuotaError(errorText) || isModelErrorBody(errorText)) {
    return null;
  }
  const text = errorText.toLowerCase();
  const defaultMaxField = prefersMaxCompletionTokens(model) ? 'max_completion_tokens' : 'max_tokens';
  const currentMaxField = compat.maxTokensField ?? defaultMaxField;
  if (currentMaxField === 'max_tokens' && (text.includes('max_tokens') || text.includes('max_completion_tokens'))) {
    return { ...compat, maxTokensField: 'max_completion_tokens' };
  }
  if (currentMaxField === 'max_completion_tokens' && text.includes('max_completion_tokens') && !compat.triedMaxSwap) {
    return { ...compat, maxTokensField: 'max_tokens', triedMaxSwap: true };
  }
  if (body.reasoning_effort === 'none' && text.includes('reasoning_effort') && /value|enum|allowed|invalid|none/i.test(text) && !/unrecognized|unknown|extra_forbidden|not\s+supported/i.test(text)) {
    return { ...compat, reasoningEffort: 'low' };
  }
  if ('response_format' in body && (text.includes('response_format') || text.includes('json_object'))) {
    return { ...compat, drop: [...new Set([...(compat.drop ?? []), 'response_format'])] };
  }
  const named = OPTIONAL_FIELDS.find((field) => field in body && text.includes(field));
  if (named) {
    return { ...compat, drop: [...new Set([...(compat.drop ?? []), named])] };
  }
  const genericUnknownParam = /unknown\s+field|unrecognized\s+request\s+argument|extra_forbidden|additional\s+properties|unsupported\s+parameter|unexpected\s+field/i.test(text);
  if (genericUnknownParam) {
    const fallbackField = OPTIONAL_FIELDS.find((name) => name in body);
    if (fallbackField) return { ...compat, drop: [...new Set([...(compat.drop ?? []), fallbackField])] };
  }
  return null;
};

/* Races a single network call against a hard JS timer AND an AbortSignal, plus `redirect: 'manual'` cross-origin firewall. */
const executeGuardedFetch = async ({ fetch, url, init, timeoutMs, signal, apiKey }) => {
  if (signal?.aborted) throw createAbortError();
  const originParsed = assertSecureRequestUrl(url);
  let currentUrl = originParsed.toString();

  for (let hop = 0; hop <= MAX_SAME_ORIGIN_REDIRECTS; hop += 1) {
    if (signal?.aborted) throw createAbortError();
    const hopParsed = assertSecureRequestUrl(currentUrl);
    const wireUrl = hopParsed.toString();
    const callFetch = async () => {
      const reqInit = { ...init, timeoutMs, redirect: 'manual' };
      try {
        return await fetch(wireUrl, reqInit);
      } catch (err) {
        if (/invalid-arguments[\s\S]*redirect/i.test(String(err?.message ?? err))) {
          const { redirect: _omitted, ...fallbackInit } = reqInit;
          return fetch(wireUrl, fallbackInit);
        }
        throw err;
      }
    };

    const response = await new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(createAbortError());
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.('abort', onAbort);
        reject(createLlmError(`接口请求超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒未响应）`, {
          code: 'timeout',
          retryable: true,
        }));
      }, timeoutMs);
      timer?.unref?.();
      signal?.addEventListener?.('abort', onAbort, { once: true });

      callFetch().then(
        (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', onAbort);
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', onAbort);
          reject(err);
        },
      );
    });

    // Secondary defense: if an underlying fetch implementation followed a redirect silently, verify final `response.url` origin.
    if (response?.url) {
      let finalParsed = null;
      try {
        finalParsed = new URL(response.url, currentUrl);
      } catch {
        finalParsed = null;
      }
      if (finalParsed && finalParsed.protocol === 'http:' && !isLoopbackHostname(finalParsed.hostname)) {
        throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', status: response.status || 302, retryable: false });
      }
      if (finalParsed && finalParsed.origin !== originParsed.origin) {
        throw createLlmError(
          `接口触发跨源重定向（${originParsed.origin} → ${finalParsed.origin}），为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
          { code: 'cross-origin-redirect', status: response.status || 302, retryable: false },
        );
      }
    }

    const isRedirectStatus = response?.type === 'opaqueredirect' || (response?.status >= 300 && response?.status < 400);
    if (!isRedirectStatus) return response;

    const location = readHeader(response?.headers, 'location');
    if (!location) {
      throw createLlmError(
        `接口返回重定向状态（${response?.status || 302}）但未提供安全目标地址，为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
        { code: 'redirect-blocked', status: response?.status || 302, retryable: false },
      );
    }
    let nextParsed;
    try {
      nextParsed = new URL(location, currentUrl);
    } catch {
      throw createLlmError(
        `接口重定向目标地址无效（${redactSecret(location, apiKey).slice(0, 80)}），请在设置中直接填写最终接口地址`,
        { code: 'redirect-blocked', status: response.status, retryable: false },
      );
    }
    if (nextParsed.protocol === 'http:' && !isLoopbackHostname(nextParsed.hostname)) {
      throw createLlmError(INSECURE_HTTP_ERROR, { code: 'insecure-http', status: response.status, retryable: false });
    }
    if (nextParsed.origin !== originParsed.origin || nextParsed.username || nextParsed.password) {
      throw createLlmError(
        `接口触发跨源重定向（${originParsed.origin} → ${nextParsed.origin}），为防止 API 密钥泄露已拦截请求，请在设置中直接填写最终接口地址`,
        { code: 'cross-origin-redirect', status: response.status, retryable: false },
      );
    }
    const method = String(init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && (response.status === 301 || response.status === 302 || response.status === 303)) {
      throw createLlmError(
        `接口地址返回 ${response.status} 重定向（目标路径 ${nextParsed.pathname}），POST 请求会被降级：请在设置中将接口地址更新为最终地址`,
        { code: 'redirect-post-downgrade', status: response.status, retryable: false },
      );
    }
    if (hop >= MAX_SAME_ORIGIN_REDIRECTS) {
      throw createLlmError('接口同源重定向次数过多，请检查接口地址配置', { code: 'redirect-loop', status: response.status, retryable: false });
    }
    currentUrl = nextParsed.toString();
  }
  throw createLlmError('接口重定向异常，请直接填写最终接口地址', { code: 'redirect-loop', retryable: false });
};

const resolveValidatedEndpoint = (baseUrl, endpoint) => {
  const parsed = parseEndpointBase(baseUrl);
  if (!parsed.ok) {
    throw createLlmError(parsed.error, { code: parsed.code, retryable: false });
  }
  const url = endpointUrl(baseUrl, endpoint);
  if (!url) {
    throw createLlmError('还没有选择服务商或填写接口地址', { code: 'no-endpoint', retryable: false });
  }
  assertSecureRequestUrl(url);
  return { url, parsed };
};

const parseResponseJson = (response, apiKey) => {
  try {
    const data = response.json();
    if (!data || typeof data !== 'object') throw new Error('non-object json');
    return data;
  } catch {
    let rawPreview = '';
    try {
      rawPreview = redactSecret(response.text?.() ?? '', apiKey).trim();
    } catch {
      rawPreview = '';
    }
    if (/^<!doctype\s+html|^<html/i.test(rawPreview)) {
      throw createLlmError('接口返回的是网页（HTML）而非 JSON：可能误填了聊天网页地址，请填写 API 接口地址（通常以 /v1 结尾）', {
        code: 'non-json-html',
        retryable: false,
      });
    }
    throw createLlmError('接口返回的不是合法 JSON（接口地址可能填错了）', {
      code: 'non-json-response',
      retryable: false,
    });
  }
};

/**
 * @returns {Promise<{ json, usage, ms, thought: boolean, directJson: boolean, salvaged: boolean, compat }>}
 */
export const chatJson = async ({
  fetch,
  baseUrl,
  apiKey,
  omitAuth = false,
  model,
  temperature,
  thinkingFields = {},
  system,
  user,
  maxTokens,
  compat: start = {},
  retryDelayMs = 350,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
}) => {
  const { url, parsed: endpointInfo } = resolveValidatedEndpoint(baseUrl, 'chat/completions');
  const trimmedModel = String(model ?? '').trim();
  if (!trimmedModel) throw createLlmError('还没有填写模型名', { code: 'no-model', retryable: false });

  let compat = { drop: [], ...start };
  let effectiveMaxTokens = maxTokens ?? MAX_TOKENS;
  let bumpedReasoningBudget = false;
  let transientRetries = 0;
  const started = performance.now();

  for (let attempt = 0; attempt < MAX_COMPAT_STEPS + MAX_TRANSIENT_RETRIES + 2; attempt += 1) {
    if (signal?.aborted) throw createAbortError();
    const body = bodyFor({ model: trimmedModel, temperature, thinkingFields, system, user, maxTokens: effectiveMaxTokens }, compat);
    let response;
    try {
      response = await executeGuardedFetch({
        fetch,
        url,
        init: { method: 'POST', headers: headersFor(apiKey, omitAuth, url), body: JSON.stringify(body) },
        timeoutMs,
        signal,
        apiKey,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error?.name === 'LlmError' && !error.retryable) throw error;
      if (transientRetries < MAX_TRANSIENT_RETRIES) {
        transientRetries += 1;
        await abortableSleep(retryDelayMs * (2 ** (transientRetries - 1)), signal);
        continue;
      }
      const schemeHint = endpointInfo.assumedScheme === 'https' ? '（已自动补全 https://；远程接口仅支持 https://，仅本机回环支持 http://）' : '';
      const cleanMsg = redactSecret(error?.message ?? error, apiKey);
      if (error?.code === 'timeout') {
        throw createLlmError(`${cleanMsg}：服务商或中转站响应过慢，请稍后再试`, { code: 'timeout', retryable: false });
      }
      throw createLlmError(`无法连接接口（${endpointInfo.origin}）：${cleanMsg}${schemeHint}`, {
        code: 'network-unreachable',
        retryable: false,
      });
    }

    if (response.ok) {
      const data = parseResponseJson(response, apiKey);
      const choice = data?.choices?.[0];
      const text = contentOf(choice?.message);
      const usage = usageOf(data?.usage);
      const isTruncated = choice?.finish_reason === 'length';
      const thought = Boolean(
        choice?.message?.reasoning_content
        || choice?.message?.reasoning
        || usage.reasoning > 0
        || /<\/?(?:think|thought)>/i.test(text),
      );

      const strippedCheck = stripReasoningAndFences(text).text;
      if (!text || !strippedCheck) {
        if (isTruncated && thought && !bumpedReasoningBudget && effectiveMaxTokens < 3600) {
          bumpedReasoningBudget = true;
          effectiveMaxTokens = Math.min(4096, Math.max(2800, effectiveMaxTokens * 2));
          continue;
        }
        throw createLlmError(
          isTruncated || thought
            ? '回答被长度上限截断：该模型在思考阶段耗尽了输出长度，请在设置中切换关闭“思考”的方式或更换非推理模型'
            : '接口返回了空内容',
          { code: isTruncated ? 'truncated' : 'empty-response', retryable: false },
        );
      }

      let parsed;
      try {
        parsed = inspectExtractJson(text, { allowPartial: isTruncated });
      } catch {
        if (isTruncated) {
          if (thought && !bumpedReasoningBudget && effectiveMaxTokens < 3600) {
            bumpedReasoningBudget = true;
            effectiveMaxTokens = Math.min(4096, Math.max(2800, effectiveMaxTokens * 2));
            continue;
          }
          throw createLlmError(
            `回答被长度上限截断（${usage.output || '?'} token）：请在设置中确认已关闭“思考”，或更换非推理模型`,
            { code: 'truncated', retryable: false },
          );
        }
        const safePreview = redactSecret(strippedCheck.slice(0, 120), apiKey);
        throw createLlmError(`模型没有按要求返回合法 JSON：${safePreview}`, {
          code: 'invalid-model-json',
          retryable: false,
        });
      }
      return {
        json: parsed.json,
        usage,
        ms: Math.round(performance.now() - started),
        thought,
        directJson: parsed.directJson,
        salvaged: parsed.salvaged,
        compat,
      };
    }

    const errorText = (() => {
      try {
        return redactSecret(response.text?.() ?? '', apiKey);
      } catch {
        return '';
      }
    })();

    const isTransientServer = response.status === 408 || (response.status >= 500 && response.status <= 504);
    const isTransient429 = response.status === 429 && !isHardQuotaError(errorText);
    if ((isTransientServer || isTransient429) && transientRetries < MAX_TRANSIENT_RETRIES) {
      const retryAfterMs = isTransient429 ? parseRetryAfterMs(response.headers) : null;
      if (retryAfterMs !== null && retryAfterMs > MAX_RETRY_AFTER_MS) {
        throw createLlmError(
          `接口返回 429（触发限流，服务商要求等待 ${Math.ceil(retryAfterMs / 1000)} 秒后再试）：${errorText.slice(0, 180) || '请求过于频繁'}`,
          { code: 'rate-limited', status: 429, retryable: false },
        );
      }
      transientRetries += 1;
      const fallbackDelay = Math.round(retryDelayMs * (2 ** (transientRetries - 1)) * (isTransient429 ? 1.5 : 1));
      const waitMs = retryAfterMs !== null ? Math.max(retryDelayMs, retryAfterMs) : fallbackDelay;
      await abortableSleep(waitMs, signal);
      continue;
    }

    const canTryCompat = response.status === 400 || response.status === 422;
    const next = canTryCompat ? nextCompat(compat, body, errorText, trimmedModel) : null;
    if (!next) {
      const diag = diagnoseHttpFailure(response.status, errorText, trimmedModel);
      const detail = errorText.slice(0, 220) || redactSecret(response.statusText ?? '', apiKey);
      throw createLlmError(
        `接口返回 ${response.status}${diag.hint ? `（${diag.hint}）` : ''}${detail ? `：${detail}` : ''}`,
        {
          code: diag.code,
          status: response.status,
          retryable: false,
          authFailure: diag.authFailure,
          quotaFailure: diag.quotaFailure,
        },
      );
    }
    compat = next;
  }
  throw createLlmError('接口连续拒绝请求参数，请更换兼容 OpenAI 协议的模型再试', { code: 'compat-exhausted', retryable: false });
};

/** GET /models, as most OpenAI-compatible servers offer it. */
export const listModels = async ({ fetch, baseUrl, apiKey, omitAuth = false, timeoutMs = LIST_MODELS_TIMEOUT_MS, signal = null }) => {
  const { url, parsed: endpointInfo } = resolveValidatedEndpoint(baseUrl, 'models');
  let response;
  try {
    response = await executeGuardedFetch({
      fetch,
      url,
      init: { method: 'GET', headers: headersFor(apiKey, omitAuth, url) },
      timeoutMs,
      signal,
      apiKey,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error?.name === 'LlmError') throw error;
    throw createLlmError(`无法连接接口（${endpointInfo.origin}）：${redactSecret(error?.message ?? error, apiKey)}`, {
      code: 'network-unreachable',
      retryable: false,
    });
  }
  if (!response.ok) {
    let errorText = '';
    try {
      errorText = redactSecret(response.text?.() ?? '', apiKey);
    } catch {
      errorText = '';
    }
    const diag = diagnoseHttpFailure(response.status, errorText);
    throw createLlmError(
      `获取模型列表失败 ${response.status}${diag.hint ? `（${diag.hint}）` : ''}`,
      { code: diag.code, status: response.status, retryable: false, authFailure: diag.authFailure, quotaFailure: diag.quotaFailure },
    );
  }
  const data = parseResponseJson(response, apiKey);
  const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
  return list.map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name)).filter(Boolean).sort();
};

const PING_SYSTEM = '只输出一个 JSON 对象：{"ok": true, "word": "一个描述夜晚的中文词"}';

/** "测试连接": the model list (when offered), one tiny JSON call, and structured diagnostics. */
export const testConnection = async ({
  fetch,
  baseUrl,
  apiKey,
  omitAuth = false,
  model,
  thinkingFields,
  compat,
  timeoutMs,
  signal = null,
}) => {
  const report = { models: null, modelsError: null, modelListed: null, chat: null, chatError: null, diagnostics: null };
  try {
    report.models = await listModels({
      fetch,
      baseUrl,
      apiKey,
      omitAuth,
      timeoutMs: timeoutMs ? Math.min(timeoutMs, LIST_MODELS_TIMEOUT_MS) : LIST_MODELS_TIMEOUT_MS,
      signal,
    });
    report.modelListed = report.models.length === 0 || !model ? null : report.models.includes(model);
  } catch (error) {
    if (isAbortError(error)) throw error;
    report.modelsError = redactSecret(error?.message ?? error, apiKey);
    // Do not send a second request with an invalid key or cross-origin redirect if /models already caught it!
    if (
      error?.authFailure
      || error?.quotaFailure
      || error?.code === 'cross-origin-redirect'
      || error?.code === 'insecure-http'
      || error?.code === 'invalid-protocol'
      || error?.code === 'invalid-url'
      || error?.code === 'userinfo-in-url'
      || error?.code === 'secret-in-url'
    ) {
      if (model) report.chatError = report.modelsError;
      return report;
    }
  }
  if (model) {
    try {
      report.chat = await chatJson({
        fetch,
        baseUrl,
        apiKey,
        omitAuth,
        model,
        temperature: 0.2,
        thinkingFields,
        system: PING_SYSTEM,
        user: '测试',
        maxTokens: 160,
        compat,
        timeoutMs,
        signal,
      });
      report.diagnostics = {
        latencyMs: report.chat.ms,
        thought: report.chat.thought,
        directJson: report.chat.directJson,
        thinkingHint: report.chat.thought ? '模型仍在输出思考内容，建议在设置中切换关闭“思考”的方式' : '思考已关闭',
        jsonHint: report.chat.directJson ? 'JSON 一次直通' : '含包裹文本，已由平衡栈清洗提取',
      };
    } catch (error) {
      if (isAbortError(error)) throw error;
      report.chatError = redactSecret(error?.message ?? error, apiKey);
    }
  }
  return report;
};
