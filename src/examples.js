// Lightweight practice cards shown next to knowledge-graph concepts.
// They are descriptions of self-written exercises, not official problems or an assessment record.
export const checkers = {
  product: { name: '两数之和与积', description: '输入 a b（0..10^6），输出 a+b 与 a*b 各一行；注意 long long。' },
  sorted: { name: '三数排序去重', description: '输入 a b c（-1000..1000），输出升序去重后的值。' },
  distinct: { name: '不同元素数量', description: '输入 n 与 n 个整数，输出不同值的个数。' },
  prefix: { name: '区间和', description: '输入 n q、数组，再输入 q 组闭区间 [l, r]，逐行输出区间和。' },
  sqrt: { name: '最小平方根', description: '输入 x（1..10^9），输出最小 n 使 n*n ≥ x。' },
  lowerbound: { name: '有序序列下界', description: '非递减数组里找第一个不小于 target 的下标，不存在输出 -1。' },
  intervals: { name: '区间调度', description: '给 n 个闭区间，选最多互不重叠的区间。' },
  nonadjacent: { name: '非相邻最大子序列和', description: '从序列中选非空、下标不相邻的元素使和最大。' },
  gcd: { name: '最大公约数', description: '输入非负 a b，输出 gcd(a,b)。' },
  ascending: { name: '按非降序取出', description: '输入 n 个整数，按从小到大输出，保留重复值。' },
  treeHeight: { name: '二叉树高度', description: '先序给出节点（-1 表示空树），输出树的高度。' },
  shortest: { name: '有向单位权最短路', description: 'n 点 m 条有向边，求 1 到 n 最少经过几条边，不可达输出 -1。' },
  rangeMax: { name: '静态区间最大值', description: 'n 个数，q 次询问区间最大值。' },
  odd: { name: '奇数且非 s 倍数', description: '输入 n s，统计 1..n 中的奇数且不是 s 倍数的数量。' },
  twoQueues: { name: '两个队列', description: '两个 FIFO 队列按长度规则取出，求所有被取出数之和。' },
};

export function exampleFor(checker) {
  return checkers[checker] ?? null;
}
