import { zipEntries } from '../src/csp.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const enc = (s) => Buffer.from(s, 'utf8');
const data = zipEntries([
  ['A100/problem.yaml', enc('title: A+B 与 A-B\npid: A100\n')],
  ['A100/problem_zh.md', enc('# A+B 与 A-B\n输入 a b，输出 a+b 与 a-b 到 sum.out，读取 sum.in。')],
  ['A100/testdata/config.yaml', enc('type: default\nfilename: sum\ntime: 1s\nmemory: 128m\n')],
  ['A100/testdata/1.in', enc('2 3\n')], ['A100/testdata/1.out', enc('5\n-1\n')],
  ['A100/testdata/2.in', enc('-5 5\n')], ['A100/testdata/2.out', enc('0\n-10\n')],
]);
fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'testpkg.zip'), data);
