// Hydro OJ remote-judge bridge. Yoho submits to a configured Hydro site and polls its record.
// This module never runs untrusted code locally; Hydro and its configured remote judge do that.

export function hydroConfigured(settings) {
  return !!(settings?.hydro?.url ?? settings?.url);
}

const STATUS_BY_CODE = {
  0: 'waiting', 1: 'accepted', 2: 'wrong_answer', 3: 'time_limit_exceeded',
  4: 'memory_limit_exceeded', 5: 'runtime_error', 6: 'runtime_error',
  7: 'compile_error', 8: 'system_error', 9: 'canceled', 10: 'unknown', 11: 'hacked',
  20: 'judging', 21: 'compiling', 22: 'fetched', 30: 'ignored', 31: 'format_error',
  32: 'accepted', 33: 'wrong_answer',
};
const WAITING_CODES = new Set([0, 20, 21, 22]);
const UNFINISHED = /^(waiting|judging|compiling|fetched|pending|running|queued|评测中|正在评测|等待评测|编译中|已获取)/i;

function formEncode(fields) {
  return new URLSearchParams(fields).toString();
}

function parseCsrf(html) {
  const patterns = [
    /<meta\s+[^>]*name=["'](?:csrf-token|X-Csrf-Token|_csrf)["'][^>]*content=["']([^"']+)["']/i,
    /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["'](?:csrf-token|X-Csrf-Token|_csrf)["']/i,
    /<input\s+[^>]*name=["']_csrf["'][^>]*value=["']([^"']+)["']/i,
    /<input\s+[^>]*value=["']([^"']+)["'][^>]*name=["']_csrf["']/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m) return m[1];
  }
  return '';
}

function decodeHtml(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ').trim();
}

function baseUrl(settings) {
  const url = new URL(settings.url);
  const local = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('503: Hydro 地址必须是 HTTPS（本机回环可用 HTTP）');
  }
  return settings.url.replace(/\/+$/, '');
}

function cookieHeader(cookies) {
  return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
}

function absorbCookies(cookies, headers) {
  const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of values) {
    const first = String(raw).split(';')[0];
    const i = first.indexOf('=');
    if (i > 0) cookies.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
  }
}

function parseJsonBody(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  try { return JSON.parse(trimmed); } catch { return null; }
}

function makeSession(settings, fetchImpl) {
  const base = baseUrl(settings);
  const domain = String(settings.domain || 'system');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(domain)) throw new Error('422: Hydro 域 ID 无效');
  const cookies = new Map();
  let csrf = '';
  if (settings.cookie) {
    for (const part of String(settings.cookie).split(';')) {
      const i = part.indexOf('=');
      if (i > 0) cookies.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }
  async function request(pathname, { method = 'GET', body, headers = {}, timeoutMs = 30000 } = {}) {
    const h = {
      'User-Agent': 'YohoOJ/0.1 (+self-hosted Hydro remote judge)',
      Accept: 'application/json, text/html;q=0.9',
      ...headers,
    };
    if (cookies.size) h.Cookie = cookieHeader(cookies);
    let res;
    try {
      res = await fetchImpl(base + pathname, {
        method, headers: h, body, redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error('502: Hydro 请求失败：' + (error?.name === 'TimeoutError' ? '超时' : '网络错误'));
    }
    absorbCookies(cookies, res.headers);
    return res;
  }
  async function readCsrf(text) {
    const token = parseCsrf(text);
    if (token) csrf = token;
    return token;
  }
  async function login() {
    const username = String(settings.username || '');
    const password = String(settings.password || '');
    if (!username || !password) throw new Error('503: 尚未配置 Hydro 机器人账号或登录 Cookie');
    const page = await request('/login');
    if (page.status >= 400) throw new Error(`502: 打开 Hydro 登录页失败（HTTP ${page.status}）`);
    const html = await page.text();
    const token = await readCsrf(html);
    if (!token) throw new Error('502: Hydro 登录页没有 CSRF token（可能被风控或站点版本不兼容）');
    const res = await request('/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-CSRF-Token': token, Referer: base + '/login',
      },
      body: formEncode({ uname: username, password, rememberme: 'on', _csrf: token }),
    });
    const text = await res.text();
    const data = parseJsonBody(text);
    if (res.status >= 400 || (data && (data.error || data.msg) && !data.ok)) {
      throw new Error(`502: Hydro 登录失败（HTTP ${res.status}${data?.error ? '：' + String(data.error).slice(0, 120) : ''}）`);
    }
    if (!cookies.size) throw new Error('502: Hydro 登录后没有会话 Cookie');
  }
  async function ensureLogin() {
    if (!cookies.size) await login();
  }
  return { base, domain, cookies, request, readCsrf, login, ensureLogin, getCsrf: () => csrf, setCsrf: (v) => { csrf = v; } };
}

function pickLanguage(allowed, requested) {
  if (Array.isArray(allowed) && allowed.length) {
    const list = allowed.map((x) => typeof x === 'string' ? x : x?.id || x?.key).filter(Boolean);
    const want = requested === 'c++17' ? /^cc\..*17|^cc.*17/i
      : requested === 'c++14' ? /^cc\..*14|^cc.*14/i
      : /^py|python/i;
    const found = list.find((x) => want.test(x));
    if (found) return found;
    const fallback = requested === 'python3' ? list.find((x) => /py/i.test(x)) : list.find((x) => /^cc/i.test(x));
    if (fallback) return fallback;
    throw new Error(`422: 目标 Hydro 题目不支持语言 ${requested}（允许：${list.join(', ')}）`);
  }
  return requested === 'c++17' ? 'cc.cc17o2' : requested === 'c++14' ? 'cc.cc14o2' : 'py.py3';
}

async function getAllowedLanguages(session, pid) {
  const res = await session.request(`/d/${session.domain}/p/${pid}`);
  if (res.status >= 400) throw new Error(`502: 获取 Hydro 题目 ${pid} 失败（HTTP ${res.status}）`);
  const text = await res.text();
  const data = parseJsonBody(text);
  const langs = data?.pdoc?.config?.langs;
  return Array.isArray(langs) ? langs : null;
}

function parseRid(res, text) {
  const data = parseJsonBody(text);
  if (data && (data.rid || data.rid === 0)) return String(data.rid);
  const m = /"rid"\s*:\s*"?([0-9A-Za-z_-]+)/.exec(text);
  if (m) return m[1];
  const loc = res.headers.get('location') || '';
  const lm = /\/record\/([0-9A-Za-z_-]+)/.exec(loc);
  if (lm) return lm[1];
  return '';
}

const STATUS_PATTERNS = [
  ['partially accepted', 'partial'], ['部分通过', 'partial'], ['未完全通过', 'partial'],
  ['compilation error', 'compile_error'], ['compile error', 'compile_error'], ['编译错误', 'compile_error'], ['编译失败', 'compile_error'],
  ['time limit exceeded', 'time_limit_exceeded'], ['time exceeded', 'time_limit_exceeded'], ['时间超限', 'time_limit_exceeded'], ['运行超时', 'time_limit_exceeded'],
  ['memory limit exceeded', 'memory_limit_exceeded'], ['memory exceeded', 'memory_limit_exceeded'], ['内存超限', 'memory_limit_exceeded'],
  ['runtime error', 'runtime_error'], ['运行时错误', 'runtime_error'], ['运行错误', 'runtime_error'],
  ['system error', 'system_error'], ['系统错误', 'system_error'],
  ['wrong answer', 'wrong_answer'], ['答案错误', 'wrong_answer'], ['错误答案', 'wrong_answer'],
  ['accepted', 'accepted'], ['通过', 'accepted'],
  ['output exceeded', 'runtime_error'], ['输出超限', 'runtime_error'],
];

function parseRecordText(text) {
  const areaMatch = /record-status--text[^>]*>([\s\S]{0,500}?)<\//i.exec(text);
  const area = decodeHtml(areaMatch ? areaMatch[1] : '');
  const haystack = (area || decodeHtml(text)).toLowerCase();
  let verdict = null;
  for (const [needle, value] of STATUS_PATTERNS) {
    const idx = haystack.indexOf(needle);
    if (idx < 0) continue;
    if (needle === '通过' && /[未不没无非待部分]通过/.test(haystack.slice(Math.max(0, idx - 2), idx + 2))) continue;
    verdict = value;
    break;
  }
  let score = null;
  const scoreMatch = /(?:score["']?\s*[:=]\s*["']?|score[^>]{0,80}>\s*)(\d{1,3})/i.exec(text);
  if (scoreMatch) score = Number(scoreMatch[1]);
  let message = '';
  if (verdict === 'compile_error') {
    let best = '';
    for (const m of text.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)) {
      const candidate = decodeHtml(m[1]);
      if (candidate.length > best.length) best = candidate;
    }
    message = best.slice(0, 4000);
  }
  return { verdict, score, message, statusText: area };
}

function recordFromJson(data) {
  const rdoc = data?.rdoc;
  if (!rdoc || typeof rdoc !== 'object') return null;
  const code = Number(rdoc.status);
  const verdict = STATUS_BY_CODE[code] || null;
  return {
    verdict, score: Number.isFinite(Number(rdoc.score)) ? Number(rdoc.score) : null,
    message: Array.isArray(rdoc.compilerTexts) ? rdoc.compilerTexts.join('\n').slice(0, 4000) : '',
    statusText: verdict || '', rawStatus: rdoc.status, waiting: WAITING_CODES.has(code),
  };
}

async function waitForRecord(session, rid, { intervalMs = 700, timeoutMs = 90000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (true) {
    const res = await session.request(`/d/${session.domain}/record/${rid}`, { timeoutMs: 20000 });
    if (res.status === 404) throw new Error(`502: Hydro 记录 ${rid} 不存在`);
    if (res.status === 401 || res.status === 403) throw new Error('502: Hydro 登录状态已失效，请管理员重新配置 Cookie/账号');
    if (res.status >= 400) throw new Error(`502: 获取 Hydro 记录失败（HTTP ${res.status}）`);
    const text = await res.text();
    const data = parseJsonBody(text);
    let rec = data ? recordFromJson(data) : null;
    if (!rec) {
      const parsed = parseRecordText(text);
      rec = { ...parsed, waiting: !parsed.verdict || UNFINISHED.test(parsed.statusText || '') };
      if (!parsed.verdict && UNFINISHED.test(text)) rec.waiting = true;
    }
    if (rec.waiting && (rec.verdict === 'waiting' || rec.verdict === 'judging' || rec.verdict === 'compiling' || rec.verdict === 'fetched' || !rec.verdict)) {
      last = rec;
      if (Date.now() + intervalMs > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      continue;
    }
    if (!rec.verdict) throw new Error('502: 无法识别 Hydro 评测状态' + (rec.statusText ? '：' + rec.statusText.slice(0, 100) : ''));
    const verdict = rec.verdict;
    const score = verdict === 'accepted' ? (rec.score ?? 100) : (rec.score ?? (verdict === 'partial' ? 0 : 0));
    return {
      verdict, score: Math.max(0, Math.min(100, Number(score) || 0)), cases: [],
      message: String(rec.message || '').slice(0, 4000),
      hydro: { rid, url: `${session.base}/d/${session.domain}/record/${rid}` },
    };
  }
  throw new Error('502: Hydro 评测等待超时' + (last?.statusText ? `（最后状态：${last.statusText.slice(0, 80)}）` : ''));
}

export async function requestHydroJudge(hydroSettings, submission, problem, options = {}) {
  if (!hydroSettings?.url) throw new Error('503: 尚未配置 Hydro 远程评测（管理台 → Hydro 远程评测）');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  let spec = problem.spec || problem;
  if (typeof spec === 'string') { try { spec = JSON.parse(spec); } catch { spec = {}; } }
  const remote = spec.remote || {};
  const target = String(remote.target || '');
  let domain = spec.remoteDomain || hydroSettings.domain || 'system';
  let pid = spec.remotePid || (target.includes('/') ? target.slice(target.indexOf('/') + 1) : target);
  if (!pid || !/^[A-Za-z0-9_.-]{1,80}$/.test(pid) || !/^[A-Za-z0-9_-]{1,40}$/.test(domain)) {
    throw new Error('422: 该题缺少合法的 Hydro 远程题目 UID（请在题目管理页配置 Hydro 题目 UID 与域）');
  }
  const session = makeSession(hydroSettings, fetchImpl);
  session.domain = domain;
  await session.ensureLogin();
  let allowed = null;
  try { allowed = await getAllowedLanguages(session, pid); } catch { /* submit page will validate too */ }
  const lang = pickLanguage(allowed, submission.language);
  const submitPage = await session.request(`/d/${domain}/p/${pid}/submit`);
  if (submitPage.status === 401 || submitPage.status === 403) throw new Error('502: Hydro 登录状态已失效（请检查 Cookie/账号）');
  if (submitPage.status >= 400) throw new Error(`502: Hydro 提交页不可用（HTTP ${submitPage.status}）`);
  const pageHtml = await submitPage.text();
  const token = parseCsrf(pageHtml) || session.getCsrf();
  if (!token) throw new Error('502: Hydro 提交页没有 CSRF token');
  let res = await session.request(`/d/${domain}/p/${pid}/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': token,
      'X-Requested-With': 'XMLHttpRequest', Referer: `${session.base}/d/${domain}/p/${pid}/submit`,
    },
    body: formEncode({ code: submission.code, lang, _csrf: token }),
  });
  if (res.status === 403) {
    const fresh = await session.request(`/d/${domain}/p/${pid}/submit`);
    const freshToken = parseCsrf(await fresh.text());
    if (freshToken) {
      res = await session.request(`/d/${domain}/p/${pid}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': freshToken,
          'X-Requested-With': 'XMLHttpRequest', Referer: `${session.base}/d/${domain}/p/${pid}/submit`,
        },
        body: formEncode({ code: submission.code, lang, _csrf: freshToken }),
      });
    }
  }
  const submitText = await res.text();
  if (res.status >= 400) {
    const error = parseJsonBody(submitText)?.error || parseJsonBody(submitText)?.msg || '';
    throw new Error(`502: Hydro 提交失败（HTTP ${res.status}${error ? '：' + String(error).slice(0, 200) : ''}）`);
  }
  const rid = parseRid(res, submitText);
  if (!rid) throw new Error('502: Hydro 没有返回记录 ID' + (submitText ? '：' + decodeHtml(submitText).slice(0, 160) : ''));
  return waitForRecord(session, rid, {
    intervalMs: options.pollIntervalMs ?? 700,
    timeoutMs: options.pollTimeoutMs ?? 90000,
  });
}
