#!/usr/bin/env node
// Yoho OJ alpha server. Built on Node.js 22 built-ins (node:sqlite).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  sqlite, seed, uid, now as nowMs, sha, json, setting, setSetting, tx,
  audit, dateAt, decodeJson, fail,
} from './core.js';
import { unpack, archiveLimits } from './archive.js';
import { readPackage, findPackageRoots } from './package.js';
import { buildGraph, weakConcepts, diagnosis } from './knowledge.js';
import { FORMATS, validateFormat, scoreContest, simulationDates } from './scoring.js';
import { aiConfigured, callModel, planMessages, explainMessages, problemMessages, testdataMessages, classifyProblemMessages, DIFFICULTY_LEVELS } from './ai.js';
import { judgeConfigured, requestJudge, VERDICTS } from './judge.js';
import { exampleFor, checkers } from './examples.js';
import { hydroConfigured, requestHydroJudge } from './hydro.js';
import { validLuoguUid, expandLuoguUids, fetchLuoguProblem, luoguDraftProblem } from './luogu.js';
import { zipEntries } from './csp.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return [salt, hash];
}

function verifyPassword(password, salt, expected) {
  const actual = crypto.scryptSync(String(password), salt, 32);
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function shanghaiDay(timestamp = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(timestamp));
}

function shanghaiDateTime(timestamp) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(timestamp)).replace('T', ' ');
}

async function readJson(req, limit = 96 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, '请求体过大');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '请求体必须是 JSON 对象');
    return value;
  } catch (e) {
    if (String(e.message).startsWith('400:')) throw e;
    fail(400, 'JSON 格式错误');
  }
}

function validDate(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return false;
  const t = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function base64DecodeStrict(text, maxBytes) {
  if (typeof text !== 'string') fail(422, '缺少 base64 内容');
  const cleaned = text.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) fail(422, 'base64 格式无效');
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length > maxBytes) fail(413, '解码后文件过大');
  return buf;
}

export function createApp(options = {}) {
  const dataDir = path.resolve(options.dir || options.dataDir || process.env.YOHO_DATA || path.join(ROOT, 'data'));
  const staticDir = path.resolve(options.staticDir || path.join(ROOT, 'web'));
  const env = options.env || process.env;
  fs.mkdirSync(path.join(dataDir, 'drafts'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'packages'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'csp'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'attachments'), { recursive: true, mode: 0o700 });
  const db = sqlite(path.join(dataDir, 'yoho.sqlite'));
  seed(db);
  // Earlier parser versions accidentally multiplied m/MB limits by 1024.
  // Repair those stored specs once on startup; new packages use the fixed parser.
  for (const row of db.prepare('SELECT id,spec FROM problems').all()) {
    const spec = decodeJson(row.spec);
    let changed = false;
    const fix = (obj) => {
      if (obj && Number(obj.memoryMb) > 1024) {
        obj.memoryMb = Math.max(1, Math.round(Number(obj.memoryMb) / 1024));
        changed = true;
      }
    };
    fix(spec);
    for (const c of spec.cases || []) fix(c);
    for (const s of spec.subtasks || []) {
      fix(s);
      for (const c of s.cases || []) fix(c);
    }
    if (changed) db.prepare('UPDATE problems SET spec=? WHERE id=?').run(json(spec), row.id);
  }
  const nowFn = () => (options.now ? options.now() : nowMs());
  // Cloudflare Tunnel supervisor: spawns `cloudflared tunnel run` with the stored
  // token and hostname when configured. Secrets stay in SQLite and are never echoed.
  let cloudflaredChild = null;
  let cloudflaredLog = '';
  let cloudflaredError = '';
  const cloudflaredBin = options.cloudflaredBin || process.env.YOHO_CLOUDFLARED_BIN || '/usr/local/bin/cloudflared';
  // cloudflared expects run options after the `run` subcommand: `tunnel --no-autoupdate run --token=...`.
  const cloudflaredArgs = options.cloudflaredArgs || (process.platform === 'win32' ? [] : ['tunnel', '--no-autoupdate', 'run', '--token=' + getSettings().cloudflare.token]);
  function cloudflaredStatus() {
    let hostname = '', hasToken = false;
    try { hostname = setting(db, 'cloudflare.hostname', '') || ''; hasToken = !!setting(db, 'cloudflare.token', ''); } catch {}
    return {
      hostname, hasToken, running: !!cloudflaredChild && cloudflaredChild.exitCode === null,
      pid: cloudflaredChild && cloudflaredChild.exitCode === null ? cloudflaredChild.pid : null,
      log: cloudflaredLog.slice(-2000), error: cloudflaredError.slice(-1000),
    };
  }
  function stopCloudflareTunnel() {
    if (cloudflaredChild && cloudflaredChild.exitCode === null) {
      try { cloudflaredChild.kill('SIGTERM'); } catch {}
      const child = cloudflaredChild;
      setTimeout(() => { try { if (child.exitCode === null) child.kill('SIGKILL'); } catch {} }, 3000).unref?.();
    }
    cloudflaredChild = null;
  }
  function startCloudflareTunnel() {
    const cfg = getSettings().cloudflare;
    if (!cfg.hostname || !cfg.token) fail(409, '请先填写 Cloudflare 域名和 Tunnel Token');
    stopCloudflareTunnel();
    cloudflaredLog = ''; cloudflaredError = '';
    try {
      const spawnOptions = { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TUNNEL_TOKEN: cfg.token } };
      if (options.cloudflaredArgs) {
        cloudflaredChild = spawn(cloudflaredBin, options.cloudflaredArgs, spawnOptions);
      } else if (process.platform === 'win32') {
        cloudflaredChild = spawn(cloudflaredBin, [], spawnOptions);
      } else {
        spawnOptions.detached = true;
        cloudflaredChild = spawn(cloudflaredBin, [
          'tunnel', '--no-autoupdate', 'run', '--token=' + cfg.token,
        ], spawnOptions);
      }
      cloudflaredChild.stdout.on('data', (chunk) => { cloudflaredLog = (cloudflaredLog + chunk.toString()).slice(-6000); });
      cloudflaredChild.stderr.on('data', (chunk) => { cloudflaredLog = (cloudflaredLog + chunk.toString()).slice(-6000); });
      cloudflaredChild.on('error', (error) => { cloudflaredError = String(error?.message || error); });
      cloudflaredChild.on('exit', (code) => { if (code !== 0) cloudflaredError = 'cloudflared 已退出（code ' + code + '）'; });
    } catch (error) {
      cloudflaredError = String(error?.message || error);
      fail(500, '无法启动 cloudflared：' + cloudflaredError);
    }
    return cloudflaredStatus();
  }
  if (options.cloudflareAutoStart !== false) {
    const cf = getSettings().cloudflare;
    if (cf.hostname && cf.token && fs.existsSync(cloudflaredBin)) {
      try { startCloudflareTunnel(); } catch (error) { cloudflaredError = String(error?.message || error); }
    }
  }

  function getSettings() {
    const raw = setting(db, 'agent', {}) || {};
    return {
      ai: {
        endpoint: env.YOHO_MODEL_ENDPOINT || setting(db, 'ai.endpoint', ''),
        model: env.YOHO_MODEL_NAME || setting(db, 'ai.model', ''),
        apiKey: env.YOHO_MODEL_KEY || setting(db, 'ai.apiKey', ''),
      },
      judge: {
        url: env.YOHO_JUDGE_URL || setting(db, 'judge.url', ''),
        token: env.YOHO_JUDGE_TOKEN || setting(db, 'judge.token', ''),
      },
      hydro: {
        url: env.YOHO_HYDRO_URL || setting(db, 'hydro.url', ''),
        domain: env.YOHO_HYDRO_DOMAIN || setting(db, 'hydro.domain', 'system'),
        username: env.YOHO_HYDRO_USERNAME || setting(db, 'hydro.username', ''),
        password: env.YOHO_HYDRO_PASSWORD || setting(db, 'hydro.password', ''),
        cookie: env.YOHO_HYDRO_COOKIE || setting(db, 'hydro.cookie', ''),
      },
      cloudflare: {
        hostname: env.YOHO_CF_HOSTNAME || setting(db, 'cloudflare.hostname', ''),
        token: env.YOHO_CF_TUNNEL_TOKEN || setting(db, 'cloudflare.token', ''),
      },
      agent: {
        enabled: env.YOHO_AGENT_ENABLED === '1' || raw.enabled === true,
        autoApprove: env.YOHO_AGENT_AUTO_APPROVE === '1' || raw.autoApprove === true,
        dailyPlan: raw.dailyPlan !== false,
        dailyProblem: raw.dailyProblem === true,
        dailyImport: raw.dailyImport === true,
        feedUrl: raw.feedUrl || '',
        feedLicense: raw.feedLicense || '',
      },
    };
  }

  function getGraph(uidValue) {
    const concepts = db.prepare('SELECT * FROM concepts ORDER BY level, name').all();
    const edges = db.prepare('SELECT * FROM edges').all();
    const links = db.prepare('SELECT * FROM links').all();
    const attempts = uidValue
      ? db.prepare('SELECT * FROM attempts WHERE uid=? ORDER BY created').all(uidValue)
      : [];
    return { nodes: buildGraph(concepts, edges, links, attempts), edges };
  }

  function problemRow(idOrPid) {
    return db.prepare('SELECT * FROM problems WHERE id=?').get(idOrPid)
      || db.prepare('SELECT * FROM problems WHERE pid=?').get(idOrPid)
      || null;
  }

  function attachmentsFor(problemId) {
    return db.prepare('SELECT id,name,size,sha256,mime,uploader,created FROM problem_attachments WHERE problem=? ORDER BY created, id').all(problemId)
      .map((a) => ({ ...a, download: `/api/problems/${encodeURIComponent(problemId)}/attachments/${encodeURIComponent(a.id)}` }));
  }

  function safeAttachmentName(value) {
    const name = String(value ?? '').normalize('NFC').trim();
    if (!name || name.length > 100 || /[\\/\0\r\n]/.test(name) || name === '.' || name === '..') {
      fail(422, '附件名无效（1–100 个字符，不能包含路径分隔符或换行）');
    }
    return name;
  }

  function attachmentMime(name) {
    const ext = path.extname(name).toLowerCase();
    return ({
      '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
      '.zip': 'application/zip', '.in': 'application/octet-stream', '.out': 'application/octet-stream',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
      '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    })[ext] || 'application/octet-stream';
  }

  function canManageProblem(row, user) {
    return !!user && (user.role === 'admin' || row.owner === user.id);
  }

  // A published problem can be hidden from the public library while it belongs to
  // an active contest whose policy is "contestants" or "after_end".
  function problemAccess(row, user) {
    if (user?.role === 'admin') return { visible: true, locked: false };
    if (row.status !== 'published') return { visible: !!(user && row.owner === user.id), locked: false };
    const current = nowFn();
    const contests = db.prepare(`
      SELECT c.* FROM contests c JOIN problemsets ps ON ps.contest=c.id
      WHERE ps.problem=? AND c.published=1 AND c.end>?
    `).all(row.id, current);
    for (const c of contests) {
      const policy = decodeJson(c.config).problemVisibility || 'public';
      if (policy === 'after_end') return { visible: false, locked: true };
      if (policy === 'contestants') {
        if (current < c.start) return { visible: false, locked: true };
        if (!user || !db.prepare('SELECT 1 FROM entries WHERE contest=? AND uid=?').get(c.id, user.id)) {
          return { visible: false, locked: true };
        }
      }
    }
    return { visible: true, locked: false };
  }

  function contestProblemsVisible(c, user) {
    if (user?.role === 'admin') return true;
    const policy = decodeJson(c.config).problemVisibility || 'public';
    const current = nowFn();
    if (policy === 'after_end') return current >= c.end;
    if (policy === 'contestants') {
      if (current < c.start) return false;
      if (current >= c.end) return true;
      return !!(user && db.prepare('SELECT 1 FROM entries WHERE contest=? AND uid=?').get(c.id, user.id));
    }
    return true;
  }

  function problemPublic(row, isAdmin = false, detail = false) {
    const spec = decodeJson(row.spec);
    const concepts = db.prepare(
      'SELECT c.id, c.name FROM concepts c JOIN links l ON l.concept=c.id WHERE l.problem=?',
    ).all(row.id);
    const out = {
      id: row.id,
      pid: row.pid,
      title: row.title,
      status: row.status,
      source: row.source,
      license: row.license,
      owner: row.owner || null,
      created: row.created,
      concepts,
      fileIo: spec.filename || null,
      timeMs: spec.timeMs ?? 1000,
      memoryMb: spec.memoryMb ?? 256,
      checkerType: spec.checkerType || 'default',
      type: spec.type || 'default',
      needsJudge: spec.type === 'remote_judge' ? !spec.remote?.target
        : spec.type === 'objective' ? false : (!spec.cases || spec.cases.length === 0),
      objective: spec.type === 'objective',
      options: spec.type === 'objective' && Array.isArray(spec.options)
        ? spec.options.map((o) => ({ key: o.key, text: o.text })) : [],
      remote: spec.remote || null,
      remoteDomain: spec.remoteDomain || null,
      remotePid: spec.remotePid || null,
      sourceUrl: spec.sourceUrl || null,
      casesCount: Array.isArray(spec.cases) ? spec.cases.length : 0,
      subtasks: (spec.subtasks || []).map((s) => ({
        points: s.points, type: s.type, cases: s.cases.length,
        timeMs: s.timeMs, memoryMb: s.memoryMb,
      })),
      aiDraft: spec.aiDraft === true,
      aiTests: spec.aiGeneratedTests === true,
      difficulty: spec.difficulty || null,
      level: spec.level || null,
      classificationReason: spec.classificationReason || null,
      samples: spec.samples || [],
    };
    if (detail) out.statement = row.statement;
    if (isAdmin) out.spec = spec;
    if (detail) out.attachments = attachmentsFor(row.id);
    return out;
  }

  function contestProblemRows(contestId) {
    return db.prepare(`
      SELECT p.*, ps.points AS contest_points, ps.ord AS contest_ord
      FROM problemsets ps JOIN problems p ON p.id = ps.problem
      WHERE ps.contest=? ORDER BY ps.ord
    `).all(contestId);
  }

  function contestConfig(row) {
    return { ...decodeJson(row.config), collector: decodeJson(row.config).collector === true };
  }

  function contestMeta(row) {
    return decodeJson(row.meta);
  }

  function contestSummary(row) {
    const now = nowFn();
    const meta = contestMeta(row);
    const cfg = decodeJson(row.config);
    const count = db.prepare('SELECT COUNT(*) AS n FROM problemsets WHERE contest=?').get(row.id).n;
    return {
      id: row.id,
      title: row.title,
      format: row.format,
      start: row.start,
      end: row.end,
      freeze: row.freeze,
      published: !!row.published,
      problemCount: count,
      status: now < row.start ? 'planned' : now >= row.end ? 'ended' : 'running',
      auto: meta.auto === true,
      date: meta.date || null,
      collector: cfg.collector === true,
      problemVisibility: cfg.problemVisibility || 'public',
      maxAttempts: cfg.maxAttempts ?? null,
    };
  }

  function contestDetail(row, user) {
    const now = nowFn();
    const isAdmin = user?.role === 'admin';
    const meta = contestMeta(row);
    const cfg = decodeJson(row.config);
    const problemRows = contestProblemRows(row.id);
    const problemMap = new Map(problemRows.map((p) => [p.id, p]));
    const hiddenBeforeStart = !isAdmin && now < row.start;
    const showProblems = contestProblemsVisible(row, user);
    const submissions = db.prepare('SELECT * FROM submissions WHERE contest=? ORDER BY submitted_at, id').all(row.id);
    const scoringContest = {
      format: row.format, start: row.start, end: row.end, freeze: row.freeze,
      problems: problemRows.map((p) => ({ id: p.id, points: Number(p.contest_points ?? 100) })),
    };
    const boardRows = submissions.map((s) => ({
      ...s, problems: undefined, mode: s.mode || 'full',
    }));
    const scored = row.published || isAdmin
      ? scoreContest(scoringContest, boardRows, now)
      : { rows: [], frozen: false };
    const userNames = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const ranked = scored.rows.map((r) => ({
      rank: r.rank,
      uid: r.uid,
      name: userNames.get(r.uid) || '选手',
      score: r.score,
      solved: r.solved,
      penalty: r.penalty,
      last: r.last,
      cells: r.cells,
    }));
    const publicProblems = showProblems ? problemRows.map((p) => {
      const base = problemPublic(p, isAdmin, true);
      if (hiddenBeforeStart) { delete base.statement; base.hidden = true; }
      return { ...base, points: Number(p.contest_points ?? 100), ord: p.contest_ord };
    }) : [];
    const visibleSubs = (isAdmin ? submissions : submissions.filter((s) => s.uid === user?.id))
      .filter((s) => isAdmin || showProblems || publicProblems.some((p) => p.id === s.problem))
      .map((s) => ({
      id: s.id,
      problemId: s.problem,
      uid: s.uid,
      name: userNames.get(s.uid) || '',
      language: s.language,
      source: s.source,
      code: s.code,
      status: s.status,
      verdict: s.verdict,
      score: s.score,
      submittedAt: s.submitted_at,
      cases: decodeJson(s.detailed).cases || [],
      message: decodeJson(s.detailed).message || '',
    }));
    const out = {
      ...contestSummary(row),
      problems: publicProblems,
      problemsHidden: !showProblems,
      board: showProblems ? ranked : [],
      frozen: showProblems ? scored.frozen : false,
      submissions: visibleSubs,
      rules: row.format === 'icpc'
        ? 'ICPC：按通过题数排名，同题数按罚时（每题首次 AC 时间 + 每次错误罚 20 分钟）。封榜期间不显示新结果。'
        : row.format === 'ioi'
          ? 'IOI：按测试点分数累加；普通模式只看测试点，full 模式按整题是否 AC。'
          : `${row.format.toUpperCase()}：按题面约定和测试点给分，同一题取最高分。`,
    };
    if (isAdmin) {
      out.collectorToken = cfg.collector ? cfg.collectorToken || null : null;
      out.meta = meta;
      out.config = cfg;
      out.entries = db.prepare('SELECT e.*, u.name FROM entries e JOIN users u ON u.id=e.uid WHERE e.contest=?').all(row.id);
      out.appeals = db.prepare('SELECT a.*, u.name FROM appeals a JOIN users u ON u.id=a.uid WHERE a.contest=? ORDER BY a.created DESC').all(row.id);
    } else if (user) {
      out.appeals = db.prepare('SELECT id,submission,status,reason,response,created,resolved FROM appeals WHERE contest=? AND uid=? ORDER BY created DESC').all(row.id, user.id);
    }
    return out;
  }

  function planToJson(row) {
    if (!row) return null;
    return { ...row, items: decodeJson(row.items) };
  }

  function getTodayPlan(uidValue, day = shanghaiDay(nowFn())) {
    return planToJson(db.prepare('SELECT * FROM plans WHERE uid=? AND date=?').get(uidValue, day));
  }

  function makeRulePlan(uidValue) {
    const graph = getGraph(uidValue);
    const weak = weakConcepts(graph.nodes, 4);
    const items = weak.slice(0, 3).map((n) => {
      const ex = exampleFor(n.checker);
      const untested = n.mastery.total === 0;
      return {
        concept: n.id,
        minutes: 30,
        task: untested
          ? `${n.name}：${ex ? ex.description : n.summary} 先写最小正确程序，再写 3 个边界样例。`
          : `${n.name}：回看最近一次错误，写出最小反例，再独立重做一道同类题。`,
        done: false,
      };
    });
    return { title: '从证据出发的今日训练', origin: 'rule', items };
  }

  function savePlan(uidValue, day, plan, { replaceDraft = true } = {}) {
    const existing = db.prepare('SELECT * FROM plans WHERE uid=? AND date=?').get(uidValue, day);
    if (existing) {
      if (existing.status === 'active' || !replaceDraft) return planToJson(existing);
      db.prepare('UPDATE plans SET title=?, items=?, origin=?, created=? WHERE id=?')
        .run(plan.title, json(plan.items), plan.origin, nowFn(), existing.id);
      return planToJson(db.prepare('SELECT * FROM plans WHERE id=?').get(existing.id));
    }
    const id = uid('plan');
    db.prepare('INSERT INTO plans (id, uid, date, title, items, origin, status, created) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, uidValue, day, plan.title, json(plan.items), plan.origin, 'draft', nowFn());
    return planToJson(db.prepare('SELECT * FROM plans WHERE id=?').get(id));
  }

  async function generatePlan(uidValue, day = shanghaiDay(nowFn()), { preferAI = true } = {}) {
    const existing = db.prepare('SELECT * FROM plans WHERE uid=? AND date=?').get(uidValue, day);
    if (existing) return planToJson(existing);
    const graph = getGraph(uidValue);
    const weak = weakConcepts(graph.nodes, 6);
    let plan = makeRulePlan(uidValue);
    const cfg = getSettings();
    if (preferAI && aiConfigured(cfg) && weak.length > 0) {
      try {
        const data = await callModel(cfg, planMessages({
          date: day,
          candidates: weak.map((n) => ({
            id: n.id, name: n.name, summary: n.summary,
            evidence: n.mastery, example: exampleFor(n.checker),
          })),
          constraints: '只能使用候选 id；2-4 个任务；总时长不超过 180 分钟；这是自用训练，不是官方考试。',
        }));
        const allowed = new Map(weak.map((n) => [n.id, n]));
        if (typeof data.title === 'string' && Array.isArray(data.items)) {
          const items = [];
          let totalMinutes = 0;
          for (const item of data.items.slice(0, 5)) {
            if (!allowed.has(item?.concept) || typeof item.task !== 'string' || !item.task.trim()) continue;
            const minutes = Math.round(Number(item.minutes));
            if (!Number.isFinite(minutes) || minutes < 10 || minutes > 120) continue;
            if (totalMinutes + minutes > 240) continue;
            totalMinutes += minutes;
            items.push({ concept: item.concept, task: item.task.slice(0, 300), minutes, done: false });
          }
          if (items.length) plan = { title: data.title.slice(0, 80) || '今日训练', origin: 'ai', items };
        }
      } catch { /* fall back to the rule plan when the model is unavailable */ }
    }
    return savePlan(uidValue, day, plan);
  }

  function publicProblem(row, isAdmin) {
    return problemPublic(row, isAdmin, false);
  }

  function createImportId() {
    return uid('p');
  }

  function packageDirectoryEntries(root) {
    const entries = [];
    const walk = (dir, prefix = '') => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (item.isSymbolicLink()) fail(422, '题包内不允许链接');
        const name = prefix ? `${prefix}/${item.name}` : item.name;
        const full = path.join(dir, item.name);
        if (item.isDirectory()) walk(full, name);
        else if (item.isFile()) entries.push([name, fs.readFileSync(full)]);
        else fail(422, '题包包含特殊文件');
      }
    };
    walk(root);
    return entries;
  }

  function insertParsedProblem(pkg, { id, pid, packagePath, source, license, ownerId }) {
    const inserted = tx(db, () => {
      db.prepare(`
        INSERT INTO problems (id,pid,title,statement,spec,package_path,source,license,status,created,owner)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
      `).run(id, pid, pkg.title, pkg.statement, json(pkg.spec), packagePath, source, license, 'draft', nowFn(), ownerId || null);
      return db.prepare('SELECT * FROM problems WHERE id=?').get(id);
    });
    // Map common Chinese/Hydro tag names to knowledge-graph concepts, best effort.
    const tagList = Array.isArray(pkg.tags) ? pkg.tags : [];
    const concepts = db.prepare('SELECT id, name FROM concepts').all();
    for (const tag of tagList) {
      const t = String(tag).toLowerCase().replace(/\s+/g, '');
      if (!t) continue;
      const match = concepts.find((c) =>
        c.id.toLowerCase() === t || c.name.toLowerCase().replace(/\s+/g, '').includes(t) || t.includes(c.id.toLowerCase()));
      if (match) db.prepare('INSERT OR IGNORE INTO links (problem, concept) VALUES (?,?)').run(id, match.id);
    }
    return problemPublic(inserted, true);
  }

  /**
   * Import one or many Hydro problems from a ZIP. Hydro bundles such as ybtbas.zip
   * contain one top-level directory per problem and are imported as a batch.
   */
  function importFromZipBuffer(buffer, { source = '手动导入', license = '未注明', adminId = null, ownerId = null } = {}) {
    if (buffer.length > archiveLimits.packed) fail(413, '题包超过 64 MiB');
    const batchId = uid('p');
    const zipPath = path.join(dataDir, 'packages', batchId + '.zip');
    const unpackDir = path.join(dataDir, 'packages', batchId);
    const createdFiles = [];
    let keepOriginalZip = false;
    fs.mkdirSync(unpackDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(zipPath, buffer, { mode: 0o600 });
    try {
      unpack(zipPath, unpackDir);
      const roots = findPackageRoots(unpackDir);
      if (!roots.length) fail(422, '题包中找不到 problem.yaml');
      const multi = roots.length > 1;
      const prepared = [];
      const errors = [];
      for (const root of roots) {
        try {
          const pkg = readPackage(root);
          if (!pkg.supported) fail(422, '暂不支持该 Hydro 题型（当前支持普通程序题与 remote_judge）');
          prepared.push({ root, pkg });
        } catch (e) {
          if (!multi) throw e;
          errors.push({ dir: path.relative(unpackDir, root) || '.', error: e.message });
        }
      }
      const imported = [];
      const seen = new Set();
      for (const { root, pkg } of prepared) {
        let pid = pkg.pid && /^[A-Za-z0-9_-]{2,20}$/.test(pkg.pid) ? pkg.pid : null;
        if (pid && (seen.has(pid) || db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid))) {
          if (!multi) fail(409, `题号 ${pid} 已存在，请修改题包中的 pid 后再导入`);
          errors.push({ dir: path.relative(unpackDir, root) || '.', pid, error: `题号 ${pid} 已存在` });
          continue;
        }
        if (!pid) {
          do { pid = 'P' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
          while (seen.has(pid) || db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid));
        }
        seen.add(pid);
        const id = createImportId();
        const remote = pkg.spec.type === 'remote_judge';
        let packagePath = null;
        if (!remote) {
          if (!multi) {
            packagePath = zipPath;
            keepOriginalZip = true;
          } else {
            packagePath = path.join(dataDir, 'packages', id + '.zip');
            fs.writeFileSync(packagePath, zipEntries(packageDirectoryEntries(root)), { mode: 0o600 });
            createdFiles.push(packagePath);
          }
        }
        imported.push(insertParsedProblem(pkg, {
          id, pid, packagePath, source, license, ownerId: ownerId || adminId || null,
        }));
      }
      if (!imported.length) fail(422, '题包没有可导入的题目' + (errors.length ? '：' + errors.slice(0, 3).map((e) => e.error).join('；') : ''));
      fs.rmSync(unpackDir, { recursive: true, force: true });
      if (!keepOriginalZip) fs.rmSync(zipPath, { force: true });
      if (roots.length === 1 && imported.length === 1) return { ...imported[0], imported: 1, skipped: 0, errors };
      return { imported: imported.length, skipped: errors.length, errors, problems: imported };
    } catch (e) {
      fs.rmSync(unpackDir, { recursive: true, force: true });
      if (!keepOriginalZip) fs.rmSync(zipPath, { force: true });
      for (const file of createdFiles) fs.rmSync(file, { force: true });
      if (/^\d{3}:/.test(e.message)) throw e;
      fail(422, '题包解析失败：' + e.message);
    }
  }

  function resolveProblemSelections(input) {
    let refs;
    if (typeof input === 'string') refs = input.split(/[\s,，;；]+/).filter(Boolean).map((uid) => ({ uid }));
    else if (Array.isArray(input)) refs = input;
    else fail(422, '请提供题目 UID 列表');
    if (refs.length > 1000) fail(422, '题量过大');
    const missing = [];
    const out = [];
    const seen = new Set();
    for (const item of refs) {
      const ref = typeof item === 'string' ? item : item?.uid ?? item?.pid ?? item?.id ?? item?.problem;
      if (!ref) continue;
      const row = problemRow(String(ref).trim());
      if (!row) { missing.push(String(ref)); continue; }
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({ id: row.id, points: Number(item?.points ?? 100), row });
    }
    if (missing.length) fail(422, '题目 UID 不存在：' + missing.slice(0, 12).join(', ') + (missing.length > 12 ? ' 等' : ''));
    return out;
  }

  function makeManualProblemZip({ pid, title, statement, timeMs, memoryMb, filename, cases }) {
    const enc = (value) => Buffer.from(String(value), 'utf8');
    const config = ['type: default', filename ? `filename: ${filename}` : null,
      `time: ${timeMs}ms`, `memory: ${memoryMb}m`].filter(Boolean).join('\n') + '\n';
    const entries = [
      ['problem.yaml', enc(`title: ${JSON.stringify(title)}\npid: ${JSON.stringify(pid)}\n`)],
      ['problem_zh.md', enc(statement)],
      ['testdata/config.yaml', enc(config)],
    ];
    cases.forEach((c, i) => {
      entries.push([`testdata/${i + 1}.in`, enc(c.input)]);
      entries.push([`testdata/${i + 1}.out`, enc(c.output)]);
    });
    return zipEntries(entries);
  }

  function saveGeneratedTestdata(p, cases, notes = '') {
    const spec = decodeJson(p.spec);
    const tempDir = path.join(dataDir, 'packages', p.id + '-unpack');
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    const zipPath = path.join(dataDir, 'packages', p.id + '.zip');
    try {
      const archive = makeManualProblemZip({
        pid: p.pid, title: p.title, statement: p.statement,
        timeMs: spec.timeMs, memoryMb: spec.memoryMb, filename: spec.filename, cases,
      });
      fs.writeFileSync(zipPath, archive, { mode: 0o600 });
      unpack(zipPath, tempDir);
      const pkg = readPackage(tempDir);
      pkg.spec.samples = spec.samples || [];
      pkg.spec.sourceUrl = spec.sourceUrl || null;
      pkg.spec.aiGeneratedTests = true;
      pkg.spec.aiTestNotes = String(notes || '').slice(0, 2000);
      db.prepare('UPDATE problems SET spec=?, package_path=? WHERE id=?').run(json(pkg.spec), zipPath, p.id);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    return db.prepare('SELECT * FROM problems WHERE id=?').get(p.id);
  }

  function applyProblemClassification(p, data) {
    const spec = decodeJson(p.spec);
    const difficulty = DIFFICULTY_LEVELS.includes(data?.difficulty) ? data.difficulty : null;
    const requested = Array.isArray(data?.concepts) ? data.concepts : [];
    const known = db.prepare('SELECT id FROM concepts').all().map((c) => c.id);
    const chosen = known.filter((id) => requested.includes(id));
    if (difficulty) {
      spec.difficulty = difficulty;
      spec.level = difficulty;
      spec.classificationReason = String(data?.reason || '').slice(0, 500);
      spec.classifiedAt = nowFn();
    }
    if (spec.aiDraft) {
      if (difficulty) spec.aiDifficulty = difficulty;
      if (chosen.length) spec.aiConcepts = chosen;
    }
    if (difficulty || chosen.length) {
      db.prepare('UPDATE problems SET spec=? WHERE id=?').run(json(spec), p.id);
      if (chosen.length) {
        db.prepare('DELETE FROM links WHERE problem=?').run(p.id);
        for (const id of chosen) db.prepare('INSERT OR IGNORE INTO links (problem, concept) VALUES (?,?)').run(p.id, id);
      }
    }
    return { difficulty, concepts: chosen };
  }

  function validateGeneratedCases(raw) {
    if (!Array.isArray(raw) || !raw.length) fail(502, 'AI 没有返回测试点');
    if (raw.length > 30) fail(502, 'AI 返回的测试点过多（最多 30 个）');
    return raw.map((c, index) => {
      if (!c || typeof c.input !== 'string' || typeof c.output !== 'string') fail(502, `AI 第 ${index + 1} 个测试点格式无效`);
      if (Buffer.byteLength(c.input) + Buffer.byteLength(c.output) > 64 * 1024) fail(502, `AI 第 ${index + 1} 个测试点过大`);
      return { input: c.input, output: c.output };
    });
  }

  async function importLuoguBatch(operator, body) {
    const settings = getSettings();
    const uids = expandLuoguUids(body.uids ?? body.uid);
    if (body.authorized !== true) fail(422, '请先确认你已获得题面再使用授权（或仅作个人学习引用）');
    const license = String(body.license || '').trim().slice(0, 160);
    if (!license) fail(422, '请填写授权/许可说明，拒绝将未授权题面作为原创题处理');
    const imported = [];
    const errors = [];
    const aiErrors = [];
    const delayMs = options.luoguDelayMs ?? 600;
    for (let i = 0; i < uids.length; i++) {
      const uidValue = uids[i];
      try {
        if (i > 0 && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        const lp = await fetchLuoguProblem(uidValue, { fetchImpl: options.fetchImpl || fetch });
        if (db.prepare('SELECT 1 FROM problems WHERE pid=?').get(lp.uid)) fail(409, `题目 UID ${lp.uid} 已存在`);
        const id = createImportId();
        const item = insertParsedProblem(luoguDraftProblem(lp, license), {
          id, pid: lp.uid, packagePath: null,
          source: `洛谷题面 ${lp.uid} · ${lp.url}`, license, ownerId: operator.id,
        });
        audit(db, operator.id, 'problem.luogu.import', { problemId: id, uid: lp.uid, source: lp.url, license });
        if (aiConfigured(settings)) {
          try {
            const data = await callModel(settings, testdataMessages({
              statement: lp.statement, solution: '',
              timeMs: lp.timeMs, memoryMb: lp.memoryMb, filename: null,
            }), { timeoutMs: 60000 });
            if (!data || !Array.isArray(data.cases) || !data.cases.length) fail(502, 'AI 没有返回测试点');
            if (data.cases.length > 30) fail(502, 'AI 返回的测试点过多（最多 30 个）');
            const cases = data.cases.map((c, index) => {
              if (!c || typeof c.input !== 'string' || typeof c.output !== 'string') fail(502, `AI 第 ${index + 1} 个测试点格式无效`);
              if (Buffer.byteLength(c.input) + Buffer.byteLength(c.output) > 64 * 1024) fail(502, `AI 第 ${index + 1} 个测试点过大`);
              return { input: c.input, output: c.output };
            });
            const updated = saveGeneratedTestdata(problemRow(id), cases, data.notes);
            audit(db, operator.id, 'problem.testdata.ai_generate', { problemId: id, cases: cases.length, trigger: 'luogu_import' });
            imported.push(problemPublic(updated, true, false));
          } catch (e) {
            aiErrors.push({ uid: lp.uid, error: e.message });
            imported.push(item);
          }
        } else {
          imported.push(item);
        }
      } catch (e) {
        errors.push({ uid: uidValue, error: e.message });
      }
    }
    if (!imported.length && errors.length) throw new Error(errors[0].error);
    return {
      imported: imported.length, problems: imported, skipped: errors.length, errors,
      aiConfigured: aiConfigured(settings), aiErrors,
    };
  }

  function createContest(contest, ownerId) {
    validateFormat(contest.format);
    const problemVisibility = contest.problemVisibility || 'public';
    if (!['public', 'contestants', 'after_end'].includes(problemVisibility)) fail(422, '题目可见性策略无效');
    let maxAttempts = null;
    if (contest.maxAttempts != null && contest.maxAttempts !== '') {
      maxAttempts = Number(contest.maxAttempts);
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000) fail(422, '每题最大提交次数需为 1–1000 的整数');
    }
    const id = uid('contest');
    const cfg = {
      collector: contest.collector === true || (contest.collector !== false && contest.format === 'csp'),
      extensions: ['cpp', 'cc', 'c'],
      maxSize: 1024 * 1024,
      slugs: {},
      problemVisibility,
      maxAttempts,
    };
    if (cfg.collector) cfg.collectorToken = randomToken(24);
    const meta = { auto: contest.auto === true, goalId: contest.goalId || null, date: contest.date || null };
    const entries = contest.entries || [{ examNo: contest.examNo || 'SELF', uid: ownerId }];
    const problems = contest.problems || [];
    for (const p of problems) {
      const row = problemRow(p.id || p.problem);
      if (!row) fail(422, '组卷引用了不存在的题目');
      const isFileIo = !!decodeJson(row.spec).filename;
      const slug = (decodeJson(row.spec).filename || row.pid).toLowerCase().replace(/[^a-z0-9_]/g, '') || 'task';
      if (contest.format === 'csp' && !isFileIo) fail(422, `CSP 赛制要求题目 ${row.pid} 配置为文件 IO（filename）`);
      if (cfg.collector) {
        if (!/^[a-z][a-z0-9_]{0,31}$/.test(slug)) fail(422, '题目文件前缀无效');
        if (Object.values(cfg.slugs).includes(slug)) fail(422, '比赛内题目的文件前缀重复：' + slug);
        cfg.slugs[row.id] = slug;
        if (!isFileIo && contest.format === 'csp') {
          fail(422, `CSP 赛制要求题目 ${row.pid} 配置为文件 IO（filename）`);
        }
      }
    }
    tx(db, () => {
      db.prepare(`
        INSERT INTO contests (id,title,format,start,end,freeze,published,config,meta,created)
        VALUES (?,?,?,?,?,?,?,?,?,?)
      `).run(id, contest.title, contest.format, contest.start, contest.end,
        contest.freeze ?? null, contest.publish ? 1 : 0, json(cfg), json(meta), nowFn());
      problems.forEach((p, i) => {
        const row = problemRow(p.id || p.problem);
        db.prepare('INSERT INTO problemsets (contest, problem, ord, points) VALUES (?,?,?,?)')
          .run(id, row.id, i, Number(p.points ?? 100));
      });
      for (const e of entries) {
        db.prepare('INSERT OR REPLACE INTO entries (contest, uid, exam_no) VALUES (?,?,?)')
          .run(id, e.uid || ownerId, e.examNo || 'SELF');
      }
    });
    return { contest: db.prepare('SELECT * FROM contests WHERE id=?').get(id), collectorToken: cfg.collectorToken || null };
  }

  function configureContest(row, body) {
    const cfg = decodeJson(row.config);
    const meta = decodeJson(row.meta);
    const isCollector = body.collector !== undefined ? body.collector === true : cfg.collector === true;
    if (isCollector && !cfg.collectorToken) cfg.collectorToken = randomToken(24);
    const existingRows = contestProblemRows(row.id);
    const problems = Array.isArray(body.problems)
      ? body.problems
      : existingRows.map((p) => ({ id: p.id, points: Number(p.contest_points ?? 100) }));
    const slugs = {};
    for (const p of problems) {
      const pr = problemRow(p.id || p.problem);
      if (!pr) fail(422, '题目不存在');
      if (row.format === 'csp' && !decodeJson(pr.spec).filename) fail(422, `CSP 赛制要求题目 ${pr.pid} 配置为文件 IO`);
      if (isCollector) {
        const slug = (decodeJson(pr.spec).filename || pr.pid).toLowerCase().replace(/[^a-z0-9_]/g, '') || 'task';
        if (row.format === 'csp' && !decodeJson(pr.spec).filename) fail(422, `CSP 赛制要求题目 ${pr.pid} 配置为文件 IO`);
        if (Object.values(slugs).includes(slug)) fail(422, '题目文件前缀重复');
        slugs[pr.id] = slug;
      }
    }
    if (body.problemVisibility !== undefined) {
      if (!['public', 'contestants', 'after_end'].includes(body.problemVisibility)) fail(422, '题目可见性策略无效');
      cfg.problemVisibility = body.problemVisibility;
    }
    if (body.maxAttempts !== undefined) {
      if (body.maxAttempts === null || body.maxAttempts === '') cfg.maxAttempts = null;
      else {
        const value = Number(body.maxAttempts);
        if (!Number.isInteger(value) || value < 1 || value > 1000) fail(422, '每题最大提交次数需为 1–1000 的整数');
        cfg.maxAttempts = value;
      }
    }
    tx(db, () => {
      db.prepare('DELETE FROM problemsets WHERE contest=?').run(row.id);
      problems.forEach((p, i) => {
        const pr = problemRow(p.id || p.problem);
        db.prepare('INSERT INTO problemsets (contest, problem, ord, points) VALUES (?,?,?,?)')
          .run(row.id, pr.id, i, Number(p.points ?? 100));
      });
      cfg.collector = isCollector;
      cfg.slugs = slugs;
      db.prepare('UPDATE contests SET title=?, start=?, end=?, freeze=?, published=?, config=?, meta=? WHERE id=?')
        .run(body.title || row.title, body.start ?? row.start, body.end ?? row.end,
          body.freeze !== undefined ? body.freeze : row.freeze, body.publish ? 1 : 0,
          json(cfg), json(meta), row.id);
    });
    return { contest: db.prepare('SELECT * FROM contests WHERE id=?').get(row.id), collectorToken: cfg.collector ? cfg.collectorToken : null };
  }

  function recordAttempt(submission, problemRowValue, verdict, score) {
    const concepts = db.prepare(`
      SELECT c.id FROM links l JOIN concepts c ON c.id=l.concept WHERE l.problem=? ORDER BY c.id
    `).all(problemRowValue.id);
    const concept = concepts[0]?.id || null;
    const ok = verdict === 'accepted' ? 1 : 0;
    db.prepare('INSERT OR REPLACE INTO attempts (id,session,problem,concept,uid,kind,ok,score,detail,seconds,created,withheld) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(submission.id, submission.contest || null, problemRowValue.id, concept, submission.uid, submission.contest ? 'contest' : 'practice',
        ok, score, json({ verdict, score, concepts: concepts.map((c) => c.id) }), null, nowFn(), 0);
  }

  async function judgeOne(sub) {
    const cfg = getSettings();
    const problem = problemRow(sub.problem);
    if (!problem) return sub;
    let result;
    try {
      const problemSpec = decodeJson(problem.spec);
      const contest = sub.contest ? db.prepare('SELECT format FROM contests WHERE id=?').get(sub.contest) : null;
      const stdio = contest?.format !== 'csp';
      const god = problemSpec.type === 'remote_judge'
        ? await requestHydroJudge(cfg.hydro, sub, problem, {
          fetchImpl: options.fetchImpl || fetch,
          pollIntervalMs: options.hydroPollMs ?? 700,
          pollTimeoutMs: options.hydroPollTimeoutMs ?? 90000,
        })
        : await requestJudge(cfg, { submission: sub, problem, packagePath: problem.package_path, fs, stdio });
      result = {
        verdict: god.verdict, score: god.score,
        detailed: json({ cases: god.cases, message: god.message, hydro: god.hydro || null }),
        hydroUrl: god.hydro?.url || null, hydroId: god.hydro?.rid || null,
      };
    } catch (e) {
      result = { verdict: null, score: 0, detailed: json({ message: e.message }) };
    }
    if (result.verdict) {
      db.prepare("UPDATE submissions SET status='done', verdict=?, score=?, detailed=?, hydro_url=COALESCE(?,hydro_url), hydro_id=COALESCE(?,hydro_id) WHERE id=?")
        .run(result.verdict, result.score, result.detailed, result.hydroUrl || null, result.hydroId || null, sub.id);
      recordAttempt(sub, problem, result.verdict, result.score);
    } else {
      db.prepare("UPDATE submissions SET status='error', detailed=? WHERE id=?").run(result.detailed, sub.id);
    }
    return db.prepare('SELECT * FROM submissions WHERE id=?').get(sub.id);
  }

  async function judgeContest(contestRow) {
    const subs = db.prepare("SELECT * FROM submissions WHERE contest=? AND status IN ('queued','error') ORDER BY submitted_at").all(contestRow.id);
    for (const sub of subs) await judgeOne(sub);
  }

  function submissionJson(s) {
    const detail = decodeJson(s.detailed);
    return {
      id: s.id, problemId: s.problem, contest: s.contest || null,
      language: s.language, code: s.code, status: s.status, verdict: s.verdict, score: s.score,
      submittedAt: s.submitted_at, cases: detail.cases || [], message: detail.message || '',
      hydro: detail.hydro || null,
    };
  }

  async function runJob(job) {
    const cfg = getSettings();
    const payload = decodeJson(job.payload);
    if (job.kind === 'plan') {
      const owner = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY created LIMIT 1").get();
      if (!owner) fail(409, '还没有管理员账号');
      const plan = await generatePlan(owner.id, shanghaiDay(nowFn()), { preferAI: aiConfigured(cfg) });
      return { planId: plan.id };
    }
    if (job.kind === 'problem') {
      if (!aiConfigured(cfg)) fail(503, '未配置 AI 模型，无法生成原创题草稿');
      const owner = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY created LIMIT 1").get();
      const graph = getGraph(owner?.id);
      const weak = weakConcepts(graph.nodes, 4);
      const data = await callModel(cfg, problemMessages({
        weakConcepts: weak.map((n) => ({ id: n.id, name: n.name, summary: n.summary })),
        existingTitles: db.prepare('SELECT title FROM problems ORDER BY created DESC LIMIT 30').all().map((x) => x.title),
        output: '请给出一道完整、可自动判定的算法题草稿，包含输入输出格式、样例和范围。',
      }));
      if (typeof data.title !== 'string' || typeof data.statement !== 'string' || data.title.trim().length < 2 || data.statement.trim().length < 40) {
        fail(502, 'AI 返回的题目草稿字段不完整');
      }
      const id = uid('p');
      let pid = 'AI' + crypto.randomBytes(3).toString('hex').toUpperCase();
      const spec = {
        type: 'default', filename: null, timeMs: 1000, memoryMb: 256,
        checkerType: 'default', cases: [], subtasks: [], aiDraft: true,
        samples: Array.isArray(data.samples) ? data.samples.slice(0, 3).map((s) => ({
          input: String(s.input ?? '').slice(0, 2000), output: String(s.output ?? '').slice(0, 2000),
        })) : [],
        solution: String(data.solution ?? '').slice(0, 8000),
        generatorNotes: String(data.generatorNotes ?? '').slice(0, 4000),
      };
      db.prepare('INSERT INTO problems (id,pid,title,statement,spec,package_path,source,license,status,created) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id, pid, data.title.trim().slice(0, 100), data.statement.trim().slice(0, 30000), json(spec), null,
          'AI 原创草稿（模型：' + (cfg.ai.model || '未记录') + '）', '原创草稿，待核验', 'draft', nowFn());
      if (weak[0]) db.prepare('INSERT OR IGNORE INTO links (problem, concept) VALUES (?,?)').run(id, weak[0].id);
      const generated = await callModel(cfg, testdataMessages({
        statement: data.statement.trim().slice(0, 30000), solution: spec.solution,
        timeMs: spec.timeMs, memoryMb: spec.memoryMb, filename: null,
      }), { timeoutMs: 60000 });
      let cases;
      try { cases = validateGeneratedCases(generated?.cases); }
      catch (e) {
        db.prepare('DELETE FROM links WHERE problem=?').run(id);
        db.prepare('DELETE FROM problems WHERE id=?').run(id);
        fail(502, 'AI 原创题缺少有效测试数据，草稿未保存：' + e.message);
      }
      const saved = saveGeneratedTestdata(problemRow(id), cases, generated.notes);
      let classified = { difficulty: null, concepts: [] };
      try {
        const dataClass = await callModel(cfg, classifyProblemMessages({ title: saved.title, statement: saved.statement }), { timeoutMs: 30000 });
        classified = applyProblemClassification(problemRow(id), dataClass);
      } catch { /* classification can be retried from admin */ }
      audit(db, job.decided_by || null, 'problem.testdata.ai_generate', { problemId: id, cases: cases.length, trigger: 'ai_problem_job' });
      return {
        problemId: id, pid, title: data.title.trim().slice(0, 100), casesCount: cases.length,
        difficulty: classified.difficulty, concepts: classified.concepts,
      };
    }
    if (job.kind === 'import') {
      const url = payload.feedUrl || cfg.agent.feedUrl;
      const license = payload.feedLicense || cfg.agent.feedLicense;
      if (!url || !license) fail(422, '抓题任务需要已授权的 HTTPS 题包地址和许可证说明');
      const u = new URL(url);
      if (u.protocol !== 'https:') fail(422, '抓题地址必须是 HTTPS');
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60000) });
      if (!res.ok) fail(502, `下载题包失败：${res.status}`);
      const length = Number(res.headers.get('content-length') || 0);
      if (length > archiveLimits.packed) fail(413, '题包超过 64 MiB');
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > archiveLimits.packed) fail(413, '题包超过 64 MiB');
      const prob = importFromZipBuffer(buffer, { source: url.slice(0, 300), license: String(license).slice(0, 120), adminId: job.decided_by });
      return { problemIds: [prob.id], pid: prob.pid, title: prob.title };
    }
    fail(422, '未知任务类型');
  }

  function createJob(kind, payload, title) {
    const id = uid('job');
    db.prepare('INSERT INTO jobs (id,kind,at,status,title,payload,created) VALUES (?,?,?,?,?,?,?)')
      .run(id, kind, nowFn(), 'draft', title, json(payload || {}), nowFn());
    return db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  }

  let schedulerRunning = false;
  async function runSchedulerOnce() {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      const current = nowFn();
      const today = shanghaiDay(current);
      const cfg = getSettings();
      const owner = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY created LIMIT 1").get();
      if (!owner) return;
      // 1) Auto-create simulation draft contests for active goals.
      const goals = db.prepare('SELECT * FROM goals WHERE active=1').all();
      const allContests = db.prepare('SELECT * FROM contests').all();
      for (const g of goals) {
        const examDay = g.date;
        const remain = Math.round((Date.parse(examDay + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
        if (remain <= 0) continue;
        if (remain >= 5) continue;
        let anchorDate = null;
        if (g.sim_at) {
          const anchorMs = Number(g.sim_at);
          if (Number.isFinite(anchorMs) && anchorMs > 0) anchorDate = new Date(anchorMs).toISOString().slice(0, 10);
        }
        if (!anchorDate) {
          anchorDate = today;
          db.prepare('UPDATE goals SET sim_at=? WHERE id=?').run(Date.parse(today + 'T00:00:00Z'), g.id);
        }
        for (const day of simulationDates(examDay, today, 5, anchorDate)) {
          const exists = allContests.some((c) => {
            const m = contestMeta(c);
            return m.auto && m.goalId === g.id && m.date === day;
          });
          if (exists) continue;
          const start = dateAt(day, '09:00');
          const end = start + 210 * 60000;
          const created = createContest({
            title: `${g.exam.toUpperCase()}${g.level || ''} 模拟赛 ${day}`,
            format: 'csp', start, end, freeze: null, publish: false,
            auto: true, goalId: g.id, date: day, collector: true,
            problems: [],
            entries: [{ examNo: 'SELF', uid: owner.id }],
          }, owner.id);
          allContests.push(created.contest);
          audit(db, null, 'contest.auto_created', { id: created.contest.id, goalId: g.id, date: day });
        }
      }
      // 2) Daily AI-manager jobs. Created as drafts unless autoApprove is explicitly enabled.
      if (cfg.agent.enabled) {
        const specs = [
          ['plan', cfg.agent.dailyPlan, { }, '每日训练计划'],
          ['problem', cfg.agent.dailyProblem, { }, '每日原创题草稿'],
          ['import', cfg.agent.dailyImport && cfg.agent.feedUrl && cfg.agent.feedLicense,
            { feedUrl: cfg.agent.feedUrl, feedLicense: cfg.agent.feedLicense }, '每日合法题包抓取'],
        ];
        for (const [kind, isOn, payload, title] of specs) {
          if (!isOn) continue;
          const key = 'auto.' + kind + '.last';
          if (setting(db, key, null) === today) continue;
          const existing = db.prepare("SELECT 1 FROM jobs WHERE kind=? AND json_extract(payload,'$.day')=? LIMIT 1").get(kind, today);
          setSetting(db, key, today);
          if (existing) continue;
          const job = createJob(kind, { ...payload, day: today }, title + ' · ' + today);
          if (cfg.agent.autoApprove) {
            db.prepare("UPDATE jobs SET status='running', decided_by='auto', decided=? WHERE id=?").run(nowFn(), job.id);
            try {
              const result = await runJob(job);
              db.prepare("UPDATE jobs SET status='done', result=? WHERE id=?").run(json(result), job.id);
            } catch (e) {
              db.prepare("UPDATE jobs SET status='failed', error=? WHERE id=?").run(e.message, job.id);
            }
          }
        }
      }
    } catch (e) {
      audit(db, null, 'scheduler.error', { message: String(e.message).slice(0, 300) });
    } finally {
      schedulerRunning = false;
    }
  }

  function authFor(req) {
    const cookies = parseCookies(req);
    const token = cookies.yoho_sid;
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(hashToken(token));
    if (!session || session.expires <= nowFn()) return null;
    const user = db.prepare('SELECT id,name,role,created FROM users WHERE id=?').get(session.uid);
    if (!user) return null;
    return { user, csrf: session.csrf, sessionId: session.id };
  }

  function startSession(req, res, user) {
    const token = randomToken(32);
    const csrf = randomToken(24);
    const expires = nowFn() + 7 * 24 * 3600 * 1000;
    db.prepare('INSERT INTO sessions (id,uid,csrf,expires) VALUES (?,?,?,?)').run(hashToken(token), user.id, csrf, expires);
    const secure = req.headers['x-forwarded-proto'] === 'https' || env.YOHO_COOKIE_SECURE === '1';
    res.setHeader('Set-Cookie', `yoho_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secure ? '; Secure' : ''}`);
    return { user, csrf };
  }

  function collectorContest(req) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    const token = header.slice(7);
    if (!token) return null;
    const contests = db.prepare("SELECT * FROM contests WHERE published=1").all();
    for (const c of contests) {
      const cfg = decodeJson(c.config);
      if (cfg.collector && cfg.collectorToken && safeEqualHex(hashToken(token), hashToken(cfg.collectorToken))) return c;
    }
    return null;
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;
    const auth = authFor(req);
    const settings = getSettings();

    // ---------- public ----------
    if (method === 'GET' && pathname === '/api/public/health') {
      return { ok: true, setupRequired: db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0, version: '0.1.0', features: {
        ai: aiConfigured(settings), judge: judgeConfigured(settings), hydro: hydroConfigured(settings.hydro), autoScheduler: true,
      } };
    }
    if (method === 'GET' && pathname === '/api/public/problems') {
      return db.prepare("SELECT * FROM problems WHERE status='published' ORDER BY created DESC").all()
        .filter((p) => problemAccess(p, null).visible).map((p) => publicProblem(p, false));
    }
    let m = /^\/api\/public\/problems\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || p.status !== 'published' || !problemAccess(p, null).visible) fail(404, '题目不存在');
      return problemPublic(p, false, true);
    }
    if (method === 'GET' && pathname === '/api/public/contests') {
      return db.prepare('SELECT * FROM contests WHERE published=1 ORDER BY start DESC').all().map(contestSummary);
    }
    m = /^\/api\/public\/contests\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c || !c.published) fail(404, '比赛不存在');
      return contestDetail(c, null);
    }

    // ---------- auth ----------
    if (method === 'POST' && pathname === '/api/setup') {
      const body = await readJson(req);
      if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) fail(409, '系统已初始化');
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 40) fail(422, '用户名需要 1-40 个字符');
      if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 200) fail(422, '密码至少 10 个字符');
      const id = uid('u');
      const [salt, hash] = hashPassword(body.password);
      tx(db, () => {
        db.prepare('INSERT INTO users (id,name,role,pw,salt,created) VALUES (?,?,?,?,?,?)')
          .run(id, body.name.trim(), 'admin', hash, salt, nowFn());
        setSetting(db, 'owner', id);
      });
      const user = db.prepare('SELECT id,name,role FROM users WHERE id=?').get(id);
      const session = startSession(req, res, user);
      await runSchedulerOnce();
      return session;
    }
    if (method === 'POST' && pathname === '/api/login') {
      const body = await readJson(req);
      const user = db.prepare('SELECT * FROM users WHERE name=?').get(String(body.name || ''));
      if (!user || !verifyPassword(String(body.password || ''), user.salt, user.pw)) fail(401, '用户名或密码错误');
      return startSession(req, res, { id: user.id, name: user.name, role: user.role });
    }
    if (pathname === '/api/auth/state' && method === 'GET') {
      if (!auth) return { setupRequired: db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0, user: null, csrf: null };
      return { setupRequired: false, user: auth.user, csrf: auth.csrf };
    }

    // ---------- collector API (Bearer token, works before the admin session) ----------
    if (pathname.startsWith('/api/collector/')) {
      const c = collectorContest(req);
      if (!c) fail(401, '收卷令牌无效');
      if (method === 'GET' && pathname === '/api/collector/current') return { contest: contestSummary(c) };
      m = /^\/api\/collector\/contests\/([^/]+)\/(clock|plan|batches)$/.exec(pathname);
      if (!m || m[1] !== c.id) fail(404, '接口不存在');
      if (method === 'GET' && m[2] === 'clock') return { now: nowFn(), end: c.end };
      if (method === 'GET' && m[2] === 'plan') {
        const cfg = decodeJson(c.config);
        const rows = contestProblemRows(c.id);
        const entries = db.prepare('SELECT exam_no AS examNo FROM entries WHERE contest=? ORDER BY exam_no').all(c.id);
        return {
          id: c.id, title: c.title, end: c.end,
          policy: { extensions: cfg.extensions || ['cpp', 'cc', 'c'], maxSize: cfg.maxSize || 1024 * 1024 },
          entries: entries.filter((e) => e.examNo),
          tasks: rows.map((p) => ({ pid: p.pid, slug: cfg.slugs?.[p.id] || p.pid.toLowerCase() })),
        };
      }
      if (method === 'POST' && m[2] === 'batches') {
        if (nowFn() < c.end) fail(425, '尚未到结束时间，不能上传');
        const body = await readJson(req, 96 * 1024 * 1024);
        if (!Array.isArray(body.files) || body.files.length === 0) fail(422, '没有文件');
        if (body.files.length > 5000) fail(422, '文件数量过多');
        const cfg = decodeJson(c.config);
        const allowedExt = new Set(cfg.extensions || ['cpp', 'cc', 'c']);
        const maxSize = cfg.maxSize || 1024 * 1024;
        const rows = contestProblemRows(c.id);
        const bySlug = new Map();
        for (const p of rows) {
          const slugValue = cfg.slugs?.[p.id] || p.pid.toLowerCase();
          bySlug.set(p.pid, p);
          bySlug.set(slugValue, p);
        }
        const entryRows = db.prepare('SELECT uid, exam_no FROM entries WHERE contest=?').all(c.id);
        const byExamNo = new Map(entryRows.map((e) => [e.exam_no, e.uid]));
        const errors = [];
        let accepted = 0;
        let duplicates = 0;
        tx(db, () => {
          for (const file of body.files) {
            try {
              const examNo = String(file?.examNo || '');
              if (!byExamNo.has(examNo)) fail(422, '未登记的考号');
              const problem = bySlug.get(String(file.problem || ''));
              if (!problem) fail(422, '未登记的题目标识');
              const slug = cfg.slugs?.[problem.id] || problem.pid.toLowerCase();
              const exts = [...allowedExt];
              const validNames = exts.map((e) => `${slug}.${e}`);
              if (!validNames.includes(file.fileName)) fail(422, '文件名不符合规则');
              const buf = base64DecodeStrict(file.contentBase64, maxSize);
              if (buf.length === 0) fail(422, '空文件');
              const digest = crypto.createHash('sha256').update(buf).digest('hex');
              if (file.sha256 !== digest) fail(422, '文件校验和不一致');
              const uidEntry = byExamNo.get(examNo);
              const uidValue = typeof uidEntry === 'string' ? uidEntry : uidEntry?.uid;
              if (!uidValue) fail(422, '考号映射缺失');
              const sid = 'csp_' + crypto.createHash('sha256').update([c.id, examNo, slug, digest].join('|')).digest('hex').slice(0, 28);
              const dir = path.join(dataDir, 'csp', c.id, examNo, slug);
              fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
              fs.writeFileSync(path.join(dir, file.fileName), buf);
              const exists = db.prepare('SELECT id FROM submissions WHERE id=?').get(sid);
              if (exists) { duplicates += 1; continue; }
              // Deduplicate across batches by same contest/exam/problem/sha; save every distinct upload as its own row id.
              db.prepare(`INSERT INTO submissions (id,contest,problem,uid,code,language,status,score,verdict,detailed,created,submitted_at,source)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
                sid, c.id, problem.id, uidValue, buf.toString('utf8'), file.fileName.endsWith('.py') ? 'python3' : 'c++17',
                'queued', null, null, null, nowFn(), Math.max(c.start, c.end - 1), 'csp-file');
              accepted += 1;
            } catch (e) {
              errors.push({ examNo: file?.examNo || null, problem: file?.problem || null, message: e.message });
            }
          }
        });
        return { accepted, duplicates, errors };
      }
    }

    // ---------- authenticated ----------
    if (!auth) fail(401, '请先登录');
    const user = auth.user;
    const isAdmin = user.role === 'admin';
    if (method !== 'GET' && !headersEqual(req.headers['x-csrf-token'], auth.csrf)) fail(403, 'CSRF 校验失败');

    if (method === 'POST' && pathname === '/api/logout') {
      db.prepare('DELETE FROM sessions WHERE id=?').run(auth.sessionId);
      res.setHeader('Set-Cookie', 'yoho_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return { ok: true };
    }

    if (method === 'GET' && pathname === '/api/overview') {
      const graph = getGraph(user.id);
      const weak = weakConcepts(graph.nodes, 4);
      const day = shanghaiDay(nowFn());
      const upcoming = db.prepare('SELECT * FROM contests WHERE published=1 AND end>? ORDER BY start ASC LIMIT 5').all(nowFn()).map(contestSummary);
      const goals = db.prepare('SELECT * FROM goals WHERE uid=? AND active=1 ORDER BY exam_at').all(user.id);
      for (const g of goals) g.daysLeft = Math.ceil((g.exam_at - nowFn()) / 86400000);
      return {
        user, graph: { nodes: graph.nodes.map((n) => ({ ...n })), weak },
        goals, todayPlan: getTodayPlan(user.id, day), upcoming, serverNow: nowFn(),
        features: { ai: aiConfigured(settings), judge: judgeConfigured(settings), hydro: hydroConfigured(settings.hydro) },
        isAdmin,
      };
    }

    if (method === 'GET' && pathname === '/api/graph') {
      const graph = getGraph(user.id);
      return {
        ...graph,
        checkers,
      };
    }

    // ---------- goals ----------
    if (method === 'GET' && pathname === '/api/goals') {
      return db.prepare('SELECT * FROM goals WHERE uid=? AND active=1 ORDER BY exam_at').all(user.id);
    }
    if (method === 'POST' && pathname === '/api/goals') {
      const body = await readJson(req);
      const exam = String(body.exam || '').toLowerCase();
      const level = String(body.level || '');
      const date = String(body.date || '');
      if (!['csp', 'gesp'].includes(exam)) fail(422, '考试类别只能是 CSP 或 GESP');
      if (exam === 'csp' && !['J', 'S'].includes(level)) fail(422, 'CSP 级别需为 J 或 S');
      if (exam === 'gesp' && !/^[1-8]$/.test(level)) fail(422, 'GESP 级别需为 1-8');
      if (!validDate(date)) fail(422, '考试日期无效');
      const examAt = dateAt(date, '08:00');
      const id = uid('goal');
      db.prepare('INSERT INTO goals (id,uid,exam,level,date,exam_at,active,sim_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, user.id, exam, level, date, examAt, 1, null);
      await runSchedulerOnce();
      return db.prepare('SELECT * FROM goals WHERE id=?').get(id);
    }
    m = /^\/api\/goals\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && m) {
      const g = db.prepare('SELECT * FROM goals WHERE id=? AND uid=?').get(m[1], user.id);
      if (!g) fail(404, '目标不存在');
      db.prepare('UPDATE goals SET active=0 WHERE id=?').run(g.id);
      return { ok: true };
    }
    m = /^\/api\/problems\/([^/]+)\/generate-tests$/.exec(pathname);
    if (method === 'POST' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      if (!canManageProblem(p, user)) fail(403, '只有题目创建者或管理员可以让 AI 生成测试数据');
      const spec = decodeJson(p.spec);
      if (spec.type !== 'default') fail(409, '只有本地普通程序题可以生成测试点');
      if (!aiConfigured(settings)) fail(503, '未配置 AI 模型，请在管理台设置');
      const body = await readJson(req);
      if (body.confirm !== true) fail(422, 'AI 生成测试点会替换现有测试点，请确认后再执行');
      const data = await callModel(settings, testdataMessages({
        statement: p.statement, solution: spec.solution || '',
        timeMs: spec.timeMs, memoryMb: spec.memoryMb, filename: spec.filename || null,
      }), { timeoutMs: 90000 });
      if (!data || !Array.isArray(data.cases) || !data.cases.length) fail(502, 'AI 没有返回测试点');
      if (data.cases.length > 30) fail(502, 'AI 返回的测试点过多（最多 30 个）');
      const cases = data.cases.map((c, i) => {
        if (!c || typeof c.input !== 'string' || typeof c.output !== 'string') fail(502, `AI 第 ${i + 1} 个测试点格式无效`);
        if (Buffer.byteLength(c.input) + Buffer.byteLength(c.output) > 64 * 1024) fail(502, `AI 第 ${i + 1} 个测试点过大`);
        return { input: c.input, output: c.output };
      });
      const tempDir = path.join(dataDir, 'packages', p.id + '-unpack');
      fs.rmSync(tempDir, { recursive: true, force: true });
      fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
      const zipPath = path.join(dataDir, 'packages', p.id + '.zip');
      try {
        const archive = makeManualProblemZip({
          pid: p.pid, title: p.title, statement: p.statement,
          timeMs: spec.timeMs, memoryMb: spec.memoryMb, filename: spec.filename, cases,
        });
        fs.writeFileSync(zipPath, archive, { mode: 0o600 });
        unpack(zipPath, tempDir);
        const pkg = readPackage(tempDir);
        pkg.spec.samples = spec.samples || [];
        pkg.spec.aiGeneratedTests = true;
        pkg.spec.aiTestNotes = String(data.notes || '').slice(0, 2000);
        db.prepare('UPDATE problems SET spec=?, package_path=? WHERE id=?').run(json(pkg.spec), zipPath, p.id);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
      audit(db, user.id, 'problem.testdata.ai_generate', { problemId: p.id, cases: cases.length });
      return problemPublic(db.prepare('SELECT * FROM problems WHERE id=?').get(p.id), true, true);
    }
    m = /^\/api\/problems\/([^/]+)\/testdata$/.exec(pathname);
    if (method === 'POST' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      if (!canManageProblem(p, user)) fail(403, '只有题目创建者或管理员可以更新测试数据');
      const spec = decodeJson(p.spec);
      if (spec.type !== 'default') fail(409, '只有本地普通程序题可以上传测试点；远程题由 Hydro 评测');
      const body = await readJson(req, 4 * 1024 * 1024);
      if (!Array.isArray(body.cases) || !body.cases.length || body.cases.length > 100) fail(422, '测试点需为 1–100 个');
      const normalizedCases = body.cases.map((c, i) => {
        if (!c || typeof c !== 'object' || typeof c.input !== 'string' || typeof c.output !== 'string') {
          fail(422, `第 ${i + 1} 个测试点需要 input 和 output 文本`);
        }
        if (Buffer.byteLength(c.input) + Buffer.byteLength(c.output) > 64 * 1024) fail(422, `第 ${i + 1} 个测试点过大`);
        return { input: c.input, output: c.output };
      });
      const filename = body.filename === undefined ? spec.filename : (String(body.filename).trim() || null);
      if (filename && !/^[A-Za-z0-9_]{1,32}$/.test(filename)) fail(422, '文件 IO 前缀只允许 ASCII 字母、数字、下划线');
      const tempDir = path.join(dataDir, 'packages', p.id + '-unpack');
      fs.rmSync(tempDir, { recursive: true, force: true });
      fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
      const zipPath = path.join(dataDir, 'packages', p.id + '.zip');
      try {
        const archive = makeManualProblemZip({
          pid: p.pid, title: p.title, statement: p.statement,
          timeMs: spec.timeMs, memoryMb: spec.memoryMb, filename, cases: normalizedCases,
        });
        fs.writeFileSync(zipPath, archive, { mode: 0o600 });
        unpack(zipPath, tempDir);
        const pkg = readPackage(tempDir);
        pkg.spec.samples = spec.samples || [];
        db.prepare('UPDATE problems SET spec=?, package_path=? WHERE id=?').run(json(pkg.spec), zipPath, p.id);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
      audit(db, user.id, 'problem.testdata.update', { problemId: p.id, cases: normalizedCases.length });
      return problemPublic(db.prepare('SELECT * FROM problems WHERE id=?').get(p.id), true, true);
    }

    // ---------- plans ----------
    if (method === 'GET' && pathname === '/api/plans') {
      const day = url.searchParams.get('date') || shanghaiDay(nowFn());
      const today = getTodayPlan(user.id, day);
      const history = db.prepare('SELECT id,date,title,status,origin,created FROM plans WHERE uid=? ORDER BY date DESC LIMIT 30').all(user.id);
      return { today, history };
    }
    if (method === 'POST' && pathname === '/api/plans/generate') {
      const body = await readJson(req);
      const plan = await generatePlan(user.id, shanghaiDay(nowFn()), { preferAI: aiConfigured(settings) });
      return plan;
    }
    m = /^\/api\/plans\/([^/]+)\/accept$/.exec(pathname);
    if (method === 'POST' && m) {
      const plan = db.prepare('SELECT * FROM plans WHERE id=? AND uid=?').get(m[1], user.id);
      if (!plan) fail(404, '计划不存在');
      db.prepare("UPDATE plans SET status='active' WHERE id=?").run(plan.id);
      return planToJson(db.prepare('SELECT * FROM plans WHERE id=?').get(plan.id));
    }
    m = /^\/api\/plans\/([^/]+)\/item$/.exec(pathname);
    if (method === 'POST' && m) {
      const body = await readJson(req);
      const plan = planToJson(db.prepare('SELECT * FROM plans WHERE id=? AND uid=?').get(m[1], user.id));
      if (!plan) fail(404, '计划不存在');
      const idx = Number(body.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= plan.items.length) fail(422, '任务序号无效');
      plan.items[idx].done = !!body.done;
      db.prepare('UPDATE plans SET items=? WHERE id=?').run(json(plan.items), plan.id);
      return plan;
    }

    // ---------- problems ----------
    if (method === 'GET' && pathname === '/api/problems') {
      const rows = db.prepare('SELECT * FROM problems ORDER BY created DESC').all();
      return rows.filter((p) => isAdmin
        || (p.status === 'published' && problemAccess(p, user).visible)
        || (p.status !== 'published' && p.owner === user.id))
        .map((p) => publicProblem(p, isAdmin));
    }
    m = /^\/api\/problems\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      const canManage = canManageProblem(p, user);
      return problemPublic(p, canManage, true);
    }
    m = /^\/api\/problems\/([^/]+)\/submit$/.exec(pathname);
    if (method === 'POST' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      if (p.status !== 'published' && !canManageProblem(p, user)) fail(409, '题目尚未发布，不能提交');
      const spec = decodeJson(p.spec);
      if (spec.type === 'objective') {
        if (!Array.isArray(spec.options) || spec.options.length < 2 || !spec.options.some((o) => o.key === spec.answer)) {
          fail(409, '客观题缺少有效选项或答案');
        }
      } else if (spec.type === 'remote_judge') {
        if (!hydroConfigured(settings.hydro)) fail(409, '尚未配置 Hydro 远程评测，请联系管理员');
      } else if (!judgeConfigured(settings)) {
        fail(409, '尚未配置本地评测服务，请联系管理员');
      }
      const body = await readJson(req);
      if (spec.type === 'objective') {
        const answer = String(body.answer ?? '').trim().toUpperCase();
        if (!spec.options.some((o) => o.key === answer)) fail(422, '请选择有效选项');
        const correct = answer === spec.answer;
        const verdict = correct ? 'accepted' : 'wrong_answer';
        const score = correct ? 100 : 0;
        const id = uid('sub');
        const message = `正确答案：${spec.answer}` + (spec.explanation ? `\n${spec.explanation}` : '');
        db.prepare(`INSERT INTO submissions (id,contest,problem,uid,code,language,status,score,verdict,detailed,created,submitted_at,source,mode)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, '', p.id, user.id, answer, 'objective', 'done', score, verdict,
          json({ cases: [], message, objective: true }), nowFn(), nowFn(), 'practice', 'full');
        const submission = db.prepare('SELECT * FROM submissions WHERE id=?').get(id);
        recordAttempt(submission, p, verdict, score);
        return submissionJson(submission);
      }
      if (typeof body.code !== 'string' || !body.code.trim() || body.code.length > 512 * 1024) fail(422, '代码不能为空且不超过 512 KiB');
      const language = ['c++17', 'c++14', 'python3'].includes(body.language) ? body.language : 'c++17';
      const id = uid('sub');
      const mode = body.mode === 'full' ? 'full' : 'points';
      db.prepare(`INSERT INTO submissions (id,contest,problem,uid,code,language,status,created,submitted_at,source,mode)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, '', p.id, user.id, body.code, language, 'queued', nowFn(), nowFn(), 'practice', mode);
      let sub = db.prepare('SELECT * FROM submissions WHERE id=?').get(id);
      try { sub = await judgeOne(sub); } catch (e) {
        db.prepare("UPDATE submissions SET status='error', detailed=? WHERE id=?").run(json({ message: e.message }), id);
        sub = db.prepare('SELECT * FROM submissions WHERE id=?').get(id);
      }
      return submissionJson(sub);
    }
    m = /^\/api\/problems\/([^/]+)\/submissions$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      return db.prepare("SELECT * FROM submissions WHERE problem=? AND uid=? AND contest='' ORDER BY submitted_at DESC LIMIT 20").all(p.id, user.id).map(submissionJson);
    }
    if (method === 'POST' && pathname === '/api/problems') {
      const body = await readJson(req, 4 * 1024 * 1024);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const statement = typeof body.statement === 'string' ? body.statement.trim() : '';
      if (title.length < 2 || title.length > 120) fail(422, '题目名称需要 2–120 个字符');
      if (!statement || statement.length > 60000) fail(422, '题面不能为空且不超过 60000 个字符');
      if (body.type === 'objective') {
        const rawOptions = Array.isArray(body.options) ? body.options : [];
        if (rawOptions.length < 2 || rawOptions.length > 8) fail(422, '客观题需要 2–8 个选项');
        const options = rawOptions.map((item, index) => {
          const key = String(item?.key ?? String.fromCharCode(65 + index)).trim().toUpperCase();
          const text = String(typeof item === 'string' ? item : item?.text ?? '').trim();
          if (!/^[A-H]$/.test(key) || !text || text.length > 1000) fail(422, `第 ${index + 1} 个选项无效`);
          return { key, text };
        });
        if (new Set(options.map((o) => o.key)).size !== options.length) fail(422, '客观题选项字母重复');
        const answer = String(body.answer ?? '').trim().toUpperCase();
        if (!options.some((o) => o.key === answer)) fail(422, '请选择正确答案选项');
        const explanation = typeof body.explanation === 'string' ? body.explanation.trim().slice(0, 8000) : '';
        let pid = typeof body.pid === 'string' && body.pid.trim() ? body.pid.trim() : null;
        if (pid && !/^[A-Za-z][A-Za-z0-9_-]{1,19}$/.test(pid)) fail(422, '题目 UID 需以字母开头，2–20 位字母数字下划线');
        if (pid && db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid)) fail(409, `题目 UID ${pid} 已存在`);
        if (!pid) {
          do { pid = 'O' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
          while (db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid));
        }
        const id = uid('p');
        const spec = { type: 'objective', options, answer, explanation, timeMs: 0, memoryMb: 0, samples: [] };
        const source = `用户自建客观题（${user.name}）`;
        const license = String(body.license || '用户自建原创，保留所有权利').slice(0, 160);
        db.prepare(`INSERT INTO problems (id,pid,title,statement,spec,package_path,source,license,status,created,owner)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, pid, title, statement, json(spec), null, source, license, 'draft', nowFn(), user.id);
        audit(db, user.id, 'problem.create.objective', { problemId: id, pid });
        return problemPublic(db.prepare('SELECT * FROM problems WHERE id=?').get(id), true, true);
      }
      const timeMs = Number(body.timeMs ?? 1000);
      const memoryMb = Number(body.memoryMb ?? 256);
      if (!Number.isInteger(timeMs) || timeMs < 100 || timeMs > 60000) fail(422, '时间限制需为 100–60000 ms 的整数');
      if (!Number.isInteger(memoryMb) || memoryMb < 16 || memoryMb > 1024) fail(422, '内存限制需为 16–1024 MiB 的整数');
      const filename = body.filename == null || String(body.filename).trim() === '' ? null : String(body.filename).trim();
      if (filename && !/^[A-Za-z0-9_]{1,32}$/.test(filename)) fail(422, '文件 IO 前缀只允许 ASCII 字母、数字、下划线');
      const cases = body.cases === undefined ? [] : body.cases;
      if (!Array.isArray(cases) || cases.length > 100) fail(422, '测试点需为数组且不超过 100 个');
      const normalizedCases = cases.map((c, i) => {
        if (!c || typeof c !== 'object' || typeof c.input !== 'string' || typeof c.output !== 'string') {
          fail(422, `第 ${i + 1} 个测试点需要 input 和 output 文本`);
        }
        if (Buffer.byteLength(c.input) + Buffer.byteLength(c.output) > 64 * 1024) fail(422, `第 ${i + 1} 个测试点过大`);
        return { input: c.input, output: c.output };
      });
      let pid = typeof body.pid === 'string' && body.pid.trim() ? body.pid.trim() : null;
      if (pid && !/^[A-Za-z][A-Za-z0-9_-]{1,19}$/.test(pid)) fail(422, '题目 UID 需以字母开头，2–20 位字母数字下划线');
      if (pid && db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid)) fail(409, `题目 UID ${pid} 已存在`);
      if (!pid) {
        do { pid = 'U' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
        while (db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid));
      }
      const source = `用户自建（${user.name}）`;
      const license = String(body.license || '用户自建原创，保留所有权利').slice(0, 160);
      let problemId;
      if (normalizedCases.length) {
        const archive = makeManualProblemZip({ pid, title, statement, timeMs, memoryMb, filename, cases: normalizedCases });
        const imported = importFromZipBuffer(archive, { source, license, ownerId: user.id });
        problemId = imported.id;
      } else {
        const id = uid('p');
        const spec = {
          type: 'default', filename, timeMs, memoryMb, checkerType: 'default',
          cases: [], subtasks: [], samples: [],
        };
        db.prepare(`INSERT INTO problems (id,pid,title,statement,spec,package_path,source,license,status,created,owner)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, pid, title, statement, json(spec), null, source, license, 'draft', nowFn(), user.id);
        problemId = id;
      }
      const createdRow = db.prepare('SELECT * FROM problems WHERE id=?').get(problemId);
      audit(db, user.id, 'problem.create', { problemId });
      return problemPublic(createdRow, true, true);
    }
    m = /^\/api\/problems\/([^/]+)\/attachments$/.exec(pathname);
    if (method === 'POST' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      if (!canManageProblem(p, user)) fail(403, '只有题目创建者或管理员可以上传附件');
      const body = await readJson(req, 16 * 1024 * 1024);
      const name = safeAttachmentName(body.name);
      const buf = base64DecodeStrict(body.contentBase64, 8 * 1024 * 1024);
      if (!buf.length) fail(422, '附件不能为空');
      if (db.prepare('SELECT COUNT(*) AS n FROM problem_attachments WHERE problem=?').get(p.id).n >= 20) fail(422, '每道题最多 20 个附件');
      if (db.prepare('SELECT 1 FROM problem_attachments WHERE problem=? AND name=?').get(p.id, name)) fail(409, '同名附件已存在，请先删除原附件');
      const id = uid('att');
      const dir = path.join(dataDir, 'attachments', p.id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, id);
      fs.writeFileSync(file, buf, { mode: 0o600 });
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      db.prepare('INSERT INTO problem_attachments (id,problem,name,size,sha256,mime,path,uploader,created) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, p.id, name, buf.length, digest, attachmentMime(name), file, user.id, nowFn());
      audit(db, user.id, 'problem.attachment.upload', { problemId: p.id, attachmentId: id, name });
      return { ok: true, attachment: attachmentsFor(p.id).find((a) => a.id === id) };
    }
    m = /^\/api\/problems\/([^/]+)\/attachments\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      const att = db.prepare('SELECT * FROM problem_attachments WHERE id=? AND problem=?').get(m[2], p.id);
      if (!att) fail(404, '附件不存在');
      const file = path.join(dataDir, 'attachments', p.id, att.id);
      let stat;
      try { stat = fs.statSync(file); } catch { fail(404, '附件文件缺失'); }
      if (!stat.isFile()) fail(404, '附件不存在');
      res.writeHead(200, {
        'Content-Type': att.mime || 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(att.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      });
      fs.createReadStream(file).pipe(res);
      return undefined;
    }
    if (method === 'DELETE' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || !problemAccess(p, user).visible) fail(404, '题目不存在');
      if (!canManageProblem(p, user)) fail(403, '只有题目创建者或管理员可以删除附件');
      const att = db.prepare('SELECT * FROM problem_attachments WHERE id=? AND problem=?').get(m[2], p.id);
      if (!att) fail(404, '附件不存在');
      fs.rmSync(path.join(dataDir, 'attachments', p.id, att.id), { force: true });
      db.prepare('DELETE FROM problem_attachments WHERE id=?').run(att.id);
      audit(db, user.id, 'problem.attachment.delete', { problemId: p.id, attachmentId: att.id, name: att.name });
      return { ok: true };
    }
    if (method === 'POST' && pathname === '/api/problems/import') {
      if (!isAdmin) fail(403, '需要管理员权限');
      const body = await readJson(req, 96 * 1024 * 1024);
      const buffer = base64DecodeStrict(body.archiveBase64, archiveLimits.packed);
      const problem = importFromZipBuffer(buffer, {
        source: String(body.source || '管理员上传').slice(0, 300),
        license: String(body.license || '未注明').slice(0, 160),
        adminId: user.id,
      });
      audit(db, user.id, 'problem.import', { problemId: problem.id, pid: problem.pid });
      return problem;
    }
    m = /^\/api\/problems\/([^/]+)\/publish$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const p = problemRow(m[1]);
      if (!p) fail(404, '题目不存在');
      const spec = decodeJson(p.spec);
      if (spec.type === 'objective') {
        if (!Array.isArray(spec.options) || spec.options.length < 2 || !spec.options.some((o) => o.key === spec.answer)) {
          fail(409, '客观题缺少有效选项或答案');
        }
      } else if (spec.type === 'remote_judge') {
        if (!spec.remote?.target || !spec.remote?.subType) fail(409, '远程评测题缺少 target/subType');
        if (!hydroConfigured(settings.hydro)) fail(409, '请先在管理台配置 Hydro 远程评测服务（URL、域和机器人账号/Cookie），再发布远程题');
      } else {
        if (!Array.isArray(spec.cases) || spec.cases.length === 0) fail(409, '该题没有测试数据，不能发布');
        if (spec.type !== 'default' || spec.checkerType !== 'default') fail(409, '当前版本仅支持默认比较器的普通程序题');
        if (!p.package_path || !fs.existsSync(p.package_path)) fail(409, '题包文件缺失，不能发布');
      }
      db.prepare("UPDATE problems SET status='published' WHERE id=?").run(p.id);
      return problemPublic(db.prepare('SELECT * FROM problems WHERE id=?').get(p.id), true, true);
    }
    m = /^\/api\/problems\/([^/]+)\/concept$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const p = problemRow(m[1]);
      const body = await readJson(req);
      if (!p) fail(404, '题目不存在');
      if (!db.prepare('SELECT 1 FROM concepts WHERE id=?').get(body.conceptId)) fail(422, '知识点不存在');
      db.prepare('DELETE FROM links WHERE problem=?').run(p.id);
      db.prepare('INSERT INTO links (problem, concept) VALUES (?,?)').run(p.id, body.conceptId);
      return problemPublic(p, true, true);
    }
    m = /^\/api\/problems\/([^/]+)\/remote$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const p = problemRow(m[1]);
      if (!p) fail(404, '题目不存在');
      const spec = decodeJson(p.spec);
      if (spec.type !== 'remote_judge') fail(409, '只有 remote_judge 题目可以配置 Hydro 远程映射');
      const body = await readJson(req);
      const domain = typeof body.remoteDomain === 'string' ? body.remoteDomain.trim() : '';
      const pid = typeof body.remotePid === 'string' ? body.remotePid.trim() : '';
      if (domain && !/^[A-Za-z0-9_-]{1,40}$/.test(domain)) fail(422, 'Hydro 域 ID 无效');
      if (pid && !/^[A-Za-z0-9_.-]{1,80}$/.test(pid)) fail(422, 'Hydro 题目 UID 无效');
      if (domain) spec.remoteDomain = domain; else delete spec.remoteDomain;
      if (pid) spec.remotePid = pid; else delete spec.remotePid;
      db.prepare('UPDATE problems SET spec=? WHERE id=?').run(json(spec), p.id);
      audit(db, user.id, 'problem.remote.update', { problemId: p.id, remoteDomain: domain || null, remotePid: pid || null });
      return problemPublic(db.prepare('SELECT * FROM problems WHERE id=?').get(p.id), true, true);
    }

    // ---------- contests ----------
    if (method === 'GET' && pathname === '/api/contests') {
      const rows = db.prepare('SELECT * FROM contests ORDER BY start DESC').all();
      return rows.filter((c) => isAdmin || c.published).map(contestSummary);
    }
    if (method === 'POST' && pathname === '/api/contests') {
      if (!isAdmin) fail(403, '需要管理员权限');
      const body = await readJson(req);
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120) fail(422, '比赛标题无效');
      validateFormat(body.format);
      const start = Number(body.start);
      const end = Number(body.end);
      const freeze = body.freeze == null || body.freeze === '' ? null : Number(body.freeze);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) fail(422, '比赛时间无效');
      if (freeze != null && (!Number.isFinite(freeze) || freeze < start || freeze > end)) fail(422, '封榜时间必须在比赛期间');
      const input = body.problemUids !== undefined ? body.problemUids : body.problems;
      if (input === undefined) fail(422, '创建比赛需要输入题目 UID（problemUids）');
      const selections = resolveProblemSelections(input);
      if (!selections.length) fail(422, '创建比赛需要至少输入一个题目 UID');
      for (const s of selections) {
        if (s.row.status !== 'published') fail(422, `题目 ${s.row.pid} 尚未发布，不能加入比赛`);
      }
      const problems = selections.map((s) => ({ id: s.id, points: s.points }));
      if (body.publish === true && problems.length === 0) fail(422, '发布比赛前至少加入一道题');
      const created = createContest({
        title: body.title.trim(), format: body.format, start, end, freeze,
        publish: body.publish === true,
        collector: body.format === 'csp' ? body.collector !== false : false,
        problemVisibility: body.problemVisibility,
        maxAttempts: body.maxAttempts,
        problems, examNo: body.examNo || 'SELF',
        entries: [{ examNo: body.examNo || 'SELF', uid: user.id }],
      }, user.id);
      audit(db, user.id, 'contest.create', { id: created.contest.id });
      return { ...contestSummary(created.contest), collectorToken: created.collectorToken };
    }
    m = /^\/api\/contests\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c || (!isAdmin && !c.published)) fail(404, '比赛不存在');
      return contestDetail(c, user);
    }
    m = /^\/api\/contests\/([^/]+)\/configure$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c) fail(404, '比赛不存在');
      const body = await readJson(req);
      const patch = { ...body, publish: body.publish === true || !!c.published };
      if (body.problemUids !== undefined || Array.isArray(body.problems)) {
        const selections = resolveProblemSelections(body.problemUids !== undefined ? body.problemUids : body.problems);
        if (!selections.length) fail(422, '比赛至少保留一道题目');
        for (const s of selections) {
          if (s.row.status !== 'published') fail(422, `题目 ${s.row.pid} 尚未发布，不能加入比赛`);
        }
        patch.problems = selections.map((s) => ({ id: s.id, points: s.points }));
      }
      const updated = configureContest(c, patch);
      if (body.publish === true && db.prepare('SELECT COUNT(*) AS n FROM problemsets WHERE contest=?').get(c.id).n === 0) {
        db.prepare('UPDATE contests SET published=0 WHERE id=?').run(c.id);
        fail(422, '发布比赛前至少加入一道题');
      }
      return { ...contestSummary(updated.contest), collectorToken: updated.collectorToken };
    }
    m = /^\/api\/contests\/([^/]+)\/submit$/.exec(pathname);
    if (method === 'POST' && m) {
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c || !c.published) fail(404, '比赛不存在');
      if (decodeJson(c.config).collector) fail(422, '本场使用 CSP 本地收卷，请使用收码器提交文件夹');
      const current = nowFn();
      if (current < c.start) fail(409, '比赛尚未开始');
      if (current >= c.end) fail(409, '比赛已结束');
      if (!contestProblemsVisible(c, user)) fail(403, '题目在本场比赛结束前不可见');
      const body = await readJson(req);
      const problem = problemRow(body.problemId);
      if (!problem || !db.prepare('SELECT 1 FROM problemsets WHERE contest=? AND problem=?').get(c.id, problem.id)) fail(422, '题目不在本场比赛中');
      const maxAttempts = decodeJson(c.config).maxAttempts;
      if (maxAttempts) {
        const used = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE contest=? AND uid=? AND problem=?').get(c.id, user.id, problem.id).n;
        if (used >= maxAttempts) fail(429, `该题最多提交 ${maxAttempts} 次，次数已用完`);
      }
      const problemSpec = decodeJson(problem.spec);
      if (problemSpec.type === 'objective') {
        const answer = String(body.answer ?? '').trim().toUpperCase();
        if (!Array.isArray(problemSpec.options) || !problemSpec.options.some((o) => o.key === answer)) fail(422, '请选择有效选项');
        const correct = answer === problemSpec.answer;
        const verdict = correct ? 'accepted' : 'wrong_answer';
        const score = correct ? 100 : 0;
        const id = uid('sub');
        const message = `正确答案：${problemSpec.answer}` + (problemSpec.explanation ? `\n${problemSpec.explanation}` : '');
        db.prepare(`INSERT INTO submissions (id,contest,problem,uid,code,language,status,score,verdict,detailed,created,submitted_at,source,mode)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, c.id, problem.id, user.id, answer, 'objective', 'done', score, verdict,
          json({ cases: [], message, objective: true }), nowFn(), current, 'web', 'full');
        const submission = db.prepare('SELECT * FROM submissions WHERE id=?').get(id);
        recordAttempt(submission, problem, verdict, score);
        return { id, status: 'done', verdict, score };
      }
      if (typeof body.code !== 'string' || !body.code.trim() || body.code.length > 512 * 1024) fail(422, '代码不能为空且不超过 512 KiB');
      const language = ['c++17', 'c++14', 'python3'].includes(body.language) ? body.language : 'c++17';
      const id = uid('sub');
      db.prepare(`INSERT INTO submissions (id,contest,problem,uid,code,language,status,created,submitted_at,source,mode)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, c.id, problem.id, user.id, body.code, language, 'queued', nowFn(), current, 'web', body.mode === 'full' ? 'full' : 'points');
      return { id, status: 'queued' };
    }
    m = /^\/api\/contests\/([^/]+)\/judge$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c) fail(404, '比赛不存在');
      if (nowFn() < c.end) fail(409, '比赛结束后才能统一评测');
      await judgeContest(c);
      const counts = db.prepare('SELECT status, COUNT(*) AS n FROM submissions WHERE contest=? GROUP BY status').all(c.id);
      audit(db, user.id, 'contest.judge', { contestId: c.id, counts });
      return { ok: true, counts };
    }
    m = /^\/api\/contests\/([^/]+)\/submissions\/([^/]+)\/appeal$/.exec(pathname);
    if (method === 'POST' && m) {
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c || !c.published) fail(404, '比赛不存在');
      if (nowFn() < c.end) fail(409, '比赛结束后才能提交申诉');
      const submission = db.prepare('SELECT * FROM submissions WHERE id=? AND contest=?').get(m[2], c.id);
      if (!submission || submission.uid !== user.id) fail(404, '提交不存在');
      const existing = db.prepare("SELECT 1 FROM appeals WHERE submission=? AND status='open'").get(submission.id);
      if (existing) fail(409, '该提交已有待处理申诉');
      const body = await readJson(req);
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 2000) fail(422, '申诉说明需要 1–2000 个字符');
      const id = uid('appeal');
      db.prepare('INSERT INTO appeals (id,contest,submission,uid,reason,status,created) VALUES (?,?,?,?,?,?,?)')
        .run(id, c.id, submission.id, user.id, reason, 'open', nowFn());
      audit(db, user.id, 'contest.appeal.create', { contestId: c.id, submissionId: submission.id, appealId: id });
      return db.prepare('SELECT * FROM appeals WHERE id=?').get(id);
    }
    m = /^\/api\/contests\/([^/]+)\/appeals\/([^/]+)\/resolve$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c) fail(404, '比赛不存在');
      const appeal = db.prepare('SELECT * FROM appeals WHERE id=? AND contest=?').get(m[2], c.id);
      if (!appeal) fail(404, '申诉不存在');
      if (appeal.status !== 'open') fail(409, '该申诉已经处理');
      const body = await readJson(req);
      if (!['accepted', 'rejected'].includes(body.decision)) fail(422, '处理结果需为 accepted 或 rejected');
      const response = typeof body.response === 'string' ? body.response.trim().slice(0, 2000) : '';
      db.prepare('UPDATE appeals SET status=?, resolved_by=?, resolved=?, response=? WHERE id=?')
        .run(body.decision, user.id, nowFn(), response, appeal.id);
      audit(db, user.id, 'contest.appeal.resolve', { contestId: c.id, appealId: appeal.id, decision: body.decision });
      return db.prepare('SELECT * FROM appeals WHERE id=?').get(appeal.id);
    }
    m = /^\/api\/contests\/([^/]+)\/entries$/.exec(pathname);
    if (method === 'POST' && m) {
      if (!isAdmin) fail(403, '需要管理员权限');
      const c = db.prepare('SELECT * FROM contests WHERE id=?').get(m[1]);
      if (!c) fail(404, '比赛不存在');
      const body = await readJson(req);
      const target = db.prepare('SELECT id FROM users WHERE id=?').get(body.uid);
      if (!target) fail(422, '用户不存在');
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(body.examNo || ''))) fail(422, '考号格式无效');
      db.prepare('INSERT OR REPLACE INTO entries (contest, uid, exam_no) VALUES (?,?,?)').run(c.id, target.id, body.examNo);
      return { ok: true };
    }

    // ---------- AI ----------
    if (method === 'POST' && pathname === '/api/ai/explain') {
      const body = await readJson(req);
      const problem = problemRow(body.problemId);
      if (!problem || (!isAdmin && (problem.status !== 'published' || !problemAccess(problem, user).visible))) fail(404, '题目不存在');
      if (!aiConfigured(settings)) fail(503, '未配置 AI 模型，请在管理台设置');
      if (typeof body.code !== 'string' || typeof body.question !== 'string') fail(422, '需要代码片段和问题');
      const data = await callModel(settings, explainMessages({
        statement: problem.statement, code: body.code.slice(0, 30000), question: body.question.slice(0, 1000),
      }));
      return {
        hint: String(data.hint || ''), counterexample: String(data.counterexample || ''),
        question: String(data.question || ''), model: settings.ai.model,
      };
    }

    if (method === 'POST' && pathname === '/api/luogu/import') {
      return await importLuoguBatch(user, await readJson(req, 1024 * 1024));
    }

    // ---------- admin ----------
    if (pathname.startsWith('/api/admin')) {
      if (!isAdmin) fail(403, '需要管理员权限');
      if (method === 'GET' && pathname === '/api/admin') {
        const jobs = db.prepare('SELECT * FROM jobs ORDER BY created DESC LIMIT 60').all().map((j) => ({
          ...j, payload: decodeJson(j.payload), result: decodeJson(j.result),
        }));
        return {
          users: db.prepare('SELECT id,name,role,created FROM users ORDER BY created').all(),
          jobs,
          contests: db.prepare('SELECT * FROM contests ORDER BY created DESC LIMIT 60').all().map(contestSummary),
          settings: {
            ai: { endpoint: settings.ai.endpoint, model: settings.ai.model, hasKey: !!settings.ai.apiKey },
            judge: { url: settings.judge.url, hasToken: !!settings.judge.token },
            agent: settings.agent,
            hydro: {
              url: settings.hydro.url, domain: settings.hydro.domain,
              username: settings.hydro.username, hasPassword: !!settings.hydro.password,
              hasCookie: !!settings.hydro.cookie,
            },
            cloudflare: cloudflaredStatus(),
          },
          envLocked: {
            ai: !!(env.YOHO_MODEL_ENDPOINT || env.YOHO_MODEL_NAME || env.YOHO_MODEL_KEY),
            judge: !!(env.YOHO_JUDGE_URL || env.YOHO_JUDGE_TOKEN),
            agent: env.YOHO_AGENT_ENABLED === '1' || env.YOHO_AGENT_AUTO_APPROVE === '1',
            hydro: !!(env.YOHO_HYDRO_URL || env.YOHO_HYDRO_DOMAIN || env.YOHO_HYDRO_USERNAME || env.YOHO_HYDRO_PASSWORD || env.YOHO_HYDRO_COOKIE),
          },
        };
      }
      if (method === 'POST' && pathname === '/api/admin/ai') {
        const body = await readJson(req);
        const endpoint = String(body.endpoint ?? '').trim();
        const model = String(body.model ?? '').trim();
        if (endpoint) {
          const u = new URL(endpoint);
          const local = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
          if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) fail(422, '模型地址必须是 HTTPS（本机回环可用 HTTP）');
          setSetting(db, 'ai.endpoint', endpoint);
        }
        if (model) setSetting(db, 'ai.model', model);
        if (typeof body.apiKey === 'string' && body.apiKey.trim()) setSetting(db, 'ai.apiKey', body.apiKey.trim());
        if (body.clearKey === true) setSetting(db, 'ai.apiKey', '');
        return { ok: true };
      }
      if (method === 'POST' && pathname === '/api/admin/judge') {
        const body = await readJson(req);
        if (body.url === '') setSetting(db, 'judge.url', '');
        else if (typeof body.url === 'string') {
          const u = new URL(body.url);
          const local = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
          if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) fail(422, '评测地址必须是 HTTPS（本机回环可用 HTTP）');
          setSetting(db, 'judge.url', body.url);
        }
        if (typeof body.token === 'string' && body.token.trim()) setSetting(db, 'judge.token', body.token.trim());
        if (body.clearToken === true) setSetting(db, 'judge.token', '');
        return { ok: true };
      }
      if (method === 'POST' && pathname === '/api/admin/hydro') {
        const body = await readJson(req);
        if (body.url === '') setSetting(db, 'hydro.url', '');
        else if (typeof body.url === 'string') {
          const u = new URL(body.url);
          const local = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
          if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) fail(422, 'Hydro 地址必须是 HTTPS（本机回环可用 HTTP）');
          setSetting(db, 'hydro.url', body.url.trim().replace(/\/+$/, ''));
        }
        if (typeof body.domain === 'string') {
          const domain = body.domain.trim() || 'system';
          if (!/^[A-Za-z0-9_-]{1,40}$/.test(domain)) fail(422, 'Hydro 域 ID 无效');
          setSetting(db, 'hydro.domain', domain);
        }
        if (typeof body.username === 'string') setSetting(db, 'hydro.username', body.username.trim().slice(0, 120));
        if (typeof body.password === 'string' && body.password.trim()) setSetting(db, 'hydro.password', body.password.trim());
        if (body.clearPassword === true) setSetting(db, 'hydro.password', '');
        if (typeof body.cookie === 'string' && body.cookie.trim()) setSetting(db, 'hydro.cookie', body.cookie.trim().slice(0, 8000));
        if (body.clearCookie === true) setSetting(db, 'hydro.cookie', '');
        return { ok: true };
      }
      if (method === 'POST' && pathname === '/api/admin/cloudflare') {
        const body = await readJson(req);
        if (body.hostname !== undefined) {
          const hostname = String(body.hostname || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
          if (hostname && !/^(?=.{1,253})(?!-)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(hostname)) fail(422, 'Cloudflare 域名格式无效，例如 oj.example.com（仅填写域名，不要带路径）');
          setSetting(db, 'cloudflare.hostname', hostname);
        }
        if (typeof body.token === 'string' && body.token.trim()) setSetting(db, 'cloudflare.token', body.token.trim().slice(0, 4096));
        if (body.clearToken === true) { stopCloudflareTunnel(); setSetting(db, 'cloudflare.token', ''); }
        return { ok: true, cloudflare: cloudflaredStatus() };
      }
      if (method === 'POST' && pathname === '/api/admin/cloudflare/start') {
        return { ok: true, cloudflare: startCloudflareTunnel() };
      }
      if (method === 'POST' && pathname === '/api/admin/cloudflare/stop') {
        stopCloudflareTunnel();
        return { ok: true, cloudflare: cloudflaredStatus() };
      }
      if (method === 'POST' && pathname === '/api/admin/luogu/import') {
        return await importLuoguBatch(user, await readJson(req, 1024 * 1024));
      }
      if (method === 'POST' && pathname === '/api/admin/agent') {
        const body = await readJson(req);
        const current = setting(db, 'agent', {}) || {};
        const next = {
          enabled: body.enabled === undefined ? !!current.enabled : body.enabled === true,
          autoApprove: body.autoApprove === undefined ? !!current.autoApprove : body.autoApprove === true,
          dailyPlan: body.dailyPlan === undefined ? current.dailyPlan !== false : body.dailyPlan === true,
          dailyProblem: body.dailyProblem === undefined ? current.dailyProblem === true : body.dailyProblem === true,
          dailyImport: body.dailyImport === undefined ? current.dailyImport === true : body.dailyImport === true,
          feedUrl: typeof body.feedUrl === 'string' ? body.feedUrl.trim() : (current.feedUrl || ''),
          feedLicense: typeof body.feedLicense === 'string' ? body.feedLicense.trim().slice(0, 160) : (current.feedLicense || ''),
        };
        if (next.feedUrl) {
          const u = new URL(next.feedUrl);
          if (u.protocol !== 'https:') fail(422, '抓题地址必须是 HTTPS');
        }
        if (next.dailyImport && (!next.feedUrl || !next.feedLicense)) fail(422, '启用每日抓题需要 HTTPS 地址和许可证说明');
        setSetting(db, 'agent', next);
        return { ok: true, agent: getSettings().agent };
      }
      if (method === 'POST' && pathname === '/api/admin/users') {
        const body = await readJson(req);
        if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 40) fail(422, '用户名无效');
        if (typeof body.password !== 'string' || body.password.length < 10) fail(422, '密码至少 10 个字符');
        if (db.prepare('SELECT 1 FROM users WHERE name=?').get(body.name.trim())) fail(409, '用户名已存在');
        const [salt, hash] = hashPassword(body.password);
        db.prepare('INSERT INTO users (id,name,role,pw,salt,created) VALUES (?,?,?,?,?,?)')
          .run(uid('u'), body.name.trim(), body.role === 'admin' ? 'admin' : 'user', hash, salt, nowFn());
        return { ok: true };
      }
      if (method === 'POST' && pathname === '/api/admin/jobs') {
        const body = await readJson(req);
        const kind = String(body.kind || '');
        if (!['plan', 'problem', 'import'].includes(kind)) fail(422, '未知任务类型');
        const payload = {};
        if (kind === 'import') {
          payload.feedUrl = String(body.feedUrl || settings.agent.feedUrl || '').trim();
          payload.feedLicense = String(body.feedLicense || settings.agent.feedLicense || '').trim();
          if (!payload.feedUrl || !payload.feedLicense) fail(422, '请填写已授权的题包 URL 和许可证说明');
          if (new URL(payload.feedUrl).protocol !== 'https:') fail(422, '抓题地址必须是 HTTPS');
        }
        const titles = { plan: '每日训练计划', problem: 'AI 原创题草稿', import: '合法授权题包抓取' };
        return createJob(kind, payload, titles[kind]);
      }
      m = /^\/api\/admin\/jobs\/([^/]+)\/decision$/.exec(pathname);
      if (method === 'POST' && m) {
        const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(m[1]);
        if (!job) fail(404, '任务不存在');
        if (job.status !== 'draft') fail(409, '该任务已经处理过');
        const body = await readJson(req);
        if (body.approve !== true) {
          db.prepare("UPDATE jobs SET status='rejected', decided_by=?, decided=? WHERE id=?").run(user.id, nowFn(), job.id);
          return { id: job.id, status: 'rejected' };
        }
        db.prepare("UPDATE jobs SET status='running', decided_by=?, decided=? WHERE id=?").run(user.id, nowFn(), job.id);
        try {
          const result = await runJob(job);
          db.prepare("UPDATE jobs SET status='done', result=?, error=NULL WHERE id=?").run(json(result), job.id);
        } catch (e) {
          db.prepare("UPDATE jobs SET status='failed', error=? WHERE id=?").run(e.message, job.id);
        }
        const updated = db.prepare('SELECT * FROM jobs WHERE id=?').get(job.id);
        updated.result = decodeJson(updated.result);
        return updated;
      }
      if (method === 'POST' && pathname === '/api/admin/run-scheduler') {
        await runSchedulerOnce();
        return { ok: true };
      }
      if (method === 'POST' && pathname === '/api/admin/reset-demo') {
        fail(403, '不支持清空数据操作');
      }
      if (method === 'POST' && pathname === '/api/admin/classify-problems') {
        if (!aiConfigured(settings)) fail(503, '未配置 AI 模型，请在管理台设置后再批量分类');
        const body = await readJson(req, 1024 * 1024);
        const onlyMissing = body.onlyMissing !== false;
        const limit = Math.min(500, Math.max(1, Number(body.limit || 200) || 200));
        const rows = db.prepare('SELECT * FROM problems ORDER BY created DESC').all().filter((p) => {
          const spec = decodeJson(p.spec);
          return !onlyMissing || !spec.difficulty;
        }).slice(0, limit);
        const classified = [];
        const errors = [];
        for (const row of rows) {
          try {
            const data = await callModel(settings, classifyProblemMessages({ title: row.title, statement: row.statement }), { timeoutMs: 30000 });
            const result = applyProblemClassification(row, data);
            audit(db, user.id, 'problem.classify', { problemId: row.id, difficulty: result.difficulty, concepts: result.concepts });
            classified.push({ id: row.id, pid: row.pid, ...result });
          } catch (e) {
            errors.push({ id: row.id, pid: row.pid, error: e.message });
          }
        }
        return { total: rows.length, classified: classified.length, results: classified, errors };
      }
      fail(404, '管理接口不存在');
    }

    fail(404, '接口不存在');
  }

  function headersEqual(a, b) {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
  }

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    let rel = pathname === '/' ? '/index.html' : pathname;
    try { rel = decodeURIComponent(rel); } catch { return false; }
    const file = path.resolve(staticDir, '.' + rel);
    if (!file.startsWith(staticDir + path.sep) && file !== staticDir) return false;
    let stat;
    try { stat = fs.statSync(file); } catch { return false; }
    if (!stat.isFile()) return false;
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (req.method === 'HEAD') { res.end(); return true; }
    fs.createReadStream(file).pipe(res);
    return true;
  }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); res.end(); return; }
    if (!url.pathname.startsWith('/api/')) {
      if (serveStatic(req, res, url.pathname)) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const result = await handleApi(req, res, url);
      if (res.headersSent) return;
      if (result === undefined) { res.writeHead(204); res.end(); return; }
      const payload = JSON.stringify(result);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(payload);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch {} return; }
      const m = /^(\d{3}): (.*)$/.exec(e.message || '');
      const status = m ? Number(m[1]) : 500;
      if (!m) console.error('[yoho]', e);
      const payload = JSON.stringify({ error: m ? m[2] : '服务器内部错误，请查看日志' });
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(payload);
    }
  }

  return {
    db, dataDir, handle, runSchedulerOnce, getSettings, judgeContest, importFromZipBuffer,
    startCloudflareTunnel, stopCloudflareTunnel, cloudflaredStatus,
  };
}

const startedByPm2 = process.env.pm_id !== undefined || process.env.PM2_JSON_PROCESSING === 'true';
if (startedByPm2 || (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = http.createServer((req, res) => { app.handle(req, res); });
  server.listen(port, host, () => {
    console.log(`Yoho OJ listening on http://${host}:${port}`);
    console.log('数据目录：' + app.dataDir);
  });
  const timer = setInterval(() => { app.runSchedulerOnce().catch((e) => console.error('[scheduler]', e)); }, 60000);
  timer.unref();
  app.runSchedulerOnce().catch((e) => console.error('[scheduler]', e));
  const stop = () => { clearInterval(timer); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
