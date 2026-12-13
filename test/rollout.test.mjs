// 斜坡是「配置能不能表达一种坏法」的地方，所以这里既要测正常切段，
// 也要测那些只有 ranges 形式才表达得出来的坏法（交错、缺口、重叠）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rolloutForm,
  sumWeights,
  weightIssues,
  allocateSlots,
  rangesOf,
  segmentsOf,
  resolveRamp,
  contiguityOf,
  variantAtSlot,
  roundingDrift,
  RolloutError,
} from '../src/rollout.mjs';

test('rolloutForm：weights / ranges / 混用 / 缺项 / 空 各自判定', () => {
  assert.equal(rolloutForm([{ variant: 'a', weight: 100 }]), 'weights');
  assert.equal(rolloutForm([{ variant: 'a', from: 0, to: 100 }]), 'ranges');
  assert.throws(() => rolloutForm([{ variant: 'a', weight: 100, from: 0, to: 100 }]), RolloutError);
  assert.throws(() => rolloutForm([{ variant: 'a' }]), RolloutError);
  assert.throws(() => rolloutForm([]), RolloutError);
  assert.throws(() => rolloutForm(null), RolloutError);
});

test('allocateSlots 用累加后向下取整：90/10 在 10000 桶上切成 9000/1000', () => {
  assert.deepEqual(allocateSlots([{ variant: 'off', weight: 90 }, { variant: 'on', weight: 10 }], 10000), [
    { variant: 'off', weight: 90, from: 0, to: 9000 },
    { variant: 'on', weight: 10, from: 9000, to: 10000 },
  ]);
});

// 回归测试：早先这里用 Math.round，会把「权重和 99.99」的缺口四舍五入掉，
// 于是屏幕上写着「尾部槽位没有归属」，实际一格没少——说的原因不是真原因。
test('权重和 99.99 时缺口真的存在，floor 不会把它四舍五入掉', () => {
  const rollout = [
    { variant: 'off', weight: 33.33 },
    { variant: 'on', weight: 33.33 },
    { variant: 'beta', weight: 33.33 },
  ];
  const segs = allocateSlots(rollout, 1000);
  assert.equal(segs[2].to, 999, '用 round 时这里会变成 1000，缺口就消失了');
  const c = contiguityOf(rollout, 1000);
  assert.deepEqual(c.gaps, [{ from: 999, to: 1000 }]);
  assert.equal(c.gapsOk, false);
});

test('weightIssues 拦住 0 / 负数 / NaN / Infinity / 字符串', () => {
  const bad = weightIssues([
    { variant: 'a', weight: 0 },
    { variant: 'b', weight: -1 },
    { variant: 'c', weight: NaN },
    { variant: 'd', weight: Infinity },
    { variant: 'e', weight: '50' },
  ]);
  assert.equal(bad.length, 5);
  assert.deepEqual(bad.map((b) => b.variant), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(weightIssues([{ variant: 'a', weight: 100 }]), []);
});

test('sumWeights 累加，允许浮点', () => {
  assert.equal(sumWeights([{ weight: 50 }, { weight: 50 }]), 100);
  assert.equal(sumWeights([{ weight: 33.33 }, { weight: 33.33 }, { weight: 33.33 }]), 99.99);
});

test('交错分配：有 split、无 gap、无 overlap，段序仍然一致', () => {
  const rollout = [
    { variant: 'on', from: 0, to: 25 },
    { variant: 'off', from: 25, to: 50 },
    { variant: 'on', from: 50, to: 75 },
    { variant: 'off', from: 75, to: 100 },
  ];
  const c = contiguityOf(rollout, 100);
  assert.deepEqual(c.gaps, []);
  assert.deepEqual(c.overlaps, []);
  assert.deepEqual([...c.split].sort(), ['off', 'on']);
  assert.deepEqual(c.firstSeen, ['on', 'off']);
  assert.equal(c.orderOk, true, '段序与声明序一致，坏在「被切成多段」这一条上');
  assert.equal(c.ok, false);
});

test('区间重叠被单独识别成 overlaps，不混进 split', () => {
  const c = contiguityOf([{ variant: 'on', from: 0, to: 60 }, { variant: 'off', from: 40, to: 100 }], 100);
  assert.deepEqual(c.overlaps, [{ from: 40, to: 60, variants: ['on', 'off'] }]);
  assert.equal(c.overlapsOk, false);
  assert.deepEqual(c.split, []);
  assert.equal(c.ok, false);
});

test('缺口被单独识别成 gaps', () => {
  const c = contiguityOf([{ variant: 'on', from: 0, to: 40 }, { variant: 'off', from: 50, to: 100 }], 100);
  assert.deepEqual(c.gaps, [{ from: 40, to: 50 }]);
  assert.equal(c.gapsOk, false);
  assert.deepEqual(c.overlaps, []);
});

test('零宽段不参与段序判定，否则「权重太小」会被误报成「段序不一致」', () => {
  const rollout = [{ variant: 'off', weight: 100 }, { variant: 'on', weight: 0.0001 }];
  const segs = allocateSlots(rollout, 100);
  assert.equal(segs[1].to - segs[1].from, 0, 'on 一个槽位都没拿到');
  const c = contiguityOf(rollout, 100);
  assert.deepEqual(c.declaredOrder, ['off'], '零宽段必须被过滤掉');
  assert.equal(c.orderOk, true);
  assert.equal(c.ok, true);
});

test('rangesOf 的四种非法区间逐个报 RolloutError', () => {
  assert.throws(() => rangesOf([{ variant: 'a', from: 0, to: 1.5 }], 100), RolloutError);
  assert.throws(() => rangesOf([{ variant: 'a', from: -1, to: 10 }], 100), RolloutError);
  assert.throws(() => rangesOf([{ variant: 'a', from: 50, to: 50 }], 100), RolloutError);
  assert.throws(() => rangesOf([{ variant: 'a', from: 0, to: 101 }], 100), RolloutError);
});

test('segmentsOf 按形式分派，weights 与 ranges 不互相污染', () => {
  assert.equal(segmentsOf([{ variant: 'a', weight: 100 }], 100)[0].to, 100);
  assert.equal(segmentsOf([{ variant: 'a', from: 10, to: 20 }], 100)[0].from, 10);
});

test('roundingDrift 只报非整数精确值', () => {
  assert.deepEqual(roundingDrift([{ variant: 'a', weight: 50 }], 100), []);
  const d = roundingDrift([{ variant: 'a', weight: 33.33 }], 1000);
  assert.equal(d.length, 1);
  assert.equal(d[0].exact, 333.3);
  assert.equal(d[0].actual, 333);
});

test('variantAtSlot 是分段查找，空档返回 null', () => {
  const rollout = [{ variant: 'a', weight: 50 }, { variant: 'b', weight: 50 }];
  assert.equal(variantAtSlot(rollout, 100, 0), 'a');
  assert.equal(variantAtSlot(rollout, 100, 49), 'a');
  assert.equal(variantAtSlot(rollout, 100, 50), 'b');
  assert.equal(variantAtSlot(rollout, 100, 99), 'b');
  assert.equal(variantAtSlot([{ variant: 'a', from: 0, to: 10 }], 100, 50), null);
});

test('resolveRamp 的 slots 数组长度就是 buckets，跑不出去', () => {
  const r = resolveRamp([{ variant: 'a', weight: 100 }], 50);
  assert.equal(r.slots.length, 50);
  assert.equal(r.runs.length, 1);
  assert.deepEqual(r.runs[0], { variant: 'a', from: 0, to: 50 });
});
