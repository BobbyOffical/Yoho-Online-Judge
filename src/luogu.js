// Authorized, low-rate Luogu public problem importer.
// It reads one public problem page at a time, never logs in, never stores cookies,
// and never tries to bypass CAPTCHA/429/403. Operators must confirm they are allowed
// to reuse the problem statement; Luogu content is not automatically licensed.

export function validLuoguUid(uid) {
  return typeof uid === 'string' && /^[A-Za-z][A-Za-z0-9_-]{1,19}$/.test(uid);
}

/** Expand comma/space separated problem IDs and inclusive ranges such as P1001-P1010 or 1001-1010. */
export function expandLuoguUids(input, max = 99) {
  const pieces = (Array.isArray(input) ? input : [input])
    .flatMap((value) => String(value ?? '').split(/[\s,，;；]+/)).map((value) => value.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const piece of pieces) {
    const range = /^([A-Za-z]*)(\d+)\s*-\s*([A-Za-z]*)(\d+)$/.exec(piece);
    if (range) {
      const prefixA = (range[1] || range[3] || 'P').toUpperCase();
      const prefixB = (range[3] || range[1] || 'P').toUpperCase();
      if (prefixA !== prefixB) throw new Error('422: 洛谷题号范围的起止前缀不一致');
      const start = Number(range[2]);
      const end = Number(range[4]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) throw new Error('422: 洛谷题号范围无效');
      if (end - start + 1 > max) throw new Error(`422: 一次最多导入 ${max} 道洛谷题（范围内包含 ${end - start + 1} 道）`);
      for (let n = start; n <= end; n++) {
        const uid = `${prefixA}${n}`;
        if (!validLuoguUid(uid)) throw new Error('422: 洛谷题号格式无效：' + uid);
        if (!seen.has(uid)) { seen.add(uid); out.push(uid); }
      }
    } else {
      if (!validLuoguUid(piece)) throw new Error('422: 洛谷题号格式无效（例如 P1001 或 P1001-P1010）');
      if (!seen.has(piece)) { seen.add(piece); out.push(piece); }
    }
    if (out.length > max) throw new Error(`422: 一次最多导入 ${max} 道洛谷题`);
  }
  if (!out.length) throw new Error('422: 请输入洛谷题号或范围（例如 P1001-P1005）');
  return out;
}

function stripTag(html) {
  return String(html || '').replace(/<[^>]+>/g, '').trim();
}

function parseLuoguJsonText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('洛谷返回空内容');
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    try { return JSON.parse(trimmed); } catch { /* fall through to HTML injection extraction */ }
  }
  const encoded = /_feInjection\s*=\s*JSON\.parse\(decodeURIComponent\(["']([\s\S]*?)["']\)\)/.exec(text);
  if (encoded) {
    try { return JSON.parse(decodeURIComponent(encoded[1])); } catch { /* invalid */ }
  }
  const direct = /_feInjection\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(text);
  if (direct) {
    try { return JSON.parse(direct[1]); } catch { /* invalid */ }
  }
  throw new Error('洛谷页面中没有找到题目数据（可能需要登录、验证码或站点改版）');
}

function contentValue(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    return String(value.zh ?? value['zh-CN'] ?? value.en ?? Object.values(value).find((v) => typeof v === 'string') ?? '');
  }
  return '';
}

function normalizeTimeMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 && value < 100 ? Math.round(value * 1000) : Math.round(value);
  }
  const m = /(\d+(?:\.\d+)?)\s*(ms|s)/i.exec(String(value || ''));
  if (m) return Math.max(1, Math.round(Number(m[1]) * (m[2].toLowerCase() === 's' ? 1000 : 1)));
  return 1000;
}

function normalizeMemoryMb(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1024 * 1024) return Math.round(value / 1024 / 1024);
    if (value > 2048) return Math.round(value / 1024);
    return Math.round(value || 256);
  }
  const m = /(\d+(?:\.\d+)?)\s*(kb|k|mb|m|gb|g)/i.exec(String(value || ''));
  if (!m) return 256;
  const k = m[2].toLowerCase()[0];
  return Math.max(1, Math.round(Number(m[1]) * (k === 'g' ? 1024 : k === 'k' ? 1 / 1024 : 1)));
}

export function normalizeLuoguProblem(data) {
  const current = data?.data || data?.currentData || data || {};
  const problem = current.problem || current.pdoc || current;
  if (!problem || typeof problem !== 'object') throw new Error('洛谷题面数据结构无效');
  const pid = String(problem.pid || problem.id || '').trim();
  const title = String(problem.title || problem.name || problem.contenu?.name || '').trim();
  if (!pid || !title) throw new Error('洛谷题面缺少题号或标题');
  if (!validLuoguUid(pid)) throw new Error('洛谷题号格式无效');
  const parts = [];
  const push = (heading, value) => {
    const text = contentValue(value).trim();
    if (text) parts.push(`## ${heading}\n\n${text}`);
  };
  if (problem.contenu && typeof problem.contenu === 'object') {
    push('题目背景', problem.contenu.background);
    push('题目描述', problem.contenu.description);
    push('输入格式', problem.contenu.formatI ?? problem.contenu.inputFormat);
    push('输出格式', problem.contenu.formatO ?? problem.contenu.outputFormat);
  } else {
    if (problem.background) push('题目背景', problem.background);
    const content = contentValue(problem.content);
    if (content) parts.push(content);
    else {
      push('题目描述', problem.description);
      push('输入格式', problem.inputFormat ?? problem.input_format);
      push('输出格式', problem.outputFormat ?? problem.output_format);
    }
    if (content) {
      if (problem.inputFormat ?? problem.input_format) push('输入格式', problem.inputFormat ?? problem.input_format);
      if (problem.outputFormat ?? problem.output_format) push('输出格式', problem.outputFormat ?? problem.output_format);
    }
  }
  const samples = Array.isArray(problem.samples) ? problem.samples : [];
  const normalizedSamples = [];
  for (const sample of samples) {
    if (Array.isArray(sample)) {
      normalizedSamples.push({ input: String(sample[0] ?? ''), output: String(sample[1] ?? '') });
    } else if (sample && typeof sample === 'object') {
      normalizedSamples.push({ input: contentValue(sample.input), output: contentValue(sample.output) });
    } else if (typeof sample === 'string') {
      const m = /```input\d*\s*([\s\S]*?)```[\s\S]*?```output\d*\s*([\s\S]*?)```/i.exec(sample);
      if (m) normalizedSamples.push({ input: m[1].trim(), output: m[2].trim() });
    }
  }
  if (normalizedSamples.length) {
    parts.push('## 样例\n\n' + normalizedSamples.map((s, i) =>
      `### 样例 ${i + 1}\n\n\`\`\`input\n${s.input}\n\`\`\`\n\n\`\`\`output\n${s.output}\n\`\`\``).join('\n\n'));
  }
  if (problem.contenu?.hint ?? problem.hint) push('提示', problem.contenu?.hint ?? problem.hint);
  else if (problem.note) push('说明', problem.note);
  const tags = Array.isArray(problem.tags)
    ? problem.tags.map((t) => typeof t === 'string' ? t : t?.name || t?.id).filter(Boolean).map(String)
    : [];
  const limits = Array.isArray(problem.limits) ? (problem.limits[0] || {}) : (problem.limits || {});
  const firstLimit = (value) => Array.isArray(value) ? value[0] : value;
  return {
    uid: pid, title, statement: parts.join('\n\n').slice(0, 60000),
    timeMs: normalizeTimeMs(firstLimit(limits.time ?? limits.timeLimit ?? problem.timeLimit ?? problem.time_limit ?? problem.time)),
    memoryMb: normalizeMemoryMb(firstLimit(limits.memory ?? limits.memoryLimit ?? problem.memoryLimit ?? problem.memory_limit ?? problem.memory)),
    samples: normalizedSamples.slice(0, 10),
    tags, difficulty: problem.difficulty ?? null,
    url: `https://www.luogu.com.cn/problem/${encodeURIComponent(pid)}`,
  };
}

export async function fetchLuoguProblem(uid, { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (!validLuoguUid(uid)) throw new Error('422: 洛谷题号格式无效（例如 P1001）');
  const url = `https://www.luogu.com.cn/problem/${encodeURIComponent(uid)}?_contentOnly=1`;
  let res;
  try {
    res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json, text/html;q=0.9',
        'User-Agent': 'YohoOJ/0.1 (authorized self-hosted problem import; low-rate)',
        'x-luogu-type': 'content-only',
        'x-lentille-request': 'content-only',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error('502: 洛谷题面抓取失败：' + (error?.name === 'TimeoutError' ? '请求超时' : '网络错误或被站点拒绝'));
  }
  if (res.status === 403 || res.status === 429) {
    throw new Error(`502: 洛谷返回 HTTP ${res.status}（需要验证码/风控或频率限制），Yoho 不会绕过，请稍后重试或改用手动录入/授权题包`);
  }
  if (!res.ok) throw new Error(`502: 洛谷题面抓取失败（HTTP ${res.status}）`);
  const text = await res.text();
  if (text.length > 4 * 1024 * 1024) throw new Error('502: 洛谷题面响应过大');
  let data;
  try { data = parseLuoguJsonText(text); } catch (error) { throw new Error('502: ' + error.message); }
  const normalized = normalizeLuoguProblem(data);
  if (normalized.uid.toLowerCase() !== uid.toLowerCase()) {
    throw new Error(`502: 洛谷返回的题号 ${normalized.uid} 与请求 ${uid} 不一致`);
  }
  return normalized;
}

export function luoguDraftProblem(lp, license) {
  return {
    pid: lp.uid,
    title: lp.title,
    statement: lp.statement,
    tags: lp.tags,
    spec: {
      // Luogu statements are judged locally; AI generates test data. No remote judge.
      type: 'default',
      filename: null, timeMs: lp.timeMs, memoryMb: lp.memoryMb,
      checkerType: 'default', cases: [], subtasks: [],
      samples: lp.samples, sourceUrl: lp.url,
    },
  };
}
