// Evidence-based knowledge graph summary. Mastery is a scheduling heuristic, not a score forecast.

export function buildGraph(concepts, edges, links, attempts) {
  const stats = new Map();
  for (const a of attempts) {
    if (!a.concept || a.withheld) continue;
    if (a.ok !== 0 && a.ok !== 1) continue;
    let item = stats.get(a.concept);
    if (!item) {
      item = { total: 0, success: 0, streak: 0, last: 0, lastOk: null };
      stats.set(a.concept, item);
    }
    item.total += 1;
    item.last = a.created;
    if (a.ok === 1) {
      item.success += 1;
      item.streak += 1;
      item.lastOk = true;
    } else {
      item.streak = 0;
      item.lastOk = false;
    }
  }
  const nameOf = new Map(concepts.map((c) => [c.id, c.name]));
  return concepts.map((c) => {
    const s = stats.get(c.id) || { total: 0, success: 0, streak: 0, last: 0, lastOk: null };
    let level = 'untested';
    if (s.total > 0) {
      const rate = s.success / s.total;
      if (s.total >= 2 && s.success === 0) level = 'weak';
      else if (rate >= 0.8 && s.streak >= 2) level = 'steady';
      else level = 'learning';
    }
    return {
      id: c.id,
      name: c.name,
      branch: c.branch,
      level_no: c.level,
      summary: c.summary,
      checker: c.checker,
      mastery: { total: s.total, success: s.success, streak: s.streak, last: s.last, level },
      prerequisites: edges.filter((e) => e.dst === c.id).map((e) => ({ id: e.src, name: nameOf.get(e.src) || e.src })),
      problems: links.filter((l) => l.concept === c.id).map((l) => l.problem),
    };
  });
}

const LEVEL_WEIGHT = { weak: 0, learning: 1, untested: 2, steady: 3 };

export function weakConcepts(nodes, limit = 4) {
  return [...nodes]
    .filter((n) => n.mastery.level !== 'steady')
    .sort((a, b) => {
      const w = LEVEL_WEIGHT[a.mastery.level] - LEVEL_WEIGHT[b.mastery.level];
      if (w !== 0) return w;
      if (a.mastery.total === 0 && b.mastery.total !== 0) return 1;
      if (b.mastery.total === 0 && a.mastery.total !== 0) return -1;
      const ar = a.mastery.total ? a.mastery.success / a.mastery.total : 0;
      const br = b.mastery.total ? b.mastery.success / b.mastery.total : 0;
      if (ar !== br) return ar - br;
      return a.level_no - b.level_no || a.name.localeCompare(b.name, 'zh-CN');
    })
    .slice(0, limit);
}

export function diagnosis(verdict) {
  if (verdict === 'accepted') return '这题通过了。隔一天再做一道同类变式题，确认不是记住了答案。';
  if (verdict === 'partial') return '部分测试点通过，说明基本思路可能对。找出未通过测试点的最小反例，再修边界或复杂度。';
  if (verdict === 'wrong_answer') return '输出不匹配。先核对样例、边界和数据范围，再写一个更小的反例手算。';
  if (verdict === 'time_limit_exceeded') return '超时先估复杂度：n 很大时，O(n²) 通常不够；检查是否重复计算或漏了剪枝/记忆化。';
  if (verdict === 'memory_limit_exceeded') return '内存超限：检查数组上限、递归栈与同时保存的状态数。';
  if (verdict === 'runtime_error') return '运行错误：重点检查数组越界、下标从 0/1 开始、除零与递归终止条件。';
  if (verdict === 'compile_error') return '先修第一个编译错误：通常是拼写、分号、头文件或局部变量作用域。';
  return '等待评测结果。';
}
