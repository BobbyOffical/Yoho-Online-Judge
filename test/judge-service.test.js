import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grade, languageConfig } from '../src/judge-service.js';

test('languageConfig 支持 C++17/C++14/Python3', () => {
  assert.equal(languageConfig('c++17').id, 'c++17');
  assert.equal(languageConfig('c++14').id, 'c++14');
  assert.equal(languageConfig('python3').id, 'python3');
  assert.throws(() => languageConfig('ruby9'));
});

test('grade 未提供题包时给出明确错误', async () => {
  await assert.rejects(grade({ language: 'c++17', code: 'int main(){}' }), /缺少题包/);
});

test('grade 拒绝空代码与超大代码', async () => {
  await assert.rejects(grade({ language: 'c++17', code: '   ', packageBase64: 'AA==' }), /代码为空/);
  await assert.rejects(grade({ language: 'c++17', code: 'x'.repeat(513 * 1024), packageBase64: 'AA==' }), /代码为空或超过/);
});

test('grade 识别错误的 base64 zip', async () => {
  await assert.rejects(grade({ language: 'c++17', code: 'int main(){}', packageBase64: Buffer.from('not a zip').toString('base64') }), /archive|ZIP|无法读取/);
});
