// 哈希是槽位空间的唯一入口。这里锁三件事：
// 1) 与官方 murmur3 x86_32 向量逐位一致（自研实现最容易在这里悄悄漂移）；
// 2) 纯函数、落在 [0, buckets)；
// 3) 分布真的够均匀——本项目有一条 TP060 在检查别人的分布，自己必须先过。
import test from 'node:test';
import assert from 'node:assert/strict';
import { murmur3_32, slotOf } from '../src/hash.mjs';
import { chiSquare, chiSquareCritical, Z_ALPHA_0001 } from '../src/stats.mjs';

// 官方 murmur3 x86_32（seed=0）测试向量
const VECTORS = [
  ['', 0x00000000],
  ['a', 0x3c2569b2],
  ['abc', 0xb3dd93fa],
  ['hello', 0x248bfa47],
  ['The quick brown fox jumps over the lazy dog', 0x2e4ff723],
];

test('murmur3 x86_32 五个官方向量逐位一致', () => {
  for (const [input, want] of VECTORS) {
    assert.equal(
      murmur3_32(input),
      want >>> 0,
      `murmur3_32(${JSON.stringify(input)}) 与官方值 0x${(want >>> 0).toString(16)} 不符`,
    );
  }
});

test('murmur3 接受字节数组，结果与同内容字符串一致', () => {
  const enc = new TextEncoder();
  for (const s of ['', 'a', 'abc', 'abcd', 'abcde', '中文', '🙂']) {
    assert.equal(murmur3_32(enc.encode(s)), murmur3_32(s), `字节数组与字符串路径不一致：${JSON.stringify(s)}`);
  }
});

test('尾部 1/2/3 字节残留各走各的分支，不互相撞车', () => {
  const seen = new Set(['a', 'ab', 'abc', 'abcd', 'abcde'].map((s) => murmur3_32(s)));
  assert.equal(seen.size, 5, '不同长度的输入不能撞到同一个值');
});

test('slotOf 是纯函数，且落在 [0, buckets)', () => {
  const a = slotOf('checkout-v2', 'user-1', 10000);
  assert.equal(a, slotOf('checkout-v2', 'user-1', 10000), '同一 (salt, key, buckets) 必须给同一格');
  assert.equal(a, 6665);
  for (let i = 0; i < 500; i += 1) {
    const s = slotOf('s', `k${i}`, 97);
    assert.ok(Number.isInteger(s) && s >= 0 && s < 97, `槽位 ${s} 越界`);
  }
});

test('换盐就换槽位空间：同一个 key 不会总落同一格', () => {
  let same = 0;
  for (let i = 0; i < 1000; i += 1) {
    if (slotOf('salt-a', `u${i}`, 10000) === slotOf('salt-b', `u${i}`, 10000)) same += 1;
  }
  // 两个独立均匀分布落同一格的概率是 1/10000，1000 个样本期望 0.1 次
  assert.ok(same <= 5, `两个盐给出相同槽位 ${same} 次——salt 没有真正参与哈希，TP050 的结论就是空的`);
});

test('分布均匀性：20 万 key 落 100 桶，χ² 低于 α=0.001 临界值', () => {
  const K = 100;
  const N = 200_000;
  const bins = new Array(K).fill(0);
  for (let i = 0; i < N; i += 1) bins[slotOf('dist', `k${i}`, K)] += 1;
  const chi = chiSquare(bins, new Array(K).fill(N / K));
  const crit = chiSquareCritical(K - 1, Z_ALPHA_0001);
  assert.ok(chi < crit, `χ²=${chi.toFixed(2)} 超过临界值 ${crit.toFixed(2)}——自家哈希过不了自家的规则`);
  assert.ok(Math.min(...bins) > 1800, `最小桶 ${Math.min(...bins)} 偏小`);
  assert.ok(Math.max(...bins) < 2200, `最大桶 ${Math.max(...bins)} 偏大`);
});

test('slotOf 拒绝非法 buckets', () => {
  assert.throws(() => slotOf('s', 'k', 1), RangeError);
  assert.throws(() => slotOf('s', 'k', 2.5), RangeError);
  assert.throws(() => slotOf('s', 'k', '100'), RangeError);
});
