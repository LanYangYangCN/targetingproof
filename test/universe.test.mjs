// 域是整个项目证明力的来源，所以这里每个断言都在守一件事：
// 域必须是**封闭**的（每个属性都有 OTHER 这一格），且枚举顺序确定。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OTHER,
  OTHER_LABEL,
  labelOf,
  buildDomain,
  enumerateDomain,
  domainContexts,
  formatContext,
  DomainError,
  DomainTooLarge,
} from '../src/universe.mjs';

test('空 attributes：域只有 1 个上下文，就是空上下文', () => {
  const d = buildDomain(undefined);
  assert.deepEqual(d.names, []);
  assert.equal(d.size, 1);
  assert.equal(domainContexts(d).length, 1);
  assert.equal(formatContext({}, d), '（空上下文）');
});

test('每个属性追加哨兵 OTHER，域大小是 (n_i + 1) 的乘积', () => {
  const d = buildDomain({ country: ['CN', 'US'], plan: ['free', 'pro'] });
  assert.deepEqual(d.names, ['country', 'plan'], '属性名必须排序，witness 才可复现');
  assert.deepEqual(d.values.country, ['CN', 'US', OTHER]);
  assert.equal(d.size, 9);
  assert.equal(domainContexts(d).length, 9);
});

test('属性声明空数组时，域里仍有 OTHER 那一格', () => {
  const d = buildDomain({ a: [] });
  assert.equal(d.size, 1);
  assert.deepEqual(d.values.a, [OTHER]);
});

test('枚举顺序确定：第一个属性在最外层', () => {
  const d = buildDomain({ country: ['CN', 'US'], plan: ['free', 'pro'] });
  const ctxs = enumerateDomain(d);
  assert.deepEqual(ctxs[0], { country: 'CN', plan: 'free' });
  assert.deepEqual(ctxs[1], { country: 'CN', plan: 'pro' });
  assert.deepEqual(ctxs[2], { country: 'CN', plan: OTHER });
  assert.deepEqual(ctxs[8], { country: OTHER, plan: OTHER });
});

test('域太大时抛 DomainTooLarge，绝不退化成抽样', () => {
  const attrs = {};
  for (let i = 0; i < 2; i += 1) attrs[`a${i}`] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
  const d = buildDomain(attrs);
  assert.equal(d.size, 121);
  assert.throws(
    () => domainContexts(d, { limit: 120 }),
    (e) => e instanceof DomainTooLarge && e.size === 121 && e.limit === 120,
  );
  assert.equal(domainContexts(d, { limit: 121 }).length, 121);
});

test('attributes 的非法形状逐个报 DomainError', () => {
  assert.throws(() => buildDomain({ a: 'x' }), DomainError);
  assert.throws(() => buildDomain({ a: [''] }), DomainError);
  assert.throws(() => buildDomain({ a: ['x', 'x'] }), DomainError);
  assert.throws(() => buildDomain({ a: [OTHER] }), DomainError);
  assert.throws(() => buildDomain({ a: [1] }), DomainError);
  assert.throws(() => buildDomain([]), DomainError);
});

test('formatContext 用 labelOf 把哨兵显示成 <other>，不泄漏 \\u0000', () => {
  const d = buildDomain({ plan: ['free'] });
  assert.equal(formatContext({ plan: 'free' }, d), 'plan=free');
  assert.equal(formatContext({ plan: OTHER }, d), 'plan=<other>');
  assert.equal(labelOf(OTHER), OTHER_LABEL);
  assert.equal(labelOf('free'), 'free');
  assert.ok(!formatContext({ plan: OTHER }, d).includes(OTHER));
});
