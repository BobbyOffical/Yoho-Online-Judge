// Pure contest scoring. No I/O here so every rule can be tested independently.

export const FORMATS = ['csp', 'gesp', 'ioi', 'icpc'];

export function validateFormat(format) {
  if (!FORMATS.includes(format)) throw new Error('422: 不支持的赛制');
}

export function simulationDates(examDate, today, leadDays = 5, anchorDate = null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new Error('422: 日期格式应为 YYYY-MM-DD');
  }
  const exam = Date.parse(examDate + 'T00:00:00Z');
  const start = Date.parse(today + 'T00:00:00Z');
  if (!Number.isFinite(exam) || !Number.isFinite(start)) throw new Error('422: 日期无效');
  const remain = Math.round((exam - start) / 86400000);
  if (remain <= 0 || remain >= leadDays) return [];
  const anchor = anchorDate
    ? Date.parse(anchorDate + 'T00:00:00Z')
    : start;
  if (!Number.isFinite(anchor)) throw new Error('422: 排赛起始日期无效');
  const out = [];
  for (let t = anchor; t < exam; t += 2 * 86400000) {
    if (t >= start) out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function clampScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

export function scoreContest(contest, submissions, now = Date.now()) {
  const format = contest.format;
  validateFormat(format);
  const start = contest.start;
  const end = contest.end;
  const freeze = contest.freeze;
  const frozen = format === 'icpc' && freeze != null && freeze < end && now >= freeze && now < end;

  const visible = submissions
    .filter((s) => {
      if (s.submitted_at < start || s.submitted_at >= end) return false;
      if (s.status !== 'done' || !s.verdict) return false;
      if (s.withheld || s.rejected || s.supersededBy) return false;
      if (frozen && s.submitted_at >= freeze) return false;
      return true;
    })
    .sort((a, b) => a.submitted_at - b.submitted_at || String(a.id).localeCompare(String(b.id)));

  const maxPoints = new Map();
  for (const p of contest.problems ?? []) maxPoints.set(p.id, Number(p.points ?? 100));

  const users = new Map();
  const tasks = new Map();
  const wrongVerdicts = new Set([
    'wrong_answer', 'time_limit_exceeded', 'memory_limit_exceeded', 'runtime_error', 'compile_error',
  ]);

  for (const s of visible) {
    let user = users.get(s.uid);
    if (!user) {
      user = { uid: s.uid, score: 0, solved: 0, penalty: 0, last: 0, cells: {} };
      users.set(s.uid, user);
    }
    const key = s.uid + '\0' + s.problem;
    let task = tasks.get(key);
    if (!task) {
      task = { accepted: false, wrong: 0, best: 0 };
      tasks.set(key, task);
    }

    if (format === 'icpc') {
      if (task.accepted) continue;
      if (s.verdict === 'accepted') {
        task.accepted = true;
        const penalty = Math.floor((s.submitted_at - start) / 60000) + task.wrong * 20;
        user.solved += 1;
        user.penalty += penalty;
        user.last = Math.max(user.last, s.submitted_at);
        user.cells[s.problem] = { verdict: 'accepted', penalty };
      } else if (wrongVerdicts.has(s.verdict)) {
        task.wrong += 1;
        user.cells[s.problem] = { verdict: 'wrong' };
      }
      continue;
    }

    let pct = 0;
    if (s.verdict === 'accepted') pct = 100;
    else if (format === 'ioi' && (s.mode === 'points' || s.mode === 'subtasks')) pct = clampScore(s.score);
    else if ((format === 'csp' || format === 'gesp') && s.verdict === 'partial') pct = clampScore(s.score);
    const total = maxPoints.get(s.problem) ?? 100;
    const points = total * pct / 100;
    if (points > task.best) {
      user.score += points - task.best;
      task.best = points;
      user.last = Math.max(user.last, s.submitted_at);
      user.cells[s.problem] = { score: points, percent: pct };
    }
  }

  const rows = [...users.values()].sort((a, b) => {
    if (format === 'icpc') {
      return b.solved - a.solved || a.penalty - b.penalty || a.last - b.last || a.uid.localeCompare(b.uid);
    }
    return b.score - a.score || a.last - b.last || a.uid.localeCompare(b.uid);
  });
  rows.forEach((row, i) => { row.rank = i + 1; });
  return { frozen, rows };
}
