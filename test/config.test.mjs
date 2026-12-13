// 配置层的第一原则是**不静默忽略**：不认识的字段一律报错。
// 忽略的代价是「你以为被检查了」——例如把 rollout 写成 rollouts，
// 工具会安静地把它当成一条没有变体的规则，然后报一堆下游症状。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, normalizeConfig, DEFAULT_BUCKETS, ConfigError } from '../src/config.mjs';

const oneFlag = (extra = {}) => ({
  flag: 'f',
  attributes: { a: ['1'] },
  variants: ['off', 'on'],
  default: 'off',
  rules: [{ id: 'r', when: {}, variant: 'on' }],
  ...extra,
});

const parse = (obj) => parseConfig(JSON.stringify(obj), 'x.json');

test('parseConfig：缺省 salt 等于 flag 名，缺省 buckets 是 10000', () => {
  const b = parse(oneFlag());
  assert.equal(b.flags[0].salt, 'f');
  assert.equal(b.flags[0].buckets, DEFAULT_BUCKETS);
  assert.equal(b.flags[0].rules[0].index, 0);
  assert.equal(b.flags[0].rules[0].kind, 'variant');
  assert.equal(b.source, 'x.json');
});

test('单 flag 与 bundle 两种顶层形状都认', () => {
  assert.equal(parse(oneFlag()).flags.length, 1);
  const bundle = parse({ flags: [oneFlag(), oneFlag({ flag: 'g' })], layers: [{ name: 'L', flags: ['f', 'g'] }] });
  assert.equal(bundle.flags.length, 2);
  assert.equal(bundle.layers[0].name, 'L');
});

test('不认识的字段一律报错，不静默忽略', () => {
  assert.throws(() => parse(oneFlag({ rollouts: [] })), /flag 里有不认识的字段 rollouts/);
  assert.throws(() => parse({ flags: [oneFlag()], extra: 1 }), /bundle 里有不认识的字段 extra/);
  assert.throws(
    () => parse(oneFlag({ rules: [{ id: 'r', when: {}, variant: 'on', rollouts: [] }] })),
    /f\.rules\[0\] 有不认识的字段 rollouts/,
  );
});

test('规则必须且只能有 variant 或 rollout 之一', () => {
  assert.throws(() => parse(oneFlag({ rules: [{ when: {} }] })), /必须且只能有 variant 或 rollout 之一/);
  assert.throws(
    () => parse(oneFlag({ rules: [{ when: {}, variant: 'on', rollout: [{ variant: 'on', weight: 100 }] }] })),
    /必须且只能有 variant 或 rollout 之一/,
  );
});

test('flag 名重复 / layers 引用不存在的 flag / layers 少于两个成员', () => {
  assert.throws(() => parse({ flags: [oneFlag(), oneFlag()] }), /flag 名重复：f/);
  assert.throws(
    () => parse({ flags: [oneFlag()], layers: [{ name: 'L', flags: ['f', 'nope'] }] }),
    /引用了不存在的 flag：nope/,
  );
  assert.throws(() => parse({ flags: [oneFlag()], layers: [{ name: 'L', flags: ['f'] }] }), /至少要有两个 flag/);
  assert.throws(() => parse({ flags: [oneFlag()], layers: [{ flags: ['f', 'f'] }] }), /name 必须是非空字符串/);
});

test('buckets 必须 >= 2，variants 必须非空且不重复', () => {
  assert.throws(() => parse(oneFlag({ buckets: 1 })), /buckets 必须是 >= 2 的整数/);
  assert.throws(() => parse(oneFlag({ buckets: 2.5 })), /buckets 必须是 >= 2 的整数/);
  assert.throws(() => parse(oneFlag({ variants: [] })), /variants 必须是非空数组/);
  assert.throws(() => parse(oneFlag({ variants: ['on', 'on'] })), /variants 里 on 重复/);
  assert.throws(() => parse(oneFlag({ variants: ['on', ''] })), /非字符串或空字符串/);
});

test('salt / default / flag 的类型检查', () => {
  assert.throws(() => parse(oneFlag({ salt: '' })), /salt 必须是非空字符串/);
  assert.throws(() => parse(oneFlag({ default: 1 })), /default 必须是字符串/);
  assert.throws(() => parse(oneFlag({ flag: '' })), /flag 必须是非空字符串/);
});

test('rollout 里 weight 与 from/to 混用会报错', () => {
  assert.throws(
    () => parse(oneFlag({ rules: [{ id: 'r', when: {}, rollout: [{ variant: 'on', weight: 100, from: 0, to: 10 }] }] })),
    /不能同时出现 weight 和 from\/to/,
  );
});

test('非法 JSON 报 ConfigError 并带上来源名', () => {
  assert.throws(() => parseConfig('{', 'my.json'), /my\.json 不是合法 JSON/);
  assert.throws(() => parseConfig('[]', 'my.json'), /顶层必须是对象/);
});

test('normalizeConfig 可以直接吃对象，不经过 JSON', () => {
  const b = normalizeConfig(oneFlag(), 'direct');
  assert.equal(b.source, 'direct');
  assert.equal(b.flags[0].flag, 'f');
});

test('至少要有一个 flag', () => {
  assert.throws(() => parse({ flags: [] }), /至少要有一个 flag/);
});

test('when 的形状错误会被包装成 ConfigError，并指出是第几条规则', () => {
  assert.throws(
    () => parse(oneFlag({ rules: [{ id: 'r', when: { a: 'x' }, variant: 'on' }] })),
    /f\.rules\[0\]\.when：when\.a 必须是 "\*" 或字符串数组/,
  );
});
