// resolve 是「报告说被遮蔽了，但我不信」时的对账入口。
// 它必须给出判定路径，而不是只给结论。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.mjs';
import { resolveContext } from '../src/resolve.mjs';
import { slotOf } from '../src/hash.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const load = (n) => parseConfig(readFileSync(resolve(ROOT, 'examples', 'fixtures', n), 'utf8'), n);

test('first-match：第一个匹配的规则胜出，后面的不算', () => {
  const flag = load('flags-shadowed.json').flags[0];
  const hit = resolveContext(flag, { country: 'CN', plan: 'internal' });
  assert.equal(hit.kind, 'rule');
  assert.equal(hit.rule.id, 'internal', 'internal 在 cn 前面，先匹配先赢');
  assert.equal(hit.variant, 'beta');
  assert.equal(hit.slot, null);
});

test('没有规则匹配时落到 default，variant 就是 default', () => {
  const flag = load('flags-clean.json').flags[0];
  const hit = resolveContext(flag, { country: 'CN', plan: 'pro' });
  assert.equal(hit.kind, 'rule');
  const promo = load('flags-nodefault.json').flags[0];
  const miss = resolveContext(promo, { plan: 'free' });
  assert.equal(miss.kind, 'default');
  assert.equal(miss.variant, null, '没有 default 时是 null，不是 undefined');
});

test('斜坡规则：不给 key 就只给段，不给结论', () => {
  const flag = load('flags-clean.json').flags[0];
  const hit = resolveContext(flag, { country: 'US', plan: 'free' });
  assert.equal(hit.rule.kind, 'rollout');
  assert.equal(hit.slot, null, '没有 key 就没有槽位——不猜');
  assert.equal(hit.variant, null);
  assert.deepEqual(hit.segments.map((s) => [s.variant, s.from, s.to]), [['off', 0, 9000], ['on', 9000, 10000]]);
});

test('斜坡规则：给了 key 就算出槽位与段，且与 slotOf 一致', () => {
  const flag = load('flags-clean.json').flags[0];
  const hit = resolveContext(flag, { country: 'US', plan: 'free' }, { key: 'user-1' });
  assert.equal(hit.slot, slotOf('checkout-v2', 'user-1', 10000));
  assert.equal(hit.slot, 6665);
  assert.equal(hit.segment.variant, 'off');
  assert.equal(hit.segment.from, 0);
  assert.equal(hit.segment.to, 9000);
  assert.equal(hit.variant, 'off');
});

test('上下文缺属性时不会误匹配该属性的规则', () => {
  const flag = load('flags-shadowed.json').flags[0];
  const hit = resolveContext(flag, { country: 'US' });
  assert.equal(hit.kind, 'default', 'plan 缺失时 plan 规则不该命中，country 也不匹配 cn');
  const cn = resolveContext(flag, { country: 'CN' });
  assert.equal(cn.rule.id, 'cn', 'country=CN 只命中 cn 这条，不因为 plan 缺失就整条跳过');
});

test('空 when 的规则匹配任何上下文，包括哨兵', () => {
  const flag = load('flags-clean.json').flags[0];
  const hit = resolveContext(flag, { country: '\u0000', plan: '\u0000' });
  assert.equal(hit.kind, 'rule');
  assert.equal(hit.rule.id, 'ramp');
});
