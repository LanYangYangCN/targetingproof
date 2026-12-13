// 规则表是「结论词表」的唯一来源，所以它自己必须先被锁住：
// 编号唯一、severity 来自词表、因果序单调、退出码四个结论四个码。
import test from 'node:test';
import assert from 'node:assert/strict';
import { RULES, SEVERITIES, VERDICTS, EXIT_CODES, EXIT, ruleOf } from '../src/rules.mjs';

test('规则表：17 条，编号唯一且符合 TPnnn', () => {
  assert.equal(RULES.length, 17);
  const codes = RULES.map((r) => r.code);
  assert.equal(new Set(codes).size, codes.length, '规则编号必须唯一');
  for (const c of codes) assert.match(c, /^TP\d{3}$/);
});

test('severity 必须来自词表，且五档都被用到', () => {
  for (const r of RULES) {
    assert.ok(SEVERITIES.includes(r.severity), `${r.code} 的 severity ${r.severity} 不在词表里`);
  }
  const used = new Set(RULES.map((r) => r.severity));
  for (const s of SEVERITIES) {
    assert.ok(used.has(s), `severity ${s} 没有任何规则用到——词表里的空档会让人以为这一类问题被检查过`);
  }
});

test('causeOrder 是因果序：单调不减，报告的第一条永远是最上游问题', () => {
  let prev = -Infinity;
  let prevCode = '（起点）';
  for (const r of RULES) {
    assert.ok(Number.isInteger(r.causeOrder), `${r.code} 的 causeOrder 必须是整数`);
    assert.ok(
      r.causeOrder >= prev,
      `${r.code} 的 causeOrder ${r.causeOrder} 小于 ${prevCode} 的 ${prev}——排序会把下游症状排到上游前提前面`,
    );
    prev = r.causeOrder;
    prevCode = r.code;
  }
});

test('每条规则的 title / why / fix 都非空', () => {
  for (const r of RULES) {
    for (const k of ['title', 'why', 'fix']) {
      assert.equal(typeof r[k], 'string', `${r.code}.${k} 必须是字符串`);
      assert.ok(r[k].length > 0, `${r.code}.${k} 不能为空`);
    }
  }
});

test('退出码：四个结论四个码，互不重复且铺满 0..3', () => {
  const vals = Object.values(EXIT_CODES);
  assert.equal(vals.length, 4);
  assert.equal(new Set(vals).size, 4, '两个结论共用一个退出码，读日志的人只能猜');
  assert.deepEqual([...vals].sort((a, b) => a - b), [0, 1, 2, 3]);
});

// 这条是回归测试：EXIT_CODES 的键曾经写成常量名（"PROVEN"）而不是结论的值（"proven"），
// 于是 exitOf 恒返回 undefined，所有夹具一跑就崩在 RangeError 上。
//
// 注意断言必须落到**具体数字**上：早先写的是 assert.equal(EXIT_CODES[value], EXIT[name])，
// 键写错时两边一起变成 undefined，断言仍然通过——比较两个同源表达式，验的不是同一件事。
const EXPECTED_EXIT = { PROVEN: 0, VIOLATED: 1, USAGE: 2, INCONCLUSIVE: 3 };

test('EXIT_CODES 的键是结论的**值**，不是常量名', () => {
  for (const [name, code] of Object.entries(EXPECTED_EXIT)) {
    const value = VERDICTS[name];
    assert.equal(typeof value, 'string', `VERDICTS.${name} 必须是字符串`);
    assert.equal(
      EXIT_CODES[value],
      code,
      `EXIT_CODES[${JSON.stringify(value)}] 取不到——键写成了常量名 ${name}`,
    );
    assert.equal(EXIT[name], code, `EXIT.${name} 与 EXIT_CODES 不同源`);
  }
});

test('ruleOf：命中返回规则，未命中返回 null（不是 undefined）', () => {
  assert.equal(ruleOf('TP010').code, 'TP010');
  assert.equal(ruleOf('tp010'), null);
  assert.equal(ruleOf('TP999'), null);
});
