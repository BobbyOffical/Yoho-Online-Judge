#!/usr/bin/env node
// Yoho standalone judge adapter for go-judge.
//
// API: POST /evaluate { language, code, pid?, packageBase64 }
// Response: { verdict, score, cases:[{id,status,time_ms,memory_kb}], subtasks:[...], message }
//
// All untrusted compilation/execution happens in the go-judge sandbox (default http://127.0.0.1:5050).
// This adapter only extracts packages, constructs go-judge requests, compares expected outputs,
// and aggregates scores.

import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { unpack, archiveLimits } from './archive.js';
import { readPackage } from './package.js';

const SANDBOX = (process.env.YOHO_SANDBOX || 'http://127.0.0.1:5050').replace(/\/$/, '');
const PORT = Number(process.env.YOHO_JUDGE_PORT || 5051);
const HOST = process.env.YOHO_JUDGE_HOST || '127.0.0.1';
const SERVICE_TOKEN = process.env.YOHO_JUDGE_SERVICE_TOKEN || '';
const WORK_ROOT = process.env.YOHO_JUDGE_WORK || path.join(os.tmpdir(), 'yoho-judge-work');

// ---- sandbox calls -------------------------------------------------------
async function post(json) {
  const res = await fetch(SANDBOX + '/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(json), signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error('沙箱返回 HTTP ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data) || data.length !== 1) throw new Error('沙箱返回格式异常');
  return data[0];
}
async function fetchFile(id) {
  const res = await fetch(SANDBOX + '/file/' + encodeURIComponent(String(id)), { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('读取沙箱输出文件失败');
  return Buffer.from(await res.arrayBuffer());
}
async function dropFiles(ids) {
  for (const id of ids) {
    try { await fetch(SANDBOX + '/file/' + encodeURIComponent(String(id)), { method: 'DELETE', signal: AbortSignal.timeout(5000) }); } catch {}
  }
}
const b64 = (x) => Buffer.from(x).toString('base64');

// ---- language definitions (fixed trusted argv, no shell) -----------------
const RUN_ENV = ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'HOME=/w', 'TMPDIR=/w'];
export function languageConfig(lang) {
  const key = String(lang || '').trim().toLowerCase();
  if (['c++17', 'cpp17', 'cc.cc17o2', 'c++', 'cc', 'c'].includes(key)) {
    return {
      id: 'c++17', codeFile: 'main.cpp', target: 'main',
      compile: ['/usr/bin/g++', '-std=gnu++17', '-O2', '-pipe', '-o', 'main', 'main.cpp'],
      run: ['./main'], timeRate: 1,
    };
  }
  if (['c++14', 'cpp14', 'cc.cc14o2'].includes(key)) {
    return {
      id: 'c++14', codeFile: 'main.cpp', target: 'main',
      compile: ['/usr/bin/g++', '-std=gnu++14', '-O2', '-pipe', '-o', 'main', 'main.cpp'],
      run: ['./main'], timeRate: 1,
    };
  }
  if (['python3', 'python', 'py3', 'py.py3'].includes(key)) {
    return {
      id: 'python3', codeFile: 'main.py', target: 'main.py',
      compile: ['/usr/bin/python3', '-c', 'import py_compile as p; p.compile("main.py", cfile="main.pyc", doraise=True)'],
      run: ['/usr/bin/python3', 'main.py'], timeRate: 2,
    };
  }
  throw new Error('不支持的评测语言：' + lang);
}

// ---- grading -------------------------------------------------------------
export async function grade({ language, code, packageBase64, ioMode = 'default' }) {
  if (typeof code !== 'string' || !code.trim() || code.length > 512 * 1024) throw new Error('代码为空或超过 512 KiB');
  const lang = languageConfig(language);
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  const work = fs.mkdtempSync(path.join(WORK_ROOT, 'job-'));
  const idsToDrop = [];
  try {
    if (!packageBase64) throw new Error('缺少题包');
    const zip = Buffer.from(packageBase64, 'base64');
    if (zip.length > archiveLimits.packed) throw new Error('题包过大');
    const zipPath = path.join(work, 'problem.zip');
    const pkgDir = path.join(work, 'pkg');
    fs.writeFileSync(zipPath, zip);
    unpack(zipPath, pkgDir);
    const pkg = readPackage(pkgDir);
    if (!pkg.supported) throw new Error('暂不支持该题型（仅普通程序题）');
    const spec = pkg.spec;
    if (!Array.isArray(spec.cases) || spec.cases.length === 0) throw new Error('题包没有测试数据');
    if (spec.type !== 'default' || spec.checkerType !== 'default') throw new Error('仅支持默认比较器');
    const testDir = path.join(pkg.root, 'testdata');
    // Library practice always uses standard IO. A CSP contest keeps the
    // problem's configured filename so it runs in official-style file IO mode.
    const fileIo = ioMode === 'stdio' ? null : spec.filename;
    

    // 1) compile inside go-judge
    const isCpp = lang.id === 'c++17' || lang.id === 'c++14';
    const compArgs = isCpp
      ? ['/usr/bin/python3', '-c', 'import subprocess,sys;sys.exit(subprocess.run(sys.argv[1:]).returncode)', '/usr/bin/g++', '-std=' + (lang.id === 'c++14' ? 'gnu++14' : 'gnu++17'), '-O2', '-pipe', '-o', lang.target, 'main.cpp']
      : lang.compile;
    const comp = await post({
      requestId: 'compile',
      cmd: [{
        args: compArgs,
        copyIn: { [lang.codeFile]: { content: code } },
        files: [{ name: 'stdout', max: 1024 * 1024 }, { name: 'stderr', max: 1024 * 1024 }],
        copyOutCached: [lang.target],
        cpuLimit: 15000000000, realCpuLimit: 15000000000, clockLimit: 20000000000,
        memoryLimit: 512 * 1024 * 1024, stackLimit: 256 * 1024 * 1024, procLimit: 128,
        env: RUN_ENV,
      }],
      pipeMapping: [],
    });
    if (comp.status !== 'Accepted' || comp.exitStatus !== 0) {
      const message = [comp.files?.stdout, comp.files?.stderr, comp.error].filter(Boolean).join('\n').slice(0, 4000) || '编译失败';
      await dropFiles(Object.values(comp.fileIds || {}));
      return { verdict: 'compile_error', score: 0, cases: [], subtasks: [], message };
    }
    const exeId = comp.fileIds?.[lang.target];
    if (!exeId) throw new Error('编译产物缺失');
    idsToDrop.push(exeId);

    // 2) run cases in go-judge
    const caseResults = [];
    let allOk = true;
    for (const c of spec.cases) {
      const timeMs = c.timeMs;
      const memoryMB = c.memoryMb;
      const input = fs.readFileSync(path.join(testDir, c.input));
      const args = lang.run.slice();
      // File IO conventions: filename given in config.yaml; program reads/writes in current directory.
      const copyIn = { [lang.target]: { fileId: exeId } };
      const outputs = ['stdout'];
      if (fileIo) {
        copyIn[fileIo + '.in'] = { content: input.toString('utf8') };
        outputs.push(fileIo + '.out');
      }
      for (const extra of spec.userExtra || []) {
        const p = path.join(testDir, extra);
        if (fs.existsSync(p)) copyIn[extra] = { content: fs.readFileSync(p, 'utf8') };
      }
      // go-judge's files array is [stdin, stdout, stderr]. The first entry is
      // the actual stdin stream; putting a Collector there leaves stdin empty.
      const files = [
        fileIo ? { content: '' } : { content: input.toString('utf8') },
        { name: 'stdout', max: 32 * 1024 * 1024 },
        { name: 'stderr', max: 1024 * 1024 },
      ];
      let run;
      try {
        run = await post({
          requestId: 'case-' + c.id,
          cmd: [{
            args, copyIn, files,
            copyOutCached: outputs, copyOutMax: 32 * 1024 * 1024,
            env: RUN_ENV,
            cpuLimit: Math.ceil(timeMs * lang.timeRate) * 1000000, realCpuLimit: Math.ceil(timeMs * lang.timeRate) * 1000000,
            clockLimit: (Math.ceil(timeMs * lang.timeRate) + 2000) * 1000000,
            memoryLimit: memoryMB * 1024 * 1024, stackLimit: 256 * 1024 * 1024, procLimit: 64,
          }],
          pipeMapping: [],
        });
      } catch (e) {
        run = { status: 'InternalError', error: e.message, time: 0, memory: 0, exitStatus: 1, fileIds: {} };
      }
      let status = mapStatus(run.status);
      const time = run.time || 0;
      const memory = run.memory || 0;
      if (status === 'accepted' && run.exitStatus !== 0) status = 'runtime_error';
      if (status === 'accepted' && time > timeMs * 1000000) status = 'time_limit_exceeded';
      // go-judge reports memory in bytes; our API exposes KiB.
      if (status === 'accepted' && memory > memoryMB * 1024 * 1024) status = 'memory_limit_exceeded';
      if (status === 'accepted') {
        const expected = fs.readFileSync(path.join(testDir, c.output));
        const actualId = run.fileIds?.[fileIo ? fileIo + '.out' : 'stdout'];
        let actual = Buffer.alloc(0);
        if (actualId) { try { actual = await fetchFile(actualId); } catch { actual = Buffer.alloc(0); } }
        if (!actualId) {
          const captured = run.files?.stdout || run.files?.[fileIo ? fileIo + '.out' : 'stdout'] || '';
          actual = Buffer.from(captured, 'utf8');
        }
        const norm = (b) => b.toString('utf8').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/\n+$/, '');
        if ((!actualId && actual.length === 0) || norm(actual) !== norm(expected)) status = 'wrong_answer';
      }
      await dropFiles(Object.values(run.fileIds || {}));
      if (status !== 'accepted') allOk = false;
      caseResults.push({ id: c.id, status, score: status === 'accepted' ? 100 : 0, time_ms: Math.round(time / 1000000), memory_kb: Math.round(memory / 1024) });
    }

    // 3) score aggregate: look at subtasks if present, else per-case.
    let score = 0, passedCases = 0;
    for (const r of caseResults) if (r.status === 'accepted') passedCases++;
    score = caseResults.length ? Math.round((passedCases / caseResults.length) * 10000) / 100 : 0;
    let verdict;
    if (allOk) verdict = 'accepted';
    else if (passedCases > 0) verdict = 'partial';
    else {
      const firstBad = caseResults.find((r) => r.status !== 'accepted');
      verdict = firstBad?.status || 'wrong_answer';
    }
    return { verdict, score, cases: caseResults, subtasks: [], message: '' };
  } finally {
    await dropFiles(idsToDrop);
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }
}

function mapStatus(status) {
  switch (status) {
    case 'Accepted': return 'accepted';
    case 'WrongAnswer': return 'wrong_answer';
    case 'TimeLimitExceeded': return 'time_limit_exceeded';
    case 'MemoryLimitExceeded': return 'memory_limit_exceeded';
    case 'NonzeroExitStatus': case 'Signalled': case 'FileError': case 'OutputLimitExceeded': return 'runtime_error';
    default: return 'system_error';
  }
}

// ---- HTTP ----------------------------------------------------------------
function readJson(req, limit = 96 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let total = 0;
    req.on('data', (c) => { total += c.length; if (total > limit) { reject(new Error('请求体过大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(total ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('JSON 格式错误')); } });
    req.on('error', reject);
  });
}
function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
export function createJudgeServer(options = {}) {
  const token = options.token ?? SERVICE_TOKEN;
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') {
        let sandboxOk = false, sandboxError = '', sandboxVersion = '';
        try {
          const h = await fetch(SANDBOX + '/version', { signal: AbortSignal.timeout(3000) });
          sandboxOk = h.ok;
          if (!h.ok) sandboxError = 'HTTP ' + h.status;
          else { try { sandboxVersion = (await h.json()).buildVersion || ''; } catch {} }
        } catch (e) { sandboxError = String(e?.message || e); }
        return send(res, 200, { ok: true, sandbox: sandboxOk, sandboxVersion, sandboxError, languages: ['c++17', 'c++14', 'python3'] });
      }
      if (req.method !== 'POST' || url.pathname !== '/evaluate') return send(res, 404, { error: 'not found' });
      if (token && (req.headers.authorization || '') !== 'Bearer ' + token) return send(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      const result = await grade(body || {});
      send(res, 200, result);
    } catch (e) {
      send(res, 500, { verdict: 'system_error', score: 0, cases: [], subtasks: [], message: String(e?.message || e) });
    }
  });
}

const startedByPm2 = process.env.pm_id !== undefined || process.env.PM2_JSON_PROCESSING === 'true';
if (startedByPm2 || (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  fs.mkdirSync(WORK_ROOT, { recursive: true });
  const server = createJudgeServer();
  server.listen(PORT, HOST, () => console.log(`Yoho judge service listening on http://${HOST}:${PORT} -> sandbox ${SANDBOX}`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
