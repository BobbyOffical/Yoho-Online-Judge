// 通过 SSH 隧道或本地 URL 访问远程 judge-service，进行 C++ 真实判题的端到端测试。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { fileURLToPath } from 'node:url';
import { zipEntries } from '../src/csp.js';
import { runCollector } from '../src/collector.js';

const JUDGE_URL = process.env.YOHO_JUDGE_URL || 'http://127.0.0.1:15151/evaluate';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yoho-e2e-'));
const clock = { now: Date.parse('2026-12-28T10:00:00+08:00') };
const app = createApp({ dir: path.join(tmp, 'data'), env: { YOHO_JUDGE_URL: JUDGE_URL }, now: () => clock.now });
const server = http.createServer(app.handle);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
let cookie = '', csrf = '';
async function call(p, { method = 'GET', body, token, noSession } = {}) {
  const headers = {};
  if (!noSession && cookie) headers.Cookie = cookie;
  if (!noSession && csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = `yoho_sid=${/yoho_sid=([^;]*)/.exec(sc)[1]}`;
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
const enc = (s) => Buffer.from(s, 'utf8');
const zip = () => zipEntries([
  ['A100/problem.yaml', enc('title: A+B 与 A-B（真沙箱测试）\npid: A100\ntag:\n  - io\n')],
  ['A100/problem_zh.md', enc('# A+B 与 A-B\n\n输入一行两个整数 a b，分别输出一行 a+b 与一行 a-b。必须使用文件输入输出：读取 `sum.in`，写入 `sum.out`；|a|,|b| <= 10^6。\n')],
  ['A100/testdata/config.yaml', enc('type: default\nfilename: sum\ntime: 1s\nmemory: 128m\n')],
  ['A100/testdata/1.in', enc('2 3\n')], ['A100/testdata/1.out', enc('5\n-1\n')],
  ['A100/testdata/2.in', enc('-5 5\n')], ['A100/testdata/2.out', enc('0\n-10\n')],
]);
const codeAC = '#include <bits/stdc++.h>\nusing namespace std;\nint main(){freopen("sum.in","r",stdin);freopen("sum.out","w",stdout);long long a,b;cin>>a>>b;cout<<a+b<<"\\n"<<a-b<<"\\n";return 0;}\n';
const codeWA = '#include <bits/stdc++.h>\nusing namespace std;\nint main(){freopen("sum.in","r",stdin);freopen("sum.out","w",stdout);long long a,b;cin>>a>>b;cout<<a+b<<"\\n"<<"0\\n";return 0;}\n';
let pass = 0, total = 0;
function must(cond, message) { if (!cond) throw new Error(message); }
async function check(name, fn) { total++; try { const d = await fn(); pass++; console.log('PASS', name, JSON.stringify(d)); } catch (e) { console.log('FAIL', name, e.message); } }
async function judgeAndRead(contestId, code) {
  const j = await call(`/api/contests/${contestId}/judge`, { method: 'POST', body: {} });
  must(j.status === 200, `judge endpoint HTTP ${j.status}`);
  const d = await call('/api/contests/' + contestId);
  must(d.status === 200, `contest HTTP ${d.status}`);
  const sub = d.data.submissions.find((s) => s.code === code);
  must(sub, 'submission missing');
  must(sub.status === 'done', `status ${sub.status} message ${sub.message}`);
  return { sub, detail: d.data };
}

let r = await call('/api/setup', { method: 'POST', body: { name: 'admin', password: 'e2e-password-123' } });
if (r.status !== 200) throw new Error('setup failed ' + JSON.stringify(r.data));
csrf = r.data.csrf;
r = await call('/api/problems/import', { method: 'POST', body: { archiveBase64: zip().toString('base64'), source: 'e2e', license: 'test' } });
if (r.status !== 200) throw new Error('import failed ' + JSON.stringify(r.data));
const problem = r.data;
await check('Hydro ZIP parsed', async () => { must(problem.pid === 'A100' && problem.fileIo === 'sum' && problem.casesCount === 2, JSON.stringify(problem)); return { pid: problem.pid, fileIo: problem.fileIo, cases: problem.casesCount }; });
r = await call(`/api/problems/${problem.id}/publish`, { method: 'POST', body: {} });
await check('publish problem', async () => { must(r.status === 200 && r.data.status === 'published', r.status + ' ' + JSON.stringify(r.data)); return { status: r.data.status }; });
r = await call('/api/admin/judge', { method: 'POST', body: { url: JUDGE_URL, token: '' } });
await check('configure judge', async () => { must(r.status === 200, r.status + ' ' + JSON.stringify(r.data)); return { ok: true }; });
r = await call('/api/contests', { method: 'POST', body: { title: 'E2E CSP', format: 'csp', start: Date.now() - 60000, end: Date.now() + 90000, publish: true, problems: [{ id: problem.id, points: 100 }], examNo: 'SELF' } });
if (r.status !== 200) throw new Error('contest create failed ' + JSON.stringify(r.data));
const contest = r.data;
must(contest.collectorToken, 'collector token missing');
await check('CSP contest created', async () => ({ id: contest.id }));
r = await call(`/api/contests/${contest.id}/configure`, { method: 'POST', body: { end: Date.now() + 3000, publish: true } });
await check('shorten end', async () => { must(r.status === 200 && r.data.published === true, r.status + ' ' + JSON.stringify(r.data)); return { end: r.data.end }; });
const examRoot = path.join(tmp, 'exam');
fs.mkdirSync(path.join(examRoot, 'SELF', 'sum'), { recursive: true });
fs.writeFileSync(path.join(examRoot, 'SELF', 'sum', 'sum.cpp'), codeAC);
clock.now = Date.now() + 20000;
const upload = await runCollector({ server: base, token: contest.collectorToken, root: examRoot, fetchImpl: fetch, stateDir: path.join(tmp, 'collector'), pollMs: 50, log: () => {}, timeoutMs: 20000 });
await check('CSP collector upload', async () => { must(upload.uploaded === 1 && upload.accepted === 1, JSON.stringify(upload)); return { uploaded: upload.uploaded }; });
await check('C++ AC verdict and score', async () => { const { sub } = await judgeAndRead(contest.id, codeAC); must(sub.verdict === 'accepted' && sub.score === 100, JSON.stringify({ verdict: sub.verdict, score: sub.score, cases: sub.cases, msg: sub.message })); return { verdict: sub.verdict, score: sub.score, cases: sub.cases }; });
const examRoot2 = path.join(tmp, 'exam2');
fs.mkdirSync(path.join(examRoot2, 'SELF', 'sum'), { recursive: true });
fs.writeFileSync(path.join(examRoot2, 'SELF', 'sum', 'sum.cpp'), codeWA);
await runCollector({ server: base, token: contest.collectorToken, root: examRoot2, fetchImpl: fetch, stateDir: path.join(tmp, 'collector2'), pollMs: 50, log: () => {}, timeoutMs: 20000 });
await check('C++ WA verdict', async () => { const { sub } = await judgeAndRead(contest.id, codeWA); must(sub.verdict === 'wrong_answer' && sub.score === 0, JSON.stringify({ verdict: sub.verdict, score: sub.score, cases: sub.cases })); return { verdict: sub.verdict, score: sub.score, cases: sub.cases }; });
await new Promise((res) => server.close(res));
app.db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`E2E ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
