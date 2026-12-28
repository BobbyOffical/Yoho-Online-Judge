#!/usr/bin/env node
// Yoho OJ alpha server. Built on Node.js 22 built-ins (node:sqlite).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  sqlite, seed, uid, now as nowMs, sha, json, setting, setSetting, tx,
  audit, dateAt, decodeJson, fail,
} from './core.js';
import { unpack, archiveLimits } from './archive.js';
import { readPackage } from './package.js';
import { buildGraph, weakConcepts, diagnosis } from './knowledge.js';
import { FORMATS, validateFormat, scoreContest, simulationDates } from './scoring.js';
import { aiConfigured, callModel, planMessages, explainMessages, problemMessages } from './ai.js';
import { judgeConfigured, requestJudge, VERDICTS } from './judge.js';
import { exampleFor, checkers } from './examples.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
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
  const db = sqlite(path.join(dataDir, 'yoho.sqlite'));
  seed(db);
  const nowFn = () => (options.now ? options.now() : nowMs());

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
      created: row.created,
      concepts,
      fileIo: spec.filename || null,
      timeMs: spec.timeMs ?? 1000,
      memoryMb: spec.memoryMb ?? 256,
      checkerType: spec.checkerType || 'default',
      type: spec.type || 'default',
      needsJudge: !spec.cases || spec.cases.length === 0,
      casesCount: Array.isArray(spec.cases) ? spec.cases.length : 0,
      subtasks: (spec.subtasks || []).map((s) => ({
        points: s.points, type: s.type, cases: s.cases.length,
        timeMs: s.timeMs, memoryMb: s.memoryMb,
      })),
      aiDraft: spec.aiDraft === true,
      samples: spec.samples || [],
    };
    if (detail) out.statement = row.statement;
    if (isAdmin) out.spec = spec;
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
    const publicProblems = problemRows.map((p) => {
      const base = problemPublic(p, isAdmin, true);
      if (hiddenBeforeStart) { delete base.statement; base.hidden = true; }
      return { ...base, points: Number(p.contest_points ?? 100), ord: p.contest_ord };
    });
    const visibleSubs = (isAdmin ? submissions : submissions.filter((s) => s.uid === user.id)).map((s) => ({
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
      board: ranked,
      frozen: scored.frozen,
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

  function importFromZipBuffer(buffer, { source = '手动导入', license = '未注明', adminId = null } = {}) {
    if (buffer.length > archiveLimits.packed) fail(413, '题包超过 64 MiB');
    const id = createImportId();
    const zipPath = path.join(dataDir, 'packages', id + '.zip');
    const unpackDir = path.join(dataDir, 'packages', id);
    fs.mkdirSync(unpackDir, { recursive: true });
    fs.writeFileSync(zipPath, buffer, { mode: 0o600 });
    try {
      unpack(zipPath, unpackDir);
      const pkg = readPackage(unpackDir);
      if (!pkg.supported) fail(422, '暂不支持该 Hydro 题型（仅支持普通程序题）');
      let pid = pkg.pid && /^[A-Za-z0-9_-]{2,20}$/.test(pkg.pid) ? pkg.pid : null;
      if (pid && db.prepare('SELECT 1 FROM problems WHERE pid=?').get(pid)) {
        fail(409, `题号 ${pid} 已存在，请修改题包中的 pid 后再导入`);
      }
      if (!pid) pid = 'P' + crypto.randomBytes(3).toString('hex').toUpperCase();
      const spec = pkg.spec;
      const inserted = tx(db, () => {
        db.prepare(`
          INSERT INTO problems (id,pid,title,statement,spec,package_path,source,license,status,created)
          VALUES (?,?,?,?,?,?,?,?,?,?)
        `).run(id, pid, pkg.title, pkg.statement, json(spec), zipPath, source, license, 'draft', nowFn());
        return db.prepare('SELECT * FROM problems WHERE id=?').get(id);
      });
      // Map common Chinese/Hydro tag names to knowledge-graph concepts, best effort.
      const tagList = Array.isArray(pkg.tags) ? pkg.tags : [];
      const concepts = db.prepare('SELECT id, name FROM concepts').all();
      for (const tag of tagList) {
        const t = String(tag).toLowerCase().replace(/\s+/g, '');
        const match = concepts.find((c) =>
          c.id.toLowerCase() === t || c.name.toLowerCase().replace(/\s+/g, '').includes(t) || t.includes(c.id.toLowerCase()));
        if (match) db.prepare('INSERT OR IGNORE INTO links (problem, concept) VALUES (?,?)').run(id, match.id);
      }
      return problemPublic(inserted, true);
    } catch (e) {
      fs.rmSync(unpackDir, { recursive: true, force: true });
      fs.rmSync(zipPath, { force: true });
      if (/^\d{3}:/.test(e.message)) throw e;
      fail(422, '题包解析失败：' + e.message);
    }
  }

  function createContest(contest, ownerId) {
    validateFormat(contest.format);
    const id = uid('contest');
    const cfg = {
      collector: contest.collector === true || (contest.collector !== false && contest.format === 'csp'),
      extensions: ['cpp', 'cc', 'c'],
      maxSize: 1024 * 1024,
      slugs: {},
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
      if (cfg.collector) {
        if (!/^[a-z][a-z0-9_]{0,31}$/.test(slug)) fail(422, '题目文件前缀无效');
        if (Object.values(cfg.slugs).includes(slug)) fail(422, '比赛内题目的文件前缀重复：' + slug);
        cfg.slugs[row.id] = slug;
        if (!isFileIo && contest.format === 'csp') {
          // CSP contests must use file IO: the problem spec should define filename.
          fail(422, `CSP 赛题 ${row.pid} 需要先在题目设置中配置文件 IO（filename）`);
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
      if (isCollector) {
        const slug = (decodeJson(pr.spec).filename || pr.pid).toLowerCase().replace(/[^a-z0-9_]/g, '') || 'task';
        if (row.format === 'csp' && !decodeJson(pr.spec).filename) fail(422, `CSP 赛题 ${pr.pid} 缺少文件 IO 配置`);
        if (Object.values(slugs).includes(slug)) fail(422, '题目文件前缀重复');
        slugs[pr.id] = slug;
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
      .run(submission.id, submission.contest, problemRowValue.id, concept, submission.uid, 'contest',
        ok, score, json({ verdict, score, concepts: concepts.map((c) => c.id) }), null, nowFn(), 0);
  }

  async function judgeContest(contestRow) {
    const cfg = getSettings();
    if (!judgeConfigured(cfg)) fail(503, '尚未配置评测服务（YOHO_JUDGE_URL）');
    const subs = db.prepare("SELECT * FROM submissions WHERE contest=? AND status IN ('queued','error') ORDER BY submitted_at").all(contestRow.id);
    for (const sub of subs) {
      const problem = problemRow(sub.problem);
      if (!problem) continue;
      let result;
      try {
        const god = await requestJudge(cfg, {
          submission: sub, problem, packagePath: problem.package_path, fs,
        });
        result = { verdict: god.verdict, score: god.score, detailed: json({ cases: god.cases, message: god.message }) };
      } catch (e) {
        result = { verdict: null, score: 0, detailed: json({ message: e.message }) };
      }
      if (result.verdict) {
        db.prepare("UPDATE submissions SET status='done', verdict=?, score=?, detailed=? WHERE id=?")
          .run(result.verdict, result.score, result.detailed, sub.id);
        recordAttempt(sub, problem, result.verdict, result.score);
      } else {
        db.prepare("UPDATE submissions SET status='error', detailed=? WHERE id=?").run(result.detailed, sub.id);
      }
    }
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
      return { problemId: id, pid, title: data.title.trim().slice(0, 100) };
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
        ai: aiConfigured(settings), judge: judgeConfigured(settings), hydro: false, autoScheduler: true,
      } };
    }
    if (method === 'GET' && pathname === '/api/public/problems') {
      return db.prepare("SELECT * FROM problems WHERE status='published' ORDER BY created DESC").all().map((p) => publicProblem(p, false));
    }
    let m = /^\/api\/public\/problems\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || p.status !== 'published') fail(404, '题目不存在');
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
        features: { ai: aiConfigured(settings), judge: judgeConfigured(settings) },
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
      return rows.filter((p) => isAdmin || p.status === 'published').map((p) => publicProblem(p, isAdmin));
    }
    m = /^\/api\/problems\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && m) {
      const p = problemRow(decodeURIComponent(m[1]));
      if (!p || (!isAdmin && p.status !== 'published')) fail(404, '题目不存在');
      return problemPublic(p, isAdmin, true);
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
      if (!Array.isArray(spec.cases) || spec.cases.length === 0) fail(409, '该题没有测试数据，不能发布');
      if (spec.type !== 'default' || spec.checkerType !== 'default') fail(409, '当前版本仅支持默认比较器的普通程序题');
      if (!p.package_path || !fs.existsSync(p.package_path)) fail(409, '题包文件缺失，不能发布');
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
      const problems = (Array.isArray(body.problems) ? body.problems : []).map((p) => ({
        id: problemRow(p.id || p.problem)?.id,
        points: Number(p.points ?? 100),
      })).filter((p) => p.id);
      if (body.publish === true && problems.length === 0) fail(422, '发布比赛前至少加入一道题');
      const created = createContest({
        title: body.title.trim(), format: body.format, start, end, freeze,
        publish: body.publish === true,
        collector: body.format === 'csp' ? body.collector !== false : false,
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
      const updated = configureContest(c, { ...body, publish: body.publish === true || !!c.published });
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
      const body = await readJson(req);
      const problem = problemRow(body.problemId);
      if (!problem || !db.prepare('SELECT 1 FROM problemsets WHERE contest=? AND problem=?').get(c.id, problem.id)) fail(422, '题目不在本场比赛中');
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
      return { ok: true, counts };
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
      if (!problem || (!isAdmin && problem.status !== 'published')) fail(404, '题目不存在');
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
          },
          envLocked: {
            ai: !!(env.YOHO_MODEL_ENDPOINT || env.YOHO_MODEL_NAME || env.YOHO_MODEL_KEY),
            judge: !!(env.YOHO_JUDGE_URL || env.YOHO_JUDGE_TOKEN),
            agent: env.YOHO_AGENT_ENABLED === '1' || env.YOHO_AGENT_AUTO_APPROVE === '1',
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

  return { db, dataDir, handle, runSchedulerOnce, getSettings, judgeContest, importFromZipBuffer };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
