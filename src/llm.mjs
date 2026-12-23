// OpenAI-compatible chat calls through `folium.net.fetch` (host-side, no CORS,
// timeout at most 60 s), hardened for official & third-party relay endpoints:
// string-aware balanced-brace JSON extraction, unclosed `<think>` & `//` comment
// stripping, Partial JSON Salvage on length truncation, and short backoff retries
// for transient 429 / 5xx / network hiccups.

import { endpointUrl } from './providers.mjs';

const TIMEOUT_MS = 45000;
const MAX_TOKENS = 1400;
const MAX_ATTEMPTS = 6;
const MAX_TRANSIENT_RETRIES = 2;
const OPTIONAL_FIELDS = ['response_format', 'thinking', 'enable_thinking', 'reasoning_effort', 'temperature'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/* Strips `<think>...</think>`, unclosed leading `<think>` preambles, and Markdown code fences. */
const stripReasoningAndFences = (raw) => {
  let text = String(raw ?? '').trim();
  let hadWrapper = false;
  if (/<think>/i.test(text)) {
    hadWrapper = true;
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    // Handle unclosed leading `<think>` reasoning block followed by the JSON object.
    if (/^<think>/i.test(text)) {
      const jsonKeyMatch = /\{\s*"(?:summary|primaryScene|valence|ok)"/.exec(text);
      if (jsonKeyMatch) text = text.slice(jsonKeyMatch.index).trim();
      else text = text.replace(/^<think>/i, '').trim();
    }
  }
  if (text.startsWith('```')) {
    hadWrapper = true;
    text = text.replace(/^```[a-zA-Z]*\s*/, '').replace(/\s*```[\s\S]*$/, '').trim();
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

const redact = (text, apiKey) => String(text)
  .split(apiKey || '\u0000').join('[已隐藏]')
  .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1[已隐藏]')
  .replace(/("?(?:api[_-]?key|authorization|token)"?\s*[:=]\s*"?)[^"\s,}]{8,}/gi, '$1[已隐藏]');

/* What a status means to someone who just pasted a key in. */
const explainStatus = (status) => ({
  401: '密钥无效或已过期',
  402: '账户余额不足',
  403: '没有权限使用这个模型或接口',
  404: '地址或模型名不对（用“测试连接”看看可用的模型）',
  429: '请求太频繁或额度用完了',
}[status] ?? (status >= 500 ? '服务商那边出错了，稍后再试' : ''));

const headersFor = (apiKey) => ({
  'Content-Type': 'application/json',
  ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
});

/** The request body for this attempt, from the compat record. */
const bodyFor = ({ model, temperature, thinkingFields, system, user, maxTokens = MAX_TOKENS }, compat) => {
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature,
    stream: false,
    response_format: { type: 'json_object' },
    ...thinkingFields,
  };
  body[compat.maxTokensField ?? 'max_tokens'] = maxTokens;
  if (compat.reasoningEffort && 'reasoning_effort' in body) body.reasoning_effort = compat.reasoningEffort;
  for (const field of compat.drop ?? []) delete body[field];
  return body;
};

/* Reads a 400/422 body for the field it complains about and returns the next
 * compat record, or null when there is nothing left to try. */
const nextCompat = (compat, body, errorText) => {
  const text = errorText.toLowerCase();
  if ((compat.maxTokensField ?? 'max_tokens') === 'max_tokens' && text.includes('max_tokens')) {
    return { ...compat, maxTokensField: 'max_completion_tokens' };
  }
  if (body.reasoning_effort === 'none' && text.includes('reasoning_effort')) {
    return { ...compat, reasoningEffort: 'low' };
  }
  const named = OPTIONAL_FIELDS.find((field) => field in body && text.includes(field));
  const field = named ?? OPTIONAL_FIELDS.find((name) => name in body);
  if (!field) return null;
  return { ...compat, drop: [...new Set([...(compat.drop ?? []), field])] };
};

const isHardQuota429 = (errorText) => /insufficient_quota|余额不足|欠费|billing/i.test(errorText);

/**
 * @returns {Promise<{ json, usage, ms, thought: boolean, directJson: boolean, salvaged: boolean, compat }>}
 */
export const chatJson = async ({
  fetch,
  baseUrl,
  apiKey,
  model,
  temperature,
  thinkingFields = {},
  system,
  user,
  maxTokens,
  compat: start = {},
  retryDelayMs = 350,
}) => {
  const url = endpointUrl(baseUrl, 'chat/completions');
  if (!url) throw new Error('还没有选择服务商或填写接口地址');
  if (!model) throw new Error('还没有填写模型名');
  let compat = { drop: [], ...start };
  let transientRetries = 0;
  const started = performance.now();

  for (let attempt = 0; attempt < MAX_ATTEMPTS + MAX_TRANSIENT_RETRIES; attempt += 1) {
    const body = bodyFor({ model, temperature, thinkingFields, system, user, maxTokens }, compat);
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers: headersFor(apiKey), body: JSON.stringify(body), timeoutMs: TIMEOUT_MS });
    } catch (error) {
      if (transientRetries < MAX_TRANSIENT_RETRIES) {
        transientRetries += 1;
        await sleep(retryDelayMs * transientRetries);
        continue;
      }
      throw new Error(`连不上接口：${redact(error?.message ?? error, apiKey)}`);
    }

    if (response.ok) {
      let data;
      try {
        data = response.json();
      } catch {
        throw new Error('接口返回的不是 JSON（地址可能填错了）');
      }
      const choice = data?.choices?.[0];
      const text = contentOf(choice?.message);
      const usage = usageOf(data?.usage);
      const isTruncated = choice?.finish_reason === 'length';
      const thought = Boolean(choice?.message?.reasoning_content || choice?.message?.reasoning || usage.reasoning > 0 || /<think>/i.test(text));
      if (!text) {
        throw new Error(isTruncated
          ? '回答被长度上限截断：这个模型可能在“思考”，在设置里换一种关闭思考的方式，或换个模型'
          : '接口返回了空内容');
      }
      let parsed;
      try {
        parsed = inspectExtractJson(text, { allowPartial: isTruncated });
      } catch {
        if (isTruncated) {
          throw new Error(`回答被长度上限截断（${usage.output || '?'} token）：请在设置里确认已关闭“思考”，或换个模型`);
        }
        throw new Error(`模型没有按要求返回 JSON：${text.slice(0, 120)}`);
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
        return redact(response.text(), apiKey);
      } catch {
        return '';
      }
    })();

    const isTransientHttp = (response.status === 429 && !isHardQuota429(errorText))
      || (response.status >= 500 && response.status <= 599);
    if (isTransientHttp && transientRetries < MAX_TRANSIENT_RETRIES) {
      transientRetries += 1;
      await sleep(retryDelayMs * transientRetries * (response.status === 429 ? 1.5 : 1));
      continue;
    }

    const retryable = response.status === 400 || response.status === 422;
    const next = retryable ? nextCompat(compat, body, errorText) : null;
    if (!next) {
      const hint = explainStatus(response.status);
      throw new Error(`接口返回 ${response.status}${hint ? `（${hint}）` : ''}：${errorText.slice(0, 240) || response.statusText}`);
    }
    compat = next;
  }
  throw new Error('接口一直拒绝请求，换个模型试试');
};

/** GET /models, as most OpenAI-compatible servers offer it. */
export const listModels = async ({ fetch, baseUrl, apiKey }) => {
  const url = endpointUrl(baseUrl, 'models');
  if (!url) throw new Error('还没有选择服务商或填写接口地址');
  const response = await fetch(url, { method: 'GET', headers: headersFor(apiKey), timeoutMs: 15000 });
  if (!response.ok) {
    const hint = explainStatus(response.status);
    throw new Error(`获取模型列表失败 ${response.status}${hint ? `（${hint}）` : ''}`);
  }
  const data = response.json();
  const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
  return list.map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name)).filter(Boolean).sort();
};

const PING_SYSTEM = '只输出一个 JSON 对象：{"ok": true, "word": "一个描述夜晚的中文词"}';

/** "测试连接": the model list (when offered), one tiny JSON call, and structured diagnostics. */
export const testConnection = async ({ fetch, baseUrl, apiKey, model, thinkingFields, compat }) => {
  const report = { models: null, modelsError: null, modelListed: null, chat: null, chatError: null, diagnostics: null };
  try {
    report.models = await listModels({ fetch, baseUrl, apiKey });
    report.modelListed = report.models.length === 0 ? null : report.models.includes(model);
  } catch (error) {
    report.modelsError = String(error?.message ?? error);
  }
  if (model) {
    try {
      report.chat = await chatJson({ fetch, baseUrl, apiKey, model, temperature: 0.2, thinkingFields, system: PING_SYSTEM, user: '测试', maxTokens: 120, compat });
      report.diagnostics = {
        latencyMs: report.chat.ms,
        thought: report.chat.thought,
        directJson: report.chat.directJson,
        thinkingHint: report.chat.thought ? '模型仍在输出思考内容，建议在设置中切换关闭“思考”的方式' : '思考已关闭',
        jsonHint: report.chat.directJson ? 'JSON 一次直通' : '含包裹文本，已由平衡栈清洗提取',
      };
    } catch (error) {
      report.chatError = String(error?.message ?? error);
    }
  }
  return report;
};
