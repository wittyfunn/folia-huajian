// Endpoint presets for OpenAI-compatible chat APIs. A preset only fills in the
// base URL and knows how that provider switches reasoning off; the model name is
// always the user's (model lists change too often to ship), and "测试连接" can
// fetch the provider's own list. Any other OpenAI-compatible endpoint works
// through "自定义".

export const PROVIDERS = {
  custom: { label: '自定义（填下面的接口地址）', url: '' },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1', thinking: 'reasoning_effort' },
  deepseek: { label: 'DeepSeek 深度求索', url: 'https://api.deepseek.com', thinking: 'thinking' },
  dashscope: { label: '阿里云百炼（通义千问）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', thinking: 'enable_thinking' },
  zhipu: { label: '智谱 BigModel（GLM）', url: 'https://open.bigmodel.cn/api/paas/v4', thinking: 'thinking' },
  moonshot: { label: '月之暗面 Kimi', url: 'https://api.moonshot.cn/v1' },
  volcengine: { label: '火山方舟（豆包）', url: 'https://ark.cn-beijing.volces.com/api/v3', thinking: 'thinking' },
  siliconflow: { label: '硅基流动 SiliconFlow', url: 'https://api.siliconflow.cn/v1', thinking: 'enable_thinking' },
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  commandcode: { label: 'Command Code', url: 'https://api.commandcode.ai/provider/v1', thinking: 'reasoning_effort_none' },
  gemini: { label: 'Google Gemini（OpenAI 兼容端点）', url: 'https://generativelanguage.googleapis.com/v1beta/openai', thinking: 'reasoning_effort' },
  ollama: { label: 'Ollama（本机）', url: 'http://localhost:11434/v1', local: true },
  lmstudio: { label: 'LM Studio（本机）', url: 'http://localhost:1234/v1', local: true },
};

/** The request fields each way of switching reasoning off sends. */
export const THINKING_OFF = {
  thinking: { thinking: { type: 'disabled' } },
  enable_thinking: { enable_thinking: false },
  reasoning_effort_none: { reasoning_effort: 'none' },
  reasoning_effort: { reasoning_effort: 'low' },
  none: {},
};

/* Hosts whose switch is known, for "自动" with a custom URL. */
const HOST_RULES = [
  [/deepseek\.com/, 'thinking'],
  [/bigmodel\.cn/, 'thinking'],
  [/volces\.com/, 'thinking'],
  [/dashscope|aliyuncs\.com/, 'enable_thinking'],
  [/siliconflow/, 'enable_thinking'],
  [/commandcode\.ai/, 'reasoning_effort_none'],
  [/api\.openai\.com/, 'reasoning_effort'],
  [/generativelanguage\.googleapis\.com/, 'reasoning_effort'],
];

const NON_REASONING_OPENAI_MODEL = /^(?:openai\/)?(?:gpt-(?:3\.5|4(?:\.1)?o?(?:-mini|-nano|-turbo)?)(?:-\d{4}-\d{2}-\d{2})?|chatgpt-4o-latest)$/i;
const NON_REASONING_GEMINI_MODEL = /^(?:google\/|models\/)?gemini-(?:1\.5-|2\.0-flash(?!-thinking))/i;

/** True for OpenAI o1 / o3 / o4 / gpt-5 reasoning models that prefer `max_completion_tokens`. */
export const prefersMaxCompletionTokens = (model) => /(?:^|\/)(?:o1|o3|o4|gpt-5)(?:[-.]|$)/i.test(String(model ?? '').trim());

/** `auto` resolves by preset, then by host, skipping `reasoning_effort` on known classic non-reasoning models. */
export const thinkingMethodFor = ({ method, provider, url, model = '' }) => {
  if (method && method !== 'auto') return method;
  const raw = PROVIDERS[provider]?.thinking
    ?? HOST_RULES.find(([pattern]) => pattern.test(String(url).toLowerCase()))?.[1]
    ?? 'none';
  const trimmedModel = String(model ?? '').trim();
  if (raw === 'reasoning_effort' && trimmedModel) {
    if (NON_REASONING_OPENAI_MODEL.test(trimmedModel) || NON_REASONING_GEMINI_MODEL.test(trimmedModel)) {
      return 'none';
    }
  }
  return raw;
};

/** The base URL in effect: the user's own, or the preset's. */
export const baseUrlFor = ({ provider, baseUrl }) => String(baseUrl ?? '').trim() || PROVIDERS[provider]?.url || '';

const cleanRawUrlInput = (raw) => String(raw ?? '')
  .replace(/[\u200B-\u200D\uFEFF]/g, '')
  .trim()
  .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
  .trim();

export const INSECURE_HTTP_ERROR = '远程接口必须使用 https:// 加密连接；仅本机回环地址（localhost、127.0.0.1、[::1]）允许使用 http://';

export const isLoopbackHostname = (hostname) => {
  const host = String(hostname ?? '').trim().toLowerCase();
  if (!host) return false;
  if (host === 'localhost') return true;
  if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+localhost$/.test(host)) return true;
  if (host === '[::1]' || host === '::1') return true;
  if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host)) return true;
  return false;
};

const extractRawAuthorityHost = (urlStr) => {
  const schemeIdx = urlStr.indexOf('://');
  if (schemeIdx === -1) return '';
  const authority = (urlStr.slice(schemeIdx + 3).split(/[/?#]/)[0] ?? '');
  if (!authority || authority.includes('@')) return '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) return '';
    const afterBracket = authority.slice(closeIdx + 1);
    if (afterBracket && !/^:\d+$/.test(afterBracket)) return '';
    return authority.slice(0, closeIdx + 1);
  }
  return authority.replace(/:\d+$/, '');
};

/** Verifies a URL string uses `https:` or standard un-obfuscated loopback `http:` without embedded credentials. */
export const isSecureTransportUrl = (rawUrl) => {
  const str = String(rawUrl ?? '').trim();
  if (!str || /\s/.test(str) || str.includes('\\')) return false;
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password || !parsed.hostname) return false;
  const authorityPart = (str.split('://')[1] ?? '').split(/[/?#]/)[0];
  if (authorityPart.includes('@')) return false;
  if (parsed.protocol === 'http:') {
    const rawHost = extractRawAuthorityHost(str);
    if (!rawHost || rawHost.toLowerCase() !== parsed.hostname.toLowerCase()) return false;
    if (!isLoopbackHostname(parsed.hostname)) return false;
  }
  return true;
};

const looksLikeBareLocalHost = (raw) => /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+localhost|127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(raw);

/**
 * Parses and normalizes a raw base URL string into canonical `{ origin, basePath, canonicalUrl, isLocal }`,
 * or `{ ok: false, code, error }` with a clear Chinese diagnostic.
 */
export const parseEndpointBase = (rawBase) => {
  const cleaned = cleanRawUrlInput(rawBase);
  if (!cleaned) {
    return { ok: false, code: 'no-endpoint', error: '还没有选择服务商或填写接口地址' };
  }
  if (/\s/.test(cleaned)) {
    return { ok: false, code: 'whitespace-in-url', error: '接口地址中包含多余空格，请检查后重试' };
  }
  if (cleaned.includes('\\')) {
    return { ok: false, code: 'backslash-in-url', error: '接口地址包含反斜杠“\\”，请改为英文正斜杠 https://...' };
  }
  if (/^https?：\/\//i.test(cleaned)) {
    return { ok: false, code: 'fullwidth-colon', error: '接口地址包含中文冒号，请改为英文 https:// 或 http://' };
  }
  if (/^https?\/\/[^/]/i.test(cleaned) || /^:\/\//.test(cleaned)) {
    return { ok: false, code: 'missing-scheme', error: '接口地址协议格式有误，请以完整的 https:// 或 http:// 开头' };
  }

  let candidate = cleaned;
  let assumedScheme = null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(candidate);
  if (schemeMatch) {
    const proto = schemeMatch[1].toLowerCase();
    if (proto !== 'http' && proto !== 'https') {
      return { ok: false, code: 'invalid-protocol', error: '接口地址仅支持 https:// 或本机 http:// 协议' };
    }
  } else if (looksLikeBareLocalHost(candidate)) {
    assumedScheme = 'http';
    candidate = `http://${candidate}`;
  } else {
    const hostPart = candidate.split(/[/?#]/)[0];
    if (!hostPart.includes('.') && !/:\d+$/.test(hostPart)) {
      return {
        ok: false,
        code: 'missing-scheme',
        error: '接口地址缺少 https:// 或域名格式不完整（例如 https://api.example.com/v1；若已选服务商预设可留空）',
      };
    }
    assumedScheme = 'https';
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, code: 'invalid-url', error: '接口地址格式无效，请填写如 https://api.example.com/v1 的完整地址' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'invalid-protocol', error: '接口地址仅支持 https:// 或本机 http:// 协议' };
  }
  if (parsed.username || parsed.password || /@/.test(candidate.split(/[/?#]/)[2] ?? '')) {
    return { ok: false, code: 'userinfo-in-url', error: '接口地址不支持内嵌账号密码，请将密钥填入下方“API 密钥”加密框' };
  }
  if (!parsed.hostname) {
    return { ok: false, code: 'invalid-url', error: '接口地址缺少有效域名或主机名' };
  }
  const rawHost = extractRawAuthorityHost(candidate);
  const literalLoopbackMatch = Boolean(rawHost) && rawHost.toLowerCase() === parsed.hostname.toLowerCase();
  const isLocal = literalLoopbackMatch && isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === 'http:' && !isLocal) {
    return { ok: false, code: 'insecure-http', error: INSECURE_HTTP_ERROR };
  }
  if (parsed.search && /(?:^|[?&])(?:x[_-]?api[_-]?key|api[_-]?key|key|token|secret|access[_-]?token|auth)=/i.test(parsed.search)) {
    return { ok: false, code: 'secret-in-url', error: '请勿将密钥直接拼在接口地址 URL 参数中，请填入下方“API 密钥”加密框' };
  }

  let basePath = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions?|models)$/i, '')
    .replace(/\/+$/, '');
  if (!basePath) basePath = '/v1';

  const origin = parsed.origin;
  const canonicalUrl = `${origin}${basePath}`;
  const querySuffix = `${parsed.search || ''}`;

  return {
    ok: true,
    origin,
    hostname: parsed.hostname.toLowerCase(),
    protocol: parsed.protocol,
    basePath,
    canonicalUrl,
    targetId: canonicalUrl,
    isLocal,
    assumedScheme,
    querySuffix,
  };
};

/** Resolves `{ provider, baseUrl }` into a canonical endpoint target identity for auth gating & requests. */
export const resolveEndpointTarget = ({ provider = 'custom', baseUrl = '' } = {}) => {
  const customUrl = cleanRawUrlInput(baseUrl);
  const preset = PROVIDERS[provider] ?? null;
  const effectiveRaw = customUrl || preset?.url || '';
  const parsed = parseEndpointBase(effectiveRaw);
  if (!parsed.ok) return parsed;
  if (parsed.protocol === 'http:' && !parsed.isLocal) {
    return { ok: false, code: 'insecure-http', error: INSECURE_HTTP_ERROR };
  }
  const presetNoAuth = Boolean(!customUrl && preset?.local && parsed.isLocal);
  const isLocal = Boolean(parsed.isLocal);
  const presetTitle = !customUrl && preset && provider !== 'custom' ? preset.label.replace(/（.*?）/g, '').trim() : '';
  const label = presetTitle ? `${presetTitle} (${parsed.origin})` : parsed.canonicalUrl;
  return {
    ...parsed,
    provider: String(provider ?? 'custom'),
    customBaseUrl: Boolean(customUrl),
    isLocal,
    presetNoAuth,
    label,
  };
};

/** Local servers (Ollama, LM Studio, localhost, *.localhost, 127.0.0.0/8, [::1]) need no key by default. */
export const isLocalUrl = (url) => {
  const parsed = parseEndpointBase(url);
  return Boolean(parsed.ok && parsed.isLocal);
};

/**
 * `<base>/<endpoint>`: a bare host gets `/v1` first (DeepSeek, most gateways);
 * a base that already has a path (`/v1`, `/api/v3`, `/v1beta/openai`) is used
 * as is. A full `.../chat/completions` (or singular typo) URL is trimmed back to its base first.
 */
export const endpointUrl = (base, endpoint) => {
  const cleaned = cleanRawUrlInput(base);
  if (!cleaned) return null;
  const parsed = parseEndpointBase(cleaned);
  if (!parsed.ok) return null;
  return `${parsed.canonicalUrl}/${String(endpoint).replace(/^\/+/, '')}${parsed.querySuffix}`;
};
