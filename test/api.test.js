import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { zipEntries } from '../src/csp.js';
import { collectFiles, runCollector } from '../src/collector.js';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}
function close(server) { return new Promise((resolve) => server.close(() => resolve())); }

function makeZip() {
  const enc = (s) => Buffer.from(s, 'utf8');
  return zipEntries([
    ['AB001/problem.yaml', enc('title: A+B 练习\npid: AB001\ntag:\n  - io\n')],
    ['AB001/problem_zh.md', enc('# A+B 练习\n\n输入两个整数 a,b（0..1000），输出它们的和。使用文件输入输出：add.in / add.out。\n')],
    ['AB001/testdata/config.yaml', enc('type: default\nfilename: add\ntime: 1s\nmemory: 64m\n')],
    ['AB001/testdata/1.in', enc('1 2\n')], ['AB001/testdata/1.out', enc('3\n')],
    ['AB001/testdata/2.in', enc('5 6\n')], ['AB001/testdata/2.out', enc('11\n')],
  ]);
}

test('端到端：导入、发布、目标排赛、CSP 收卷、评测、图谱与 AI 任务', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-test-'));
  const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
  const app = createApp({ dir: path.join(root, 'data'), env: {}, now: () => clock.now });
  const server = http.createServer(app.handle);
  const base = await listen(server);

  const mockJudge = http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ verdict: 'accepted', score: 100, cases: [{ id: 1, status: 'accepted' }], message: 'ok' }));
  });
  const judgeUrl = await listen(mockJudge);

  const mockAI = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const sys = body.messages?.[0]?.content || '';
    let content;
    if (sys.includes('创作一道原创题')) {
      content = JSON.stringify({
        title: 'AI 原创整数和草稿', difficulty: '入门', tags: ['io'],
        statement: '输入两个整数 a,b（0≤a,b≤1000），输出 a+b。这是用于验证 AI 草稿流程的题面，必须补充输入输出格式、数据范围和样例。',
        samples: [{ input: '1 2', output: '3' }], solution: '直接输出 a+b。', generatorNotes: '需要补充随机数据与边界数据。',
      });
    } else if (sys.includes('数据生成助手')) {
      content = JSON.stringify({
        cases: [{ input: '1 2', output: '3' }, { input: '0 0', output: '0' }],
        notes: '覆盖样例与零值，仍需参考程序复核。',
      });
    } else if (sys.includes('题库分类助手')) {
      content = JSON.stringify({ difficulty: '普及-', concepts: ['io'], reason: '基础输入输出题' });
    } else if (sys.includes('算法学习助教')) {
      content = JSON.stringify({ hint: '先检查输入输出格式。', counterexample: '试试 0 0。', question: '你的加法是否在 long long 范围内？' });
    } else {
      content = JSON.stringify({ title: '模型建议的今日计划', items: [{ concept: 'io', task: '完成 A+B 并手算 3 个边界样例。', minutes: 25 }] });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  const aiUrl = await listen(mockAI);

  const jar = { cookie: '', csrf: '' };
  async function call(pathname, { method = 'GET', body, token, noSession = false } = {}) {
    const headers = {};
    if (!noSession && jar.cookie) headers.Cookie = jar.cookie;
    if (jar.csrf && method !== 'GET' && !noSession) headers['X-CSRF-Token'] = jar.csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(base + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = /yoho_sid=([^;]*)/.exec(set);
      if (m) jar.cookie = m[1] ? 'yoho_sid=' + m[1] : '';
    }
    let data = null;
    try { data = await res.json(); } catch {}
    return { status: res.status, data };
  }
  try {
    // static + setup
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Yoho OJ/);
    let r = await call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'correct-horse-battery' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.user.role, 'admin');
    jar.csrf = r.data.csrf;
    r = await call('/api/overview');
    assert.equal(r.status, 200);
    assert.equal(r.data.graph.nodes.length, 14);

    // goal triggers auto simulation drafts
    r = await call('/api/goals', { method: 'POST', body: { exam: 'csp', level: 'J', date: '2026-12-31' } });
    assert.equal(r.status, 200);
    r = await call('/api/contests');
    assert.equal(r.status, 200);
    const autos = r.data.filter((c) => c.auto);
    assert.equal(autos.length, 2);
    assert.deepEqual(autos.map((c) => c.date).sort(), ['2026-12-28', '2026-12-30']);
    const todayContest = autos.find((c) => c.date === '2026-12-28');

    // Hydro ZIP import
    r = await call('/api/problems/import', { method: 'POST', body: { archiveBase64: makeZip().toString('base64'), source: 'unit test', license: 'test-only' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const problem = r.data;
    assert.equal(problem.pid, 'AB001');
    assert.equal(problem.fileIo, 'add');
    assert.equal(problem.status, 'draft');
    assert.equal(problem.casesCount, 2);
    assert.equal(problem.concepts[0].id, 'io');
    r = await call(`/api/problems/${problem.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200);

    // configure auto draft CSP contest with file-IO problem
    r = await call(`/api/contests/${todayContest.id}/configure`, { method: 'POST', body: { problems: [{ id: problem.id, points: 100 }], publish: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const collectorToken = r.data.collectorToken;
    assert.match(collectorToken, /^[0-9a-f]{48}$/);
    r = await call('/api/contests/' + todayContest.id);
    assert.equal(r.data.published, true);
    assert.equal(r.data.problems.length, 1);
    assert.equal(r.data.problems[0].ord, 0);

    // online submission into CSP collection contest is rejected
    r = await call(`/api/contests/${todayContest.id}/submit`, { method: 'POST', body: { problemId: problem.id, language: 'c++17', code: 'int main(){}' } });
    assert.equal(r.status, 422);

    // prepare exam folder + client scan
    const examRoot = path.join(root, 'exam');
    fs.mkdirSync(path.join(examRoot, 'SELF', 'add'), { recursive: true });
    fs.writeFileSync(path.join(examRoot, 'SELF', 'add', 'add.cpp'), 'int main(){return 0;}\n');
    const plan = {
      policy: { extensions: ['cpp', 'cc', 'c'], maxSize: 1024 * 1024 },
      entries: [{ examNo: 'SELF' }], tasks: [{ pid: 'AB001', slug: 'add' }],
    };
    const local = await collectFiles(examRoot, plan);
    assert.equal(local.files.length, 1);
    assert.equal(local.files[0].sha256.length, 64);
    r = await call(`/api/collector/contests/${todayContest.id}/batches`, { method: 'POST', token: collectorToken, noSession: true, body: { files: local.files } });
    assert.equal(r.status, 425);
    r = await call('/api/collector/current', { token: 'bad-token', noSession: true });
    assert.equal(r.status, 401);

    // after server-confirmed end, collector scans and uploads; re-run deduplicates
    clock.now = Date.parse('2026-12-28T12:31:00+08:00');
    r = await call(`/api/collector/contests/${todayContest.id}/clock`, { token: collectorToken, noSession: true });
    assert.ok(r.data.now >= r.data.end);
    const stateDir = path.join(root, 'collector-state');
    const uploaded = await runCollector({ server: base, token: collectorToken, root: examRoot, fetchImpl: fetch, stateDir, pollMs: 10, log: () => {} });
    assert.equal(uploaded.uploaded, 1);
    assert.equal(uploaded.accepted, 1);
    const again = await runCollector({ server: base, token: collectorToken, root: examRoot, fetchImpl: fetch, stateDir, pollMs: 10, log: () => {} });
    assert.equal(again.accepted, 0);
    r = await call('/api/collector/contests/' + todayContest.id + '/batches', { method: 'POST', token: collectorToken, noSession: true, body: { files: [{ ...local.files[0], sha256: '0'.repeat(64) }] } });
    assert.equal(r.status, 200);
    assert.equal(r.data.errors.length, 1);

    // configure judge + judge
    r = await call('/api/admin/judge', { method: 'POST', body: { url: judgeUrl, token: 'judge-token' } });
    assert.equal(r.status, 200);
    r = await call(`/api/contests/${todayContest.id}/judge`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('/api/contests/' + todayContest.id);
    assert.equal(r.data.submissions.length, 1);
    assert.equal(r.data.submissions[0].status, 'done');
    assert.equal(r.data.submissions[0].verdict, 'accepted');
    assert.equal(r.data.board[0].score, 100);
    r = await call('/api/graph');
    const ioNode = r.data.nodes.find((n) => n.id === 'io');
    assert.equal(ioNode.mastery.total, 1);
    assert.equal(ioNode.mastery.success, 1);

    // AI configuration, plan, explain, problem job
    r = await call('/api/admin/ai', { method: 'POST', body: { endpoint: aiUrl + '/v1', model: 'mock-model', apiKey: 's3cret' } });
    assert.equal(r.status, 200);
    r = await call('/api/plans/generate', { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.origin, 'ai');
    assert.equal(r.data.items[0].concept, 'io');
    r = await call('/api/ai/explain', { method: 'POST', body: { problemId: problem.id, code: 'int main(){}', question: '怎么读入？' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.hint, '先检查输入输出格式。');
    r = await call('/api/admin/jobs', { method: 'POST', body: { kind: 'problem' } });
    assert.equal(r.status, 200);
    const jobId = r.data.id;
    r = await call(`/api/admin/jobs/${jobId}/decision`, { method: 'POST', body: { approve: true } });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'done', JSON.stringify(r.data));
    assert.ok(r.data.result.problemId);
    assert.equal(r.data.result.casesCount, 2);
    assert.equal(r.data.result.difficulty, '普及-');
    r = await call('/api/problems/' + r.data.result.problemId);
    assert.equal(r.data.status, 'draft');
    assert.equal(r.data.needsJudge, false);
    assert.equal(r.data.aiTests, true);
    assert.equal(r.data.difficulty, '普及-');
    assert.ok(r.data.concepts.some((c) => c.id === 'io'));
    r = await call(`/api/problems/${r.data.id}/publish`, { method: 'POST', body: {} });
    assert.equal(r.status, 200);

    // admin API is protected
    r = await call('/api/admin/users', { method: 'POST', body: { name: 'student', password: 'student-password-1', role: 'user' } });
    assert.equal(r.status, 200);
    const adminJar = { ...jar };
    jar.cookie = ''; jar.csrf = '';
    r = await call('/api/login', { method: 'POST', body: { name: 'student', password: 'student-password-1' } });
    assert.equal(r.status, 200);
    jar.csrf = r.data.csrf;
    r = await call('/api/admin');
    assert.equal(r.status, 403);
    r = await call('/api/contests/' + autos.find((c) => c.date === '2026-12-30').id);
    assert.equal(r.status, 404);
    jar.cookie = adminJar.cookie; jar.csrf = adminJar.csrf;
  } finally {
    await close(server); await close(mockJudge); await close(mockAI);
    app.db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
