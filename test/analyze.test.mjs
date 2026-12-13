// 分析器是「结论」的产地，所以这里的断言都落到枚举值 / ruleId / 具体数字上，
// 而不是「有输出就算过」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.mjs';
import { analyzeBundle } from '../src/analyze.mjs';
import { verdictOf } from '../src/verdict.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = (n) => resolve(ROOT, 'examples', 'fixtures', n);
const runFixture = (n, opts) => analyzeBundle(parseConfig(readFileSync(fixturePath(n), 'utf8'), n), opts);
const runConfig = (obj) => analyzeBundle(parseConfig(JSON.stringify(obj), 'inline.json'));
const codesOf = (r) => r.findings.map((f) => f.code);

test('干净的配置：一条 finding 都没有，结论 proven', () => {
  const r = runFixture('flags-clean.json');
  assert.deepEqual(r.findings, []);
  assert.equal(verdictOf(r.findings), 'proven');
  assert.equal(r.flags[0].total, 9);
});

test('死规则：internal-again 被 internal 完全覆盖，覆盖者与上下文数都要对', () => {
  const r = runFixture('flags-shadowed.json');
  const dead = r.findings.find((f) => f.code === 'TP012');
  assert.ok(dead, '必须报出 TP012');
  assert.equal(dead.ruleId, 'internal-again');
  assert.equal(dead.severity, 'error');
  assert.deepEqual(dead.detail.coverers, ['internal']);
  assert.equal(dead.detail.matched, 3);
  assert.equal(dead.detail.total, 12);
});

test('部分遮蔽：cn 与 pro 各一条，抢走者分别指向 internal 与 cn', () => {
  const r = runFixture('flags-shadowed.json');
  const partial = r.findings.filter((f) => f.code === 'TP013');
  assert.deepEqual(partial.map((f) => f.ruleId), ['cn', 'pro']);
  assert.deepEqual(partial.map((f) => f.detail.stealer), ['internal', 'cn']);
  assert.equal(partial[0].severity, 'warn');
});

test('报告按因果序排：前提问题排在结构问题前面', () => {
  const r = runConfig({
    flag: 'f',
    attributes: { p: ['free', 'pro'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [
      { id: 'bad-weight', when: { p: ['pro'] }, rollout: [{ variant: 'off', weight: 100 }, { variant: 'on', weight: 0 }] },
      { id: 'undeclared', when: { p: ['gold'] }, variant: 'on' },
    ],
  });
  assert.equal(codesOf(r)[0], 'TP010', '最上游的是「前提被破坏」，不是权重非法');
});

// 铁律：证据不足不能落进「没问题」那一格。
// 一旦有 undecidable，覆盖率和变体可达性就不再是定理，只是「已看过的那部分」。
test('有 undecidable 时不下全域性结论：不报 TP040 / TP014 / TP024', () => {
  const r = runFixture('flags-undeclared.json');
  assert.equal(r.flags[0].undecidable, true);
  assert.ok(codesOf(r).includes('TP010'));
  assert.ok(!codesOf(r).includes('TP040'), '「落到默认值」在前提被破坏时不是定理');
  assert.ok(!codesOf(r).includes('TP014'), '「变体不可达」在前提被破坏时不是定理');
  assert.ok(!codesOf(r).includes('TP031'), '「没有默认变体」同理');
  assert.equal(verdictOf(r.findings), 'inconclusive');
});

test('斜坡不连续：交错报 split，缺口报 gaps，两个 flag 各说各的', () => {
  const r = runFixture('flags-interleaved.json');
  const t = r.findings.filter((f) => f.code === 'TP022');
  assert.equal(t.length, 2);
  assert.equal(t[0].flag, 'pricing-v3');
  assert.deepEqual(t[0].detail.split, ['on', 'off']);
  assert.deepEqual(t[0].detail.gaps, []);
  assert.equal(t[1].flag, 'search-v2');
  assert.deepEqual(t[1].detail.gaps, [{ from: 40, to: 50 }]);
  assert.equal(t[1].severity, 'critical');
});

// 回归测试：TP020 曾经把权重缺口当成槽位缺口写进屏幕（99.99 在 1000 桶下写成 0.01% 槽位），
// 差 10 倍。数字对不上，读者一核对就不信整份报告。
test('TP020 报的是槽位数，不是把权重缺口当槽位缺口', () => {
  const r = runFixture('flags-weights.json');
  const t20 = r.findings.find((f) => f.code === 'TP020');
  assert.equal(t20.detail.sum, 99.99);
  assert.equal(t20.detail.underflow, 1);
  assert.match(t20.lines[0], /1\/1000 个槽位没有归属/);
  assert.doesNotMatch(t20.lines[0], /0\.01%/, '把权重缺口写成槽位百分比会差 10 倍');
});

test('权重和不是 100 时不再单独报 TP022 的缺口（同一个根因不报两条）', () => {
  const r = runFixture('flags-weights.json');
  assert.ok(!codesOf(r).includes('TP022'), '缺口是 TP020 的症状，重复报会让人以为有两个问题');
});

test('权重和超过 100：报落在桶范围之外的槽位数', () => {
  const r = runConfig({
    flag: 'f',
    buckets: 100,
    attributes: { p: ['1'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [{ id: 'r', when: {}, rollout: [{ variant: 'off', weight: 60 }, { variant: 'on', weight: 60 }] }],
  });
  const t20 = r.findings.find((f) => f.code === 'TP020');
  assert.equal(t20.detail.overflow, 20);
  assert.equal(t20.detail.underflow, 0);
  assert.match(t20.lines[0], /20 个槽位落在 100 桶之外/);
});

test('TP030 同时覆盖三种位置：default / variant 规则 / rollout 段', () => {
  const r = runConfig({
    flag: 'f',
    attributes: { a: ['1'] },
    variants: ['off', 'on'],
    default: 'ghost',
    rules: [
      { id: 'v', when: { a: ['1'] }, variant: 'ghost2' },
      { id: 'r', when: { a: ['1'] }, rollout: [{ variant: 'ghost3', weight: 100 }] },
    ],
  });
  const t30 = r.findings.filter((f) => f.code === 'TP030');
  assert.deepEqual(t30.map((f) => f.detail.where), ['default', 'rule', 'rollout']);
  assert.ok(t30.every((f) => f.severity === 'critical'));
});

test('TP031 与 TP040 是互斥的两条：有 default 报 info，没有 default 报 error', () => {
  const withDefault = runFixture('flags-variant.json');
  assert.ok(codesOf(withDefault).includes('TP040'));
  assert.ok(!codesOf(withDefault).includes('TP031'));
  const noDefault = runFixture('flags-nodefault.json');
  assert.ok(codesOf(noDefault).includes('TP031'));
  assert.ok(!codesOf(noDefault).includes('TP040'));
});

test('TP024 斜坡实际占比：声明 90% 挂在一条规则后面只剩 60%', () => {
  const r = runConfig({
    flag: 'f',
    attributes: { p: ['free', 'pro'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [
      { id: 'pro', when: { p: ['pro'] }, variant: 'on' },
      { id: 'ramp', when: {}, rollout: [{ variant: 'off', weight: 90 }, { variant: 'on', weight: 10 }] },
    ],
  });
  const t = r.findings.find((f) => f.code === 'TP024');
  assert.ok(t, '必须报出 TP024');
  assert.equal(t.detail.total, 3);
  assert.equal(t.detail.fresh, 2);
  assert.match(t.lines[0], /off 声明 90%，实际 60%/);
  assert.equal(t.severity, 'info');
});

// TP060 是一条统计规则。用本项目自己的 murmur3 永远测不出不均匀，
// 所以必须留 probe 注入点——否则它就是一条永不触发的规则。
test('TP060：真实哈希不触发，注入退化哈希后必须触发', () => {
  const clean = runFixture('flags-clean.json', { uniformity: 5000 });
  assert.ok(!codesOf(clean).includes('TP060'), '自家哈希都过不了，就没有资格检查别人');

  const degenerate = runFixture('flags-clean.json', { uniformity: 5000, probe: () => 0 });
  const t60 = degenerate.findings.find((f) => f.code === 'TP060');
  assert.ok(t60, 'TP060 必须能被证伪，否则它是一条永不触发的规则');
  assert.equal(t60.severity, 'warn');
  assert.equal(t60.detail.k, 100);
  assert.equal(t60.detail.n, 5000);
  assert.match(t60.headline, /统计判定/);
});

test('TP060 默认不跑：不传 uniformity 就没有这一条', () => {
  const r = runFixture('flags-clean.json');
  assert.ok(!codesOf(r).includes('TP060'));
});

test('跨 flag：共用盐 + 互斥组重叠，两条都出，且挂在同一个 flag 块里', () => {
  const r = runFixture('flags-salt.json');
  assert.deepEqual(codesOf(r), ['TP050', 'TP051']);
  assert.ok(r.findings.every((f) => f.flagIndex === 0), '跨 flag 发现必须有归属的 flag 块，否则正文会空着');
});

test('TP051 的两种坏法分开报：盐不一致 vs 槽位重叠', () => {
  const mk = (flag, salt) => ({
    flag,
    salt,
    buckets: 100,
    attributes: { p: ['1'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [{ id: 'r', when: {}, rollout: [{ variant: 'off', weight: 100 }] }],
  });
  const r = runConfig({ flags: [mk('a', 's1'), mk('b', 's2')], layers: [{ name: 'L', flags: ['a', 'b'] }] });
  const t = r.findings.filter((f) => f.code === 'TP051');
  assert.equal(t.length, 1);
  assert.equal(t[0].detail.kind, 'salt-mismatch');
  assert.match(t[0].headline, /盐不一致/);
});

test('互斥组内槽位不相交时不报 TP051（即使共用同一个盐）', () => {
  // a 的 on 段是 0..9，b 把 on 段推到 10..19：同一槽位空间里切成两段，互斥成立。
  const a = {
    flag: 'a',
    salt: 'shared',
    buckets: 100,
    attributes: { p: ['1'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [{ id: 'r', when: {}, rollout: [{ variant: 'on', weight: 10 }, { variant: 'off', weight: 90 }] }],
  };
  const b = {
    flag: 'b',
    salt: 'shared',
    buckets: 100,
    attributes: { p: ['1'] },
    variants: ['off', 'on'],
    default: 'off',
    // off 10 + on 10 + off 80：on 落在 10..19，与 a 的 0..9 不相交
    rules: [
      {
        id: 'r',
        when: {},
        rollout: [{ variant: 'off', weight: 10 }, { variant: 'on', weight: 10 }, { variant: 'off', weight: 80 }],
      },
    ],
  };
  const r = runConfig({ flags: [a, b], layers: [{ name: 'L', flags: ['a', 'b'] }] });
  assert.ok(!codesOf(r).includes('TP051'), '两段不相交，互斥承诺成立');
  assert.ok(codesOf(r).includes('TP022'), 'b 的 off 被切成两段，这条该报——它和 TP051 是两件事');
});

test('TP021 权重非法与 TP014 变体不可达一起出现，根因在前', () => {
  const r = runFixture('flags-weight-zero.json');
  const codes = codesOf(r);
  assert.deepEqual(codes, ['TP021', 'TP014']);
  assert.equal(r.findings[0].detail.variant, 'on');
});

test('TP032：规则引用了未声明的属性 → 不可判定，且不下全域结论', () => {
  const r = runConfig({
    flag: 'f',
    attributes: { plan: ['free'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [{ id: 'region', when: { region: ['CN'] }, variant: 'on' }],
  });
  const t = r.findings.find((f) => f.code === 'TP032');
  assert.ok(t, '必须报出 TP032');
  assert.equal(t.severity, 'undecidable');
  assert.deepEqual(t.detail.attrs, ['region']);
  assert.equal(r.flags[0].undecidable, true);
  assert.ok(!codesOf(r).includes('TP014'), '前提被破坏后不下全域结论');
  assert.equal(verdictOf(r.findings), 'inconclusive');
});

test('TP011：取值数组为空 → 条件对任何上下文都不成立，且和「被遮蔽」是两件事', () => {
  const r = runConfig({
    flag: 'f',
    attributes: { plan: ['free'] },
    variants: ['off', 'on'],
    default: 'off',
    rules: [{ id: 'empty', when: { plan: [] }, variant: 'on' }],
  });
  const t = r.findings.find((f) => f.code === 'TP011');
  assert.ok(t, '必须报出 TP011');
  assert.equal(t.severity, 'error');
  assert.deepEqual(t.detail.attrs, ['plan']);
  assert.match(t.lines[0], /when\.plan 是空数组/);
  assert.equal(verdictOf(r.findings), 'violated');
});

test('TP023：取整偏差逐变体报，数值与权重对得上', () => {
  const r = runFixture('flags-weights.json');
  const t = r.findings.filter((f) => f.code === 'TP023');
  assert.deepEqual(t.map((f) => f.detail.variant), ['off', 'on', 'beta']);
  assert.ok(t.every((f) => f.detail.exact === 333.3 && f.detail.actual === 333));
  assert.ok(t.every((f) => f.severity === 'warn'));
});
