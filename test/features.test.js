import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { zipEntries } from '../src/csp.js';
import { renderMarkdown } from '../web/markdown.js';
import { expandLuoguUids } from '../src/luogu.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}
function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}
const enc = (s) => Buffer.from(s, 'utf8');

function remoteBundle() {
  return zipEntries([
    ['1/', Buffer.alloc(0)],
    ['1/problem.yaml', enc('pid: REM1\ntitle: 远程 A+B\ntag:\n  - io\n')],
    ['1/problem_zh.md', enc('## 描述\n\n读取 a,b，输出 a+b。\n')],
    ['1/testdata/config.yaml', enc('type: remote_judge\nsubType: ybtbas\ntarget: ybtbas/P1\ntime: 1s\nmemory: 64MB\n')],
    ['2/', Buffer.alloc(0)],
    ['2/problem.yaml', enc('title: "带\\_转义标题"\npid: REM2\n')],
    ['2/problem_zh.md', enc('## 描述\n\n第二道远程题。\n')],
    ['2/testdata/config.yaml', enc('type: remote_judge\nsubType: ybtbas\ntarget: ybtbas/P2\ntime: 1000ms\nmemory: 32MB\n')],
  ]);
}

function makeClient(base) {
  let cookie = '';
  let csrf = '';
  async function call(pathname, { method = 'GET', body, token, noSession = false } = {}) {
    const headers = {};
    if (!noSession && cookie) headers.Cookie = cookie;
    if (csrf && method !== 'GET' && !noSession) headers['X-CSRF-Token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(base + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /yoho_sid=([^;]*)/.exec(set);
      if (m) cookie = m[1] ? 'yoho_sid=' + m[1] : '';
    }
    let data = null;
    try { data = await res.json(); } catch {}
    return { status: res.status, data, headers: res.headers };
  }
  async function raw(pathname) {
    return fetch(base + pathname, { headers: cookie ? { Cookie: cookie } : {} });
  }
  return {
    call, raw, getCookie: () => cookie,
    setSession: (data) => { csrf = data.csrf; },
  };
}

async function mockHydro() {
  const token = 'mock-token';
  const state = { submits: 0, polls: 0, lang: null, code: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://localhost');
    const hasCookie = (req.headers.cookie || '').includes('sid=s1');
    const html = (body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<html><head><meta name="csrf-token" content="${token}"></head><body>${body}</body></html>`); };
    if (u.pathname === '/login' && req.method === 'GET') return html('<form method="post"><input name="uname"><input name="password"></form>');
    if (u.pathname === '/login' && req.method === 'POST') {
      const form = new URLSearchParams(raw);
      if (form.get('uname') === 'bot' && form.get('password') === 'secret') {
        res.writeHead(302, { 'Set-Cookie': 'sid=s1; Path=/; HttpOnly', Location: '/' }); res.end();
      } else { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end('{"error":"bad login"}'); }
      return;
    }
    if (!hasCookie) { res.writeHead(401); res.end('login required'); return; }
    if (u.pathname === '/d/ybtbas/p/P1' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pdoc: { config: { langs: ['cc.cc17o2', 'py.py3'] } } }));
      return;
    }
    if (u.pathname === '/d/ybtbas/p/P1/submit' && req.method === 'GET') return html('<select name="lang"><option value="cc.cc17o2">C++17</option></select>');
    if (u.pathname === '/d/ybtbas/p/P1/submit' && req.method === 'POST') {
      if (req.headers['x-csrf-token'] !== token) { res.writeHead(403); res.end('{"error":"csrf"}'); return; }
      const form = new URLSearchParams(raw);
      if (!form.get('code') || !form.get('lang')) { res.writeHead(400); res.end('{"error":"missing"}'); return; }
      state.submits += 1; state.lang = form.get('lang'); state.code = form.get('code');
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ rid: '42' }));
      return;
    }
    if (u.pathname === '/d/ybtbas/record/42' && req.method === 'GET') {
      state.polls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (state.polls < 3) res.end(JSON.stringify({ rdoc: { status: 20, score: 0 } }));
      else res.end(JSON.stringify({ rdoc: { status: 1, score: 100, compilerTexts: [] } }));
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  const base = await listen(server);
  return { server, base, state };
}

test('Hydro 题包合集、UID 组题、远程提交轮询与结束后统一评测', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-feature-'));
  const hydro = await mockHydro();
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  const app = createApp({
    dir: path.join(root, 'data'), env: {}, now: () => clock.now,
    hydroPollMs: 5, hydroPollTimeoutMs: 2000, fetchImpl: (url, opts) => fetch(url, opts),
  });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base);
  try {
    const katexModule = await fetch(base + '/vendor/katex/katex.min.mjs');
    assert.equal(katexModule.status, 200);
    assert.match(katexModule.headers.get('content-type') || '', /^text\/javascript/);
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    assert.equal(r.status, 200); admin.setSession(r.data);

    // 多题合集 + 远程题 + 目录条目 + YAML 转义标题
    r = await admin.call('/api/problems/import', { method: 'POST', body: { archiveBase64: remoteBundle().toString('base64'), source: 'unit-test', license: 'test-only' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.imported, 2);
    assert.equal(r.data.skipped, 0);
    assert.equal(r.data.problems.length, 2);
    const remote = r.data.problems.find((p) => p.pid === 'REM1');
    assert.ok(remote);
    assert.equal(remote.type, 'remote_judge');
    assert.deepEqual(remote.remote, { subType: 'ybtbas', target: 'ybtbas/P1' });
    assert.equal(remote.needsJudge, false);
    assert.equal(remote.casesCount, 0);
    assert.equal(remote.memoryMb, 64);
    assert.equal(remote.timeMs, 1000);
    const escaped = r.data.problems.find((p) => p.pid === 'REM2');
    assert.equal(escaped.title, '带_转义标题');
    assert.equal(escaped.memoryMb, 32);

    // 未配置 Hydro 时不能发布远程题
    r = await admin.call(`/api/problems/${remote.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 409);

    // 配置 Hydro（密码不回显）
    r = await admin.call('/api/admin/hydro', { method: 'POST', body: { url: hydro.base, domain: 'ybtbas', username: 'bot', password: 'secret' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await admin.call('/api/admin');
    assert.equal(r.data.settings.hydro.hasPassword, true);
    assert.equal(JSON.stringify(r.data).includes('secret'), false);

    r = await admin.call(`/api/problems/${remote.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // 创建比赛必须输入题目 UID
    r = await admin.call('/api/contests', { method: 'POST', body: { title: '缺 UID', format: 'icpc', start: clock.now + 1000, end: clock.now + 3600000, publish: true } });
    assert.equal(r.status, 422);
    r = await admin.call('/api/contests', { method: 'POST', body: { title: '坏 UID', format: 'icpc', start: clock.now + 1000, end: clock.now + 3600000, publish: true, problemUids: ['NOPE'] } });
    assert.equal(r.status, 422);

    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: '远程赛', format: 'icpc', start: clock.now - 60000, end: clock.now + 3600000,
      publish: true, problemUids: ['REM1'], problemVisibility: 'contestants',
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const contest = r.data;
    assert.equal(contest.problemVisibility, 'contestants');
    r = await admin.call('/api/contests/' + contest.id);
    assert.equal(r.data.problems.length, 1);
    assert.equal(r.data.problems[0].pid, 'REM1');

    r = await admin.call(`/api/contests/${contest.id}/submit`, { method: 'POST', body: { problemId: remote.id, language: 'c++17', code: 'int main(){return 0;}' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    clock.now = contest.end + 1000;
    r = await admin.call(`/api/contests/${contest.id}/judge`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(hydro.state.submits, 1);
    assert.equal(hydro.state.lang, 'cc.cc17o2');
    assert.equal(hydro.state.code, 'int main(){return 0;}');
    r = await admin.call('/api/contests/' + contest.id);
    const sub = r.data.submissions[0];
    assert.equal(sub.status, 'done', JSON.stringify(sub));
    assert.equal(sub.verdict, 'accepted');
    assert.equal(sub.score, 100);
    assert.match(sub.message, /^$/);
  } finally {
    await close(server); await close(hydro.server); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('用户自建题目、附件下载、UID 组题与赛前/赛后可见性', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-visibility-'));
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  const app = createApp({ dir: path.join(root, 'data'), env: {}, now: () => clock.now });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base), student = makeClient(base), other = makeClient(base);
  try {
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    for (const name of ['student', 'other']) {
      r = await admin.call('/api/admin/users', { method: 'POST', body: { name, password: name + '-password-1', role: 'user' } });
      assert.equal(r.status, 200);
    }
    r = await student.call('/api/login', { method: 'POST', body: { name: 'student', password: 'student-password-1' } });
    assert.equal(r.status, 200); student.setSession(r.data);
    const studentId = r.data.user.id;
    r = await other.call('/api/login', { method: 'POST', body: { name: 'other', password: 'other-password-1' } });
    assert.equal(r.status, 200); other.setSession(r.data);

    // 普通用户自建带测试点的题目
    r = await student.call('/api/problems', { method: 'POST', body: {
      title: '学生自建 A+B', statement: '输入两个整数，输出它们的和。',
      timeMs: 1000, memoryMb: 128, cases: [{ input: '1 2\n', output: '3\n' }, { input: '5 6\n', output: '11\n' }],
      filename: 'sum',
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const problem = r.data;
    assert.equal(problem.status, 'draft');
    assert.equal(problem.owner, studentId);
    assert.equal(problem.casesCount, 2);
    assert.equal(problem.fileIo, 'sum');
    assert.match(problem.pid, /^U/);
    r = await other.call('/api/problems/' + problem.id);
    assert.equal(r.status, 404);
    r = await other.call('/api/problems');
    assert.equal(r.data.some((p) => p.id === problem.id), false);
    r = await student.call('/api/problems');
    assert.equal(r.data.some((p) => p.id === problem.id), true);

    // 管理员发布
    r = await admin.call(`/api/problems/${problem.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // 题目创建者上传附件，其他已登录用户下载
    const attachmentName = '说明 文件.txt';
    r = await student.call(`/api/problems/${problem.id}/attachments`, { method: 'POST', body: { name: attachmentName, contentBase64: Buffer.from('hello attachment').toString('base64') } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const attachment = r.data.attachment;
    assert.equal(attachment.name, attachmentName);
    r = await other.call(`/api/problems/${problem.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.attachments[0].id, attachment.id);
    const download = await other.raw(attachment.download);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), 'hello attachment');
    r = await other.call(`/api/problems/${problem.id}/testdata`, { method: 'POST', body: { cases: [{ input: '1 1\n', output: '2\n' }] } });
    assert.equal(r.status, 403);
    r = await student.call(`/api/problems/${problem.id}/testdata`, { method: 'POST', body: { cases: [{ input: '2 3\n', output: '5\n' }] } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.casesCount, 1);
    assert.equal(r.data.fileIo, 'sum');

    // 比赛结束前题目完全不可见（after_end）
    clock.now = Date.parse('2026-12-28T10:10:00+08:00');
    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: '赛后公开赛', format: 'icpc', start: clock.now + 60000, end: clock.now + 3600000,
      publish: true, problemUids: [problem.pid], problemVisibility: 'after_end',
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const hiddenContest = r.data;
    for (const client of [student, other]) {
      r = await client.call('/api/problems/' + problem.id);
      assert.equal(r.status, 404);
      r = await client.call('/api/problems');
      assert.equal(r.data.some((p) => p.id === problem.id), false);
      r = await client.call('/api/contests/' + hiddenContest.id);
      assert.equal(r.status, 200);
      assert.equal(r.data.problems.length, 0);
      assert.equal(r.data.problemsHidden, true);
    }
    r = await admin.call('/api/contests/' + hiddenContest.id);
    assert.equal(r.data.problems.length, 1);
    assert.equal(r.data.problemsHidden, false);
    const publicList = await (await fetch(base + '/api/public/problems')).json();
    assert.equal(publicList.some((p) => p.id === problem.id), false);
    const hiddenDownload = await other.raw(attachment.download);
    assert.equal(hiddenDownload.status, 404);

    // 比赛结束后重新可见，可下载附件
    clock.now = hiddenContest.end + 1000;
    r = await student.call('/api/problems/' + problem.id);
    assert.equal(r.status, 200);
    r = await student.call('/api/contests/' + hiddenContest.id);
    assert.equal(r.data.problems.length, 1);
    assert.equal((await other.raw(attachment.download)).status, 200);

    // contestants 策略：非参赛者不可见，加入参赛名单后可见
    clock.now = Date.parse('2026-12-28T12:00:00+08:00');
    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: '仅参赛者可见赛', format: 'icpc', start: clock.now - 60000, end: clock.now + 3600000,
      publish: true, problemUids: [problem.id], problemVisibility: 'contestants',
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const participantContest = r.data;
    for (const client of [student, other]) {
      r = await client.call('/api/problems/' + problem.id);
      assert.equal(r.status, 404);
      r = await client.call('/api/contests/' + participantContest.id);
      assert.equal(r.data.problems.length, 0);
    }
    r = await admin.call(`/api/contests/${participantContest.id}/entries`, { method: 'POST', body: { uid: studentId, examNo: 'S001' } });
    assert.equal(r.status, 200);
    r = await student.call('/api/problems/' + problem.id);
    assert.equal(r.status, 200);
    r = await student.call('/api/contests/' + participantContest.id);
    assert.equal(r.data.problems.length, 1);
    r = await other.call('/api/contests/' + participantContest.id);
    assert.equal(r.data.problems.length, 0);

    // 其他用户不能上传/删除附件
    r = await other.call(`/api/problems/${problem.id}/attachments`, { method: 'POST', body: { name: 'x.txt', contentBase64: 'eA==' } });
    assert.equal(r.status, 404); // 对被隐藏的比赛题先隐藏，未泄露上传权限
  } finally {
    await close(server); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('洛谷题支持题号范围批量导入、AI 本地生成测试数据，且普通用户可导入', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-luogu-'));
  const aiServer = http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      cases: [{ input: '1 2\n', output: '3\n' }, { input: '5 6\n', output: '11\n' }],
      notes: 'mock AI',
    }) } }] }));
  });
  const aiBase = await listen(aiServer);
  const app = createApp({
    dir: path.join(root, 'data'), env: {}, now: () => Date.parse('2026-12-28T10:00:00+08:00'),
    luoguDelayMs: 0,
    fetchImpl: async (url, opts) => {
      if (String(url).startsWith('https://www.luogu.com.cn/')) {
        const uid = decodeURIComponent(new URL(String(url)).pathname.split('/').pop());
        return new Response(JSON.stringify({ status: 200, data: { problem: {
          pid: uid, name: `题目 ${uid}`,
          contenu: {
            background: '这是一道入门题。', description: '输入两个整数 a,b，输出 a+b。',
            formatI: '一行两个整数。', formatO: '一个整数。', hint: '注意负数。',
          },
          samples: [['1 2', '3']], limits: { time: 1000, memory: 128 },
          tags: [1], difficulty: 1,
        } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(url, opts);
    },
  });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base), student = makeClient(base);
  try {
    assert.deepEqual(expandLuoguUids('1001-1003'), ['P1001', 'P1002', 'P1003']);
    assert.deepEqual(expandLuoguUids('P1-P2,P4'), ['P1', 'P2', 'P4']);
    assert.equal(expandLuoguUids('P1-P99').length, 99);
    assert.throws(() => expandLuoguUids('P1-P100'), /最多导入 99/);
    assert.throws(() => expandLuoguUids('P20-P10'), /范围无效/);
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    r = await admin.call('/api/admin/users', { method: 'POST', body: { name: 'student', password: 'student-password-1', role: 'user' } });
    assert.equal(r.status, 200);
    r = await student.call('/api/login', { method: 'POST', body: { name: 'student', password: 'student-password-1' } });
    student.setSession(r.data);
    const studentId = r.data.user.id;
    r = await admin.call('/api/admin/ai', { method: 'POST', body: { endpoint: aiBase + '/v1', model: 'mock-model', apiKey: 'test-key' } });
    assert.equal(r.status, 200);
    r = await student.call('/api/admin/luogu/import', { method: 'POST', body: { uids: 'P1001', authorized: true, license: 'test' } });
    assert.equal(r.status, 403);
    r = await admin.call('/api/admin/luogu/import', { method: 'POST', body: { uids: 'P1001', authorized: false, license: 'test' } });
    assert.equal(r.status, 422);
    r = await admin.call('/api/admin/luogu/import', { method: 'POST', body: { uids: 'P1001-P1002', authorized: true, license: '仅个人学习引用' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.imported, 2);
    assert.equal(r.data.aiConfigured, true);
    assert.equal(r.data.aiErrors.length, 0);
    const p = r.data.problems[0];
    assert.equal(p.pid, 'P1001');
    assert.equal(p.type, 'default');
    assert.equal(p.status, 'draft');
    assert.equal(p.remote, null);
    assert.equal(p.casesCount, 2);
    assert.equal(p.aiTests, true);
    assert.equal(p.filename, undefined);
    assert.match(p.source, /www\.luogu\.com\.cn\/problem\/P1001/);
    assert.match(p.license, /个人学习/);
    r = await admin.call('/api/problems/' + p.id);
    assert.match(r.data.statement, /## 题目描述/);
    assert.match(r.data.statement, /## 输入格式/);
    assert.match(r.data.statement, /样例/);
    assert.equal(r.data.timeMs, 1000);
    assert.equal(r.data.memoryMb, 128);
    assert.equal(r.data.fileIo, null);
    // 普通用户也可以导入范围，归属自己；一次最多 99 道。
    r = await student.call('/api/luogu/import', { method: 'POST', body: { uids: '1003-1004', authorized: true, license: '个人学习引用' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.imported, 2);
    assert.ok(r.data.problems.every((x) => x.owner === studentId && x.type === 'default' && x.aiTests === true));
    r = await student.call('/api/luogu/import', { method: 'POST', body: { uids: '1005-1104', authorized: true, license: '个人学习引用' } });
    assert.equal(r.status, 422);
  } finally {
    await close(server); await close(aiServer); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('题库标准 IO 做题、CSP 仍要求文件 IO、AI 生成测试数据与 Markdown 渲染', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-practice-'));
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  let lastJudgeBody = null;
  const judgeServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    lastJudgeBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ verdict: 'accepted', score: 100, cases: [{ id: 1, status: 'accepted', score: 100, time_ms: 1, memory_kb: 1024 }], message: 'ok' }));
  });
  const judgeBase = await listen(judgeServer);
  const aiServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      cases: [{ input: '100 231\n', output: '331\n' }, { input: '0 0\n', output: '0\n' }],
      notes: '覆盖零与较大输入，仍需参考程序确认。',
    }) } }] }));
  });
  const aiBase = await listen(aiServer);
  const app = createApp({ dir: path.join(root, 'data'), env: {}, now: () => clock.now });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base);
  try {
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    r = await admin.call('/api/problems', { method: 'POST', body: {
      title: '标准 IO 加法', statement: '# 加法\n\n输入两个整数 a、b，输出 **a+b**。',
      timeMs: 1000, memoryMb: 128, cases: [{ input: '1 2\n', output: '3\n' }],
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const standard = r.data;
    assert.equal(standard.fileIo, null);
    assert.equal(standard.casesCount, 1);
    r = await admin.call(`/api/problems/${standard.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await admin.call('/api/admin/judge', { method: 'POST', body: { url: judgeBase } });
    assert.equal(r.status, 200);

    // 题库标准 IO 题可直接做题，不需要进入 CSP 收卷或文件 IO。
    r = await admin.call(`/api/problems/${standard.id}/submit`, { method: 'POST', body: { language: 'c++17', code: '#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b;}' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'done');
    assert.equal(r.data.verdict, 'accepted');
    assert.equal(r.data.score, 100);
    assert.equal(lastJudgeBody.ioMode, 'stdio');
    r = await admin.call(`/api/problems/${standard.id}/submissions`);
    assert.equal(r.status, 200);
    assert.equal(r.data.length, 1);
    assert.equal(r.data[0].verdict, 'accepted');

    // CSP 赛制必须使用文件 IO，即使关闭本地收卷也一样。
    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: 'CSP 文件 IO 校验', format: 'csp', start: clock.now + 1000, end: clock.now + 3600000,
      publish: false, collector: false, problemUids: [standard.pid],
    } });
    assert.equal(r.status, 422);
    assert.match(r.data.error, /文件 IO/);
    r = await admin.call('/api/problems', { method: 'POST', body: {
      title: '文件 IO 加法', statement: '读入 sum.in，输出 sum.out。', filename: 'sum',
      timeMs: 1000, memoryMb: 128, cases: [{ input: '2 3\n', output: '5\n' }],
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const fileProblem = r.data;
    r = await admin.call(`/api/problems/${fileProblem.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: 'CSP 文件 IO 比赛', format: 'csp', start: clock.now - 60000, end: clock.now + 3600000,
      publish: true, collector: false, problemUids: [fileProblem.pid],
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const cspContest = r.data;
    r = await admin.call(`/api/contests/${cspContest.id}/submit`, { method: 'POST', body: { problemId: fileProblem.id, language: 'c++17', code: 'int main(){}' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    clock.now = cspContest.end + 1000;
    r = await admin.call(`/api/contests/${cspContest.id}/judge`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(lastJudgeBody.ioMode, 'default');

    // AI 生成测试数据（要求显式确认，生成后标记未独立验题）。
    r = await admin.call('/api/admin/ai', { method: 'POST', body: { endpoint: aiBase + '/v1', model: 'mock-model', apiKey: 'test-key' } });
    assert.equal(r.status, 200);
    r = await admin.call(`/api/problems/${standard.id}/generate-tests`, { method: 'POST', body: { confirm: false } });
    assert.equal(r.status, 422);
    r = await admin.call(`/api/problems/${standard.id}/generate-tests`, { method: 'POST', body: { confirm: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.casesCount, 2);
    assert.equal(r.data.aiTests, true);
    r = await admin.call('/api/ai/explain', { method: 'POST', body: { problemId: standard.id, code: 'int main(){}', question: '怎么读入？' } });
    assert.equal(r.status, 200);

    const rendered = renderMarkdown('# 标题\n\n输入 **a+b**，输出 `sum`。\n\n```cpp\nint main() { return 0; }\n```\n\n<script>alert(1)</script>');
    assert.match(rendered, /<h2>标题<\/h2>/);
    assert.match(rendered, /<strong>a\+b<\/strong>/);
    assert.match(rendered, /<code>sum<\/code>/);
    assert.match(rendered, /<pre><code>int main\(\) \{ return 0; \}<\/code><\/pre>/);
    assert.equal(rendered.includes('<script>'), false);
    assert.match(rendered, /&lt;script&gt;/);
    const hydroHtml = renderMarkdown('<h2>说明</h2><pre><code class="language-input1">无</code></pre><pre><code class="language-output1">a=22\nb=20</code></pre><script>alert(1)</script>');
    assert.match(hydroHtml, /<h2>说明<\/h2>/);
    assert.match(hydroHtml, /<pre><code class="language-input1">无<\/code><\/pre>/);
    assert.match(hydroHtml, /a=22\nb=20/);
    assert.equal(hydroHtml.includes('<script'), false);
    const evilHtml = renderMarkdown('<p onclick="x()">ok</p><img src="javascript:alert(1)"><a href="javascript:alert(2)">x</a>');
    assert.equal(evilHtml.includes('onclick'), false);
    assert.equal(evilHtml.includes('javascript:'), false);
  } finally {
    await close(server); await close(judgeServer); await close(aiServer); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('GESP 客观题：创建、发布、练习判分与比赛作答', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-objective-'));
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  const app = createApp({ dir: path.join(root, 'data'), env: {}, now: () => clock.now });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base), student = makeClient(base);
  try {
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    r = await admin.call('/api/admin/users', { method: 'POST', body: { name: 'student', password: 'student-password-1', role: 'user' } });
    assert.equal(r.status, 200);
    r = await student.call('/api/login', { method: 'POST', body: { name: 'student', password: 'student-password-1' } });
    assert.equal(r.status, 200); student.setSession(r.data);
    r = await admin.call('/api/problems', { method: 'POST', body: {
      type: 'objective', title: 'GESP 二级 运算符优先级',
      statement: '表达式 2 + 3 * 4 的值是多少？',
      options: [{ key: 'A', text: '14' }, { key: 'B', text: '20' }, { key: 'C', text: '24' }, { key: 'D', text: '9' }],
      answer: 'A', explanation: '先乘除后加减，3 * 4 = 12。',
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const p = r.data;
    assert.equal(p.type, 'objective');
    assert.equal(p.needsJudge, false);
    assert.equal(p.options.length, 4);
    assert.match(p.pid, /^O/);
    r = await admin.call(`/api/problems/${p.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await student.call('/api/problems/' + p.id);
    assert.equal(r.status, 200);
    assert.equal(JSON.stringify(r.data).includes('"answer"'), false);
    const pub = await fetch(base + '/api/public/problems/' + p.id).then((x) => x.json());
    assert.equal(JSON.stringify(pub).includes('"answer"'), false);
    r = await student.call(`/api/problems/${p.id}/submit`, { method: 'POST', body: { answer: 'B' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.verdict, 'wrong_answer');
    assert.equal(r.data.score, 0);
    r = await student.call(`/api/problems/${p.id}/submit`, { method: 'POST', body: { answer: 'A' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.verdict, 'accepted');
    assert.equal(r.data.score, 100);
    assert.match(r.data.message, /先乘除后加减/);
    r = await student.call(`/api/problems/${p.id}/submissions`);
    assert.equal(r.data.length, 2);
    r = await admin.call('/api/contests', { method: 'POST', body: {
      title: 'GESP 客观题模拟', format: 'gesp', start: clock.now - 60000, end: clock.now + 3600000,
      publish: true, problemUids: [p.pid], maxAttempts: 1,
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const contest = r.data;
    assert.equal(contest.maxAttempts, 1);
    r = await student.call(`/api/contests/${contest.id}/submit`, { method: 'POST', body: { problemId: p.id, answer: 'A' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const objectiveSubmissionId = r.data.id;
    assert.equal(r.data.status, 'done');
    assert.equal(r.data.verdict, 'accepted');
    assert.equal(r.data.score, 100);
    r = await student.call(`/api/contests/${contest.id}/submit`, { method: 'POST', body: { problemId: p.id, answer: 'A' } });
    assert.equal(r.status, 429);
    assert.match(r.data.error, /最多提交 1 次/);
    clock.now = contest.end + 1000;
    r = await student.call(`/api/contests/${contest.id}/submissions/${objectiveSubmissionId}/appeal`, { method: 'POST', body: { reason: '请求复核这道客观题的答案。' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const appealId = r.data.id;
    r = await student.call(`/api/contests/${contest.id}/submissions/${objectiveSubmissionId}/appeal`, { method: 'POST', body: { reason: '重复申诉' } });
    assert.equal(r.status, 409);
    r = await admin.call('/api/contests/' + contest.id);
    assert.equal(r.data.appeals.length, 1);
    assert.equal(r.data.appeals[0].status, 'open');
    r = await admin.call(`/api/contests/${contest.id}/appeals/${appealId}/resolve`, { method: 'POST', body: { decision: 'accepted', response: '已复核。' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'accepted');
    r = await student.call('/api/contests/' + contest.id);
    assert.equal(r.data.appeals[0].status, 'accepted');
    r = await student.call('/api/contests/' + contest.id);
    assert.equal(r.data.submissions[0].status, 'done');
    assert.equal(r.data.submissions[0].verdict, 'accepted');
  } finally {
    await close(server); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('LaTeX 公式离线渲染与 AI 批量打标签/难度', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-classify-'));
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  const aiServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ difficulty: '提高+/省选-', concepts: ['dp', 'array'], reason: '需要动态规划' }) } }] }));
  });
  const aiBase = await listen(aiServer);
  const app = createApp({ dir: path.join(root, 'data'), env: {}, now: () => clock.now });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base);
  try {
    const formula = renderMarkdown('已知 $a+b=10$，求 $$a\\times b$$ 的最大值。');
    assert.match(formula, /class="katex"/);
    assert.equal(formula.includes('$a+b=10$'), false);
    const htmlFormula = renderMarkdown('<p>设 $n$ 为正整数，输出 $n \\bmod 2$。</p>');
    assert.match(htmlFormula, /class="katex"/);
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    r = await admin.call('/api/admin/ai', { method: 'POST', body: { endpoint: aiBase + '/v1', model: 'mock-classify', apiKey: 'test-key' } });
    assert.equal(r.status, 200);
    r = await admin.call('/api/problems', { method: 'POST', body: {
      title: '带公式的测试题', statement: '给定 $n$，求 $n^2$。',
      timeMs: 1000, memoryMb: 128, cases: [{ input: '2\n', output: '4\n' }],
    } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const problemId = r.data.id;
    assert.equal(r.data.difficulty, null);
    r = await admin.call('/api/admin/classify-problems', { method: 'POST', body: { onlyMissing: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.classified >= 1);
    r = await admin.call('/api/problems/' + problemId);
    assert.equal(r.data.difficulty, '提高+/省选-');
    assert.deepEqual(r.data.concepts.map((c) => c.id).sort(), ['array', 'dp']);
    r = await admin.call('/api/problems/' + problemId);
    assert.equal(r.data.difficulty, '提高+/省选-');
  } finally {
    await close(server); await close(aiServer); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Cloudflare Tunnel 配置与启停接口', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-cf-'));
  const fakeJs = path.join(root, 'fake-cloudflared.mjs');
  fs.writeFileSync(fakeJs, 'console.log("cloudflared fake running"); setInterval(() => {}, 1000);\n');
  const fake = process.execPath;
  const app = createApp({
    dir: path.join(root, 'data'), env: {}, cloudflaredBin: fake, cloudflaredArgs: [fakeJs], cloudflareAutoStart: true,
    now: () => Date.parse('2026-12-28T10:00:00+08:00'),
  });
  const server = http.createServer(app.handle);
  const base = await listen(server);
  const admin = makeClient(base);
  try {
    let r = await admin.call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    admin.setSession(r.data);
    r = await admin.call('/api/admin/cloudflare', { method: 'POST', body: { hostname: 'https://oj.example.com/path', token: 'cf-secret-token' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.cloudflare.hostname, 'oj.example.com');
    assert.equal(JSON.stringify(r.data).includes('cf-secret-token'), false);
    r = await admin.call('/api/admin/cloudflare', { method: 'POST', body: { hostname: 'bad domain' } });
    assert.equal(r.status, 422);
    r = await admin.call('/api/admin/cloudflare/start', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.cloudflare.running, true);
    assert.ok(r.data.cloudflare.pid > 0);
    r = await admin.call('/api/admin');
    assert.equal(r.data.settings.cloudflare.hostname, 'oj.example.com');
    assert.equal(r.data.settings.cloudflare.hasToken, true);
    assert.equal(JSON.stringify(r.data).includes('cf-secret-token'), false);
    assert.equal(r.data.settings.cloudflare.running, true);
    r = await admin.call('/api/admin/cloudflare/stop', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.cloudflare.running, false);
    r = await admin.call('/api/admin/cloudflare', { method: 'POST', body: { clearToken: true } });
    assert.equal(r.data.cloudflare.hasToken, false);
  } finally {
    app.stopCloudflareTunnel();
    await close(server); app.db.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});
