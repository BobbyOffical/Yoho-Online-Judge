import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreContest, simulationDates, validateFormat } from '../src/scoring.js';

const MIN = 60000;
const C = { format: 'icpc', start: 0, end: 100 * MIN, freeze: 100 * MIN, problems: [{ id: 'A', points: 100 }, { id: 'B', points: 100 }] };
const sub = (id, t, verdict = 'accepted', extra = {}) => ({ id, uid: 'u', problem: 'A', submitted_at: t * MIN, verdict, status: 'done', mode: 'full', ...extra });

test('已知赛制集合', () => {
  assert.deepEqual(['csp', 'gesp', 'ioi', 'icpc'].map(validateFormat), [undefined, undefined, undefined, undefined]);
  assert.throws(() => validateFormat('unknown'), /422/);
});

test('ICPC 计数首次 AC 与罚时', () => {
  const r = scoreContest(C, [sub('1', 10, 'wrong_answer'), sub('2', 20, 'wrong_answer'), sub('3', 30), sub('4', 40)], 100 * MIN);
  assert.equal(r.rows[0].solved, 1);
  assert.equal(r.rows[0].penalty, 70);
  assert.equal(r.frozen, false);
});

test('ICPC 封榜隐藏冻结后的成绩并在结束后重算', () => {
  const cfg = { ...C, freeze: 35 * MIN };
  const rows = [sub('1', 20, 'wrong_answer'), sub('2', 30), sub('3', 40, 'accepted', { problem: 'B' })];
  const hidden = scoreContest(cfg, rows, 40 * MIN);
  assert.equal(hidden.frozen, true);
  assert.equal(hidden.rows[0].solved, 1);
  assert.equal(hidden.rows[0].penalty, 50);
  const onlyLate = scoreContest(cfg, [sub('4', 40)], 40 * MIN);
  assert.equal(onlyLate.rows.length, 0);
  const revealed = scoreContest(cfg, rows, 101 * MIN);
  assert.equal(revealed.frozen, false);
  assert.equal(revealed.rows[0].solved, 2);
});

test('IOI points 与 full 两种模式不混用', () => {
  const csp = { format: 'ioi', start: 0, end: 100 * MIN, freeze: null, problems: [{ id: 'A', points: 100 }] };
  const points = scoreContest(csp, [sub('1', 10, 'partial', { score: 60, mode: 'points' }), sub('2', 20, 'partial', { score: 90, mode: 'points' })], 101 * MIN);
  assert.equal(points.rows[0].score, 90);
  const full = scoreContest(csp, [sub('3', 10, 'partial', { score: 60, mode: 'full' }), sub('4', 20, 'accepted', { score: 0, mode: 'full' })], 101 * MIN);
  assert.equal(full.rows[0].score, 100);
  const partialFull = scoreContest(csp, [sub('5', 10, 'partial', { score: 60, mode: 'full' })], 101 * MIN);
  assert.equal(partialFull.rows[0].score, 0);
});

test('CSP/GESP 每题取最高分并按题分值汇总', () => {
  for (const format of ['csp', 'gesp']) {
    const c = { format, start: 0, end: 100 * MIN, freeze: null, problems: [{ id: 'A', points: 70 }, { id: 'B', points: 30 }] };
    const r = scoreContest(c, [
      sub('1', 10, 'partial', { score: 50 }), sub('2', 20, 'partial', { score: 80 }),
      sub('3', 30, 'partial', { score: 20 }),
      sub('4', 50, 'accepted', { problem: 'B', score: 100 }),
      sub('5', 100, 'accepted', { problem: 'A' }),
    ], 101 * MIN);
    assert.equal(r.rows[0].score, 86);
  }
});

test('比赛结束时刻的提交不计入且错误后只以首次 AC 计一次', () => {
  const c = { format: 'icpc', start: 0, end: 100 * MIN, freeze: null, problems: [{ id: 'A', points: 100 }] };
  const r = scoreContest(c, [sub('1', 100), sub('2', 50, 'compile_error'), sub('3', 60)], 101 * MIN);
  assert.equal(r.rows[0].solved, 1);
  assert.equal(r.rows[0].penalty, 80);
});

test('模拟赛日期只在考试不足 5 天时按 2 天间隔生成', () => {
  assert.deepEqual(simulationDates('2027-01-07', '2027-01-02'), []);
  assert.deepEqual(simulationDates('2027-01-07', '2027-01-03'), ['2027-01-03', '2027-01-05']);
  assert.deepEqual(simulationDates('2027-01-07', '2027-01-06'), ['2027-01-06']);
  assert.deepEqual(simulationDates('2027-01-07', '2027-01-07'), []);
  assert.deepEqual(simulationDates('2027-01-07', '2027-01-04', 5, '2027-01-03'), ['2027-01-03', '2027-01-05'].filter((d) => d >= '2027-01-04'));
});
