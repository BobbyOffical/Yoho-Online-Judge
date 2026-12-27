#!/usr/bin/env node
// Yoho CSP local file collector.
// Exam folders are scanned only after the server confirms end time.
// Usage:
//   node src/collector.js --server https://yoho.example.com --token <collectorToken> --root D:\exam

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

export function safeName(name, re) {
  if (typeof name !== 'string' || !re.test(name)) throw new Error('invalid name: ' + name);
  return name;
}

function regularFile(p) {
  try {
    const st = fs.lstatSync(p);
    return st.isFile() && !st.isSymbolicLink() ? st : null;
  } catch { return null; }
}

export async function collectFiles(root, exam) {
  const base = path.resolve(root);
  const policy = exam.policy || {};
  const extensions = policy.extensions || ['cpp', 'cc', 'c'];
  const maxSize = Number(policy.maxSize || 1024 * 1024);
  const files = [];
  const errors = [];
  for (const entry of exam.entries || []) {
    const examNo = safeName(entry.examNo, /^[A-Za-z0-9_-]{1,40}$/);
    const dir = path.join(base, examNo);
    if (!fs.existsSync(dir)) { errors.push({ examNo, message: '缺少准考证号目录' }); continue; }
    for (const task of exam.tasks || []) {
      const slug = safeName(task.slug, /^[a-z0-9_]{1,40}$/);
      const candidates = extensions.map((ext) => path.join(dir, slug, `${slug}.${ext}`));
      const candidates2 = extensions.map((ext) => path.join(dir, `${slug}.${ext}`));
      const found = [...candidates, ...candidates2].map((p) => ({ p, st: regularFile(p) })).find((x) => x.st);
      if (!found) { errors.push({ examNo, problem: task.pid, message: '缺少源文件' }); continue; }
      if (found.st.size > maxSize) { errors.push({ examNo, problem: task.pid, message: '源文件超过大小限制' }); continue; }
      const buf = fs.readFileSync(found.p);
      files.push({
        examNo,
        problem: task.pid,
        fileName: path.basename(found.p),
        size: buf.length,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        contentBase64: buf.toString('base64'),
      });
    }
  }
  return { files, errors };
}

export async function waitForServerEnd({ fetchImpl = fetch, server, token, contestId, pollMs = 5000, timeoutMs = 24 * 3600 * 1000, log = () => {} }) {
  const deadline = Date.now() + timeoutMs;
  const url = server.replace(/\/$/, '') + `/api/collector/contests/${encodeURIComponent(contestId)}/clock`;
  while (Date.now() < deadline) {
    try {
      const r = await fetchImpl(url, { headers: { Authorization: 'Bearer ' + token } });
      if (r.ok) {
        const clock = await r.json();
        if (Number.isFinite(clock.now) && Number.isFinite(clock.end)) {
          if (clock.now >= clock.end) return clock;
          log(`等待考试结束：服务器剩余 ${Math.ceil((clock.end - clock.now) / 1000)} 秒`);
        }
      } else if (r.status === 401 || r.status === 403) {
        throw new Error('收卷令牌无效或已撤销');
      }
    } catch (e) {
      if (e.message === '收卷令牌无效或已撤销') throw e;
      log('服务器暂时不可达，稍后重试');
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('等待考试结束超时');
}

export async function runCollector(options) {
  const {
    server, token, root, examNo = null,
    fetchImpl = fetch, pollMs = 5000, stateDir = path.join(process.cwd(), '.yoho-collector'),
    log = console.log, timeoutMs = 24 * 3600 * 1000,
  } = options;
  if (!server || !token || !root) throw new Error('需要 --server、--token、--root');
  const headers = { Authorization: 'Bearer ' + token };
  const serverBase = server.replace(/\/$/, '');
  let current;
  try {
    const r = await fetchImpl(serverBase + '/api/collector/current', { headers });
    if (!r.ok) throw new Error('无法查询收卷任务：' + r.status);
    current = await r.json();
  } catch (e) { throw new Error(e.message); }
  if (!current.contest) { log('当前没有分配给此令牌的收卷任务。'); return { uploaded: 0, files: 0 }; }
  const contest = current.contest;
  log(`收卷任务：${contest.title}，将在服务器确认结束后自动收取源文件。`);
  await waitForServerEnd({ fetchImpl, server, token, contestId: contest.id, pollMs, timeoutMs, log });
  const planRes = await fetchImpl(serverBase + `/api/collector/contests/${contest.id}/plan`, { headers });
  if (!planRes.ok) throw new Error('无法读取收卷计划：' + planRes.status);
  const exam = await planRes.json();
  const result = await collectFiles(root, exam);
  if (result.files.length === 0) {
    log('未找到可收取的源文件。' + JSON.stringify(result.errors));
    return { uploaded: 0, files: 0, errors: result.errors };
  }
  // Keep an immutable local snapshot before upload.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snap = path.join(stateDir, contest.id, stamp);
  fs.mkdirSync(snap, { recursive: true });
  for (const f of result.files) {
    const safe = path.join(snap, f.examNo, f.problem);
    fs.mkdirSync(safe, { recursive: true });
    fs.writeFileSync(path.join(safe, f.fileName), Buffer.from(f.contentBase64, 'base64'));
  }
  fs.writeFileSync(path.join(snap, 'manifest.json'), JSON.stringify({ exam, files: result.files.map(({ contentBase64, ...rest }) => rest), errors: result.errors }, null, 2));
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetchImpl(serverBase + `/api/collector/contests/${contest.id}/batches`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: result.files }),
      });
      if (res.ok) {
        const data = await res.json();
        log(`已上传 ${result.files.length} 个文件，服务器已接收（${data.accepted} 个新文件）。`);
        return { uploaded: result.files.length, accepted: data.accepted, files: result.files.length, errors: result.errors, snapshot: snap };
      }
      const text = await res.text();
      lastErr = new Error(`服务器拒收（${res.status}）：${text.slice(0, 200)}`);
      if (![408, 429, 500, 502, 503].includes(res.status)) break;
    } catch (e) { lastErr = e; }
    await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
  }
  throw Object.assign(new Error(`上传失败：${lastErr?.message || '未知错误'}。本地快照保留在 ${snap}`), { snapshot: snap });
}

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const options = {
    server: args.server || env.YOHO_SERVER,
    token: args.token || env.YOHO_COLLECTOR_TOKEN,
    root: args.root || env.YOHO_ROOT,
    stateDir: args.state || env.YOHO_COLLECTOR_STATE,
    pollMs: Number(args.poll || env.YOHO_COLLECTOR_POLL || 5000),
  };
  if (options.stateDir === undefined) delete options.stateDir;
  runCollector(options).catch((e) => { console.error(e.message); process.exit(1); });
}
