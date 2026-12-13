// 结论判定只有三条规则，但每一条都直接决定 CI 是红是绿。
// 最关键的一条：证据不足不能落进「没问题」那一格。
import test from 'node:test';
import assert from 'node:assert/strict';
import { verdictOf, countsOf, exitOf, FAILING } from '../src/verdict.mjs';
import { VERDICTS, EXIT_CODES } from '../src/rules.mjs';

const f = (severity) => ({ severity, code: 'TP000', headline: '', lines: [] });

test('空 findings 是 proven', () => {
  assert.equal(verdictOf([]), VERDICTS.PROVEN);
});

test('只有 info 也是 proven：info 是「你应该知道」，不是「你错了」', () => {
  assert.equal(verdictOf([f('info'), f('info')]), VERDICTS.PROVEN);
});

test('warn / error / critical 都判 violated', () => {
  for (const s of FAILING) {
    assert.equal(verdictOf([f(s)]), VERDICTS.VIOLATED, `${s} 必须让结论变成 violated`);
  }
});

test('有 undecidable 时结论是 inconclusive，哪怕同时有 critical', () => {
  assert.equal(verdictOf([f('undecidable')]), VERDICTS.INCONCLUSIVE);
  assert.equal(
    verdictOf([f('critical'), f('undecidable')]),
    VERDICTS.INCONCLUSIVE,
    '证据不足不能落进「没问题」那一格，也不能被 critical 盖过去——它说的是「这次没证明完」',
  );
});

test('countsOf 按 severity 分桶，五档都要在', () => {
  assert.deepEqual(countsOf([f('critical'), f('warn'), f('warn'), f('info')]), {
    critical: 1,
    error: 0,
    warn: 2,
    info: 1,
    undecidable: 0,
  });
});

test('exitOf 把四个结论映到四个码', () => {
  assert.equal(exitOf(VERDICTS.PROVEN), 0);
  assert.equal(exitOf(VERDICTS.VIOLATED), 1);
  assert.equal(exitOf(VERDICTS.USAGE), 2);
  assert.equal(exitOf(VERDICTS.INCONCLUSIVE), 3);
});

test('exitOf 遇到未知结论抛 RangeError，不静默返回 undefined', () => {
  assert.throws(() => exitOf('ok'), RangeError);
  assert.throws(() => exitOf(undefined), RangeError);
});

test('EXIT_CODES 覆盖全部结论，一个不漏', () => {
  for (const v of Object.values(VERDICTS)) {
    assert.notEqual(EXIT_CODES[v], undefined, `结论 ${v} 没有退出码`);
  }
});
