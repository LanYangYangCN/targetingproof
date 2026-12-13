// 渲染器只排版。这里要守住两件事：
// 1) 屏幕上出现的 finding 行数必须等于计数行里的数字（跨 flag 的发现曾经进了计数却没进正文）；
// 2) 未知规则号返回 null，而不是抛错或空串——CLI 靠这个区分「用法错误」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.mjs';
import { analyzeBundle } from '../src/analyze.mjs';
import { verdictOf, countsOf, exitOf } from '../src/verdict.mjs';
import { RULES } from '../src/rules.mjs';
import { renderCheck, renderJson, renderRules, renderExplain, renderResolve, domainLabel } from '../src/report.mjs';
import { resolveContext } from '../src/resolve.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = (n) => resolve(ROOT, 'examples', 'fixtures', n);
const load = (n) => parseConfig(readFileSync(fixturePath(n), 'utf8'), n);

function renderOf(name) {
  const result = analyzeBundle(load(name));
  const verdict = verdictOf(result.findings);
  const counts = countsOf(result.findings);
  const exitCode = exitOf(verdict);
  return { result, verdict, counts, exitCode, text: renderCheck({ result, verdict, counts, exitCode }) };
}

const SEV_LINE = /^\s+(critical|error|warn|info|undecidable)\s+TP\d{3}\s/;

test('renderCheck：正文里的 finding 行数必须等于计数行里的数字', () => {
  for (const name of ['flags-clean.json', 'flags-shadowed.json', 'flags-salt.json', 'flags-weights.json']) {
    const { result, text } = renderOf(name);
    const body = text.split('\n').filter((l) => SEV_LINE.test(l));
    assert.equal(
      body.length,
      result.findings.length,
      `${name}：计数说 ${result.findings.length} 个，正文只画了 ${body.length} 行——跨 flag 的发现最容易掉在这里`,
    );
    const m = text.match(/问题 (\d+) 个/);
    assert.ok(m, `${name}：找不到计数行`);
    assert.equal(Number(m[1]), result.findings.length);
  }
});

test('renderCheck：跨 flag 的 TP050 / TP051 真的出现在正文里', () => {
  const { text } = renderOf('flags-salt.json');
  assert.match(text, /TP050/);
  assert.match(text, /TP051/);
  assert.match(text, /问题 2 个/);
});

test('renderCheck：每个 flag 都有块头，域大小与桶数写在块头里', () => {
  const { text } = renderOf('flags-clean.json');
  assert.match(text, /flag checkout-v2/);
  assert.match(text, /域 country×plan = 9 个上下文/);
  assert.match(text, /桶 10000 · 变体 off, on · 默认 off · 规则 1 条/);
});

test('renderCheck：没有 default 时块头写「（无）」而不是 undefined', () => {
  const { text } = renderOf('flags-nodefault.json');
  assert.match(text, /默认 （无）/);
  assert.ok(!text.includes('undefined'));
});

test('renderJson：能被 JSON.parse，且 verdict / exitCode / counts 与输入一致', () => {
  const result = analyzeBundle(load('flags-shadowed.json'));
  const verdict = verdictOf(result.findings);
  const counts = countsOf(result.findings);
  const exitCode = exitOf(verdict);
  const payload = JSON.parse(renderJson({ result, verdict, counts, exitCode }));
  assert.equal(payload.verdict, 'violated');
  assert.equal(payload.exitCode, 1);
  assert.equal(payload.counts.error, 1);
  assert.equal(payload.findings.length, result.findings.length);
  assert.equal(payload.flags[0].flag, 'checkout-v2');
  assert.equal(payload.flags[0].rules, 4);
  assert.equal(payload.tool, 'targetingproof');
  for (const f of payload.findings) assert.match(f.code, /^TP\d{3}$/);
});

test('renderRules 列出全部规则，末行是条数', () => {
  const text = renderRules();
  for (const r of RULES) assert.ok(text.includes(r.code), `缺 ${r.code}`);
  assert.match(text, new RegExp(`${RULES.length} 条规则`));
});

test('renderExplain：已知返回全文，未知返回 null', () => {
  const t = renderExplain('TP010');
  assert.match(t, /TP010/);
  assert.match(t, /为什么/);
  assert.match(t, /怎么修/);
  assert.match(t, /规则引用了未声明的取值/);
  assert.equal(renderExplain('TP999'), null);
  assert.equal(renderExplain(''), null);
});

test('renderResolve 三种形态：斜坡 / 固定变体 / 默认', () => {
  const flag = load('flags-clean.json').flags[0];
  const ramp = renderResolve({ source: 'x', flagName: flag.flag, ctxLabel: 'country=US, plan=free', hit: resolveContext(flag, { country: 'US', plan: 'free' }) });
  assert.match(ramp, /命中 规则 ramp/);

  const noKey = renderResolve({ source: 'x', flagName: flag.flag, ctxLabel: 'a', hit: resolveContext(flag, { country: 'US', plan: 'free' }) });
  assert.match(noKey, /取决于桶位/);
  assert.match(noKey, /off 0\.\.8999 \/ on 9000\.\.9999/);

  const withKey = renderResolve({
    source: 'x',
    flagName: flag.flag,
    ctxLabel: 'a',
    hit: resolveContext(flag, { country: 'US', plan: 'free' }, { key: 'user-1' }),
  });
  assert.match(withKey, /桶位 6665\/10000/);
  assert.match(withKey, /变体 off（段 0\.\.8999）/);

  const shadowed = load('flags-shadowed.json').flags[0];
  const fixed = renderResolve({ source: 'x', flagName: 'f', ctxLabel: 'a', hit: resolveContext(shadowed, { country: 'CN', plan: 'internal' }) });
  assert.match(fixed, /命中 规则 internal（第 1 条）/);
  assert.match(fixed, /变体 beta/);

  const none = load('flags-nodefault.json').flags[0];
  const dft = renderResolve({ source: 'x', flagName: 'promo', ctxLabel: 'a', hit: resolveContext(none, { plan: 'free' }) });
  assert.match(dft, /命中 默认（没有规则匹配）/);
  assert.match(dft, /变体 （未定义）/);
});

test('domainLabel：无属性时给可读文案，不吐空串', () => {
  assert.equal(domainLabel({ names: [] }), '（无属性）');
  assert.equal(domainLabel({ names: ['a', 'b'] }), 'a×b');
});
