#!/usr/bin/env node
// 端到端演示：不用测试框架，直接跑真配置、真分析、真渲染。
//
// 每个断言都断言到「结论正确」（具体 ruleId / verdict / 屏幕上那一行），
// 而不是「能跑通」。能跑通只说明没抛异常，不说明结论对。
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.mjs';
import { analyzeBundle } from '../src/analyze.mjs';
import { verdictOf, countsOf, exitOf } from '../src/verdict.mjs';
import { renderCheck } from '../src/report.mjs';
import { resolveContext } from '../src/resolve.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0;

function ok(cond, msg) {
  assertions += 1;
  if (!cond) throw new Error(`断言失败：${msg}`);
  process.stdout.write(`  ✓ ${msg}\n`);
}

function inspect(name) {
  const source = `examples/fixtures/${name}`;
  const result = analyzeBundle(parseConfig(readFileSync(resolve(ROOT, source), 'utf8'), source));
  const verdict = verdictOf(result.findings);
  const counts = countsOf(result.findings);
  const exitCode = exitOf(verdict);
  return { result, verdict, counts, exitCode, text: renderCheck({ result, verdict, counts, exitCode }) };
}

const head = (s) => s.split('\n').slice(0, 1)[0];

process.stdout.write('targetingproof demo\n\n');

// ---- 1. 看起来正常、其实有一条永远跑不到的规则 ----
process.stdout.write('1) 4 条规则看起来都有用，但第 4 条一条流量也拿不到\n');
{
  const { result, verdict, text } = inspect('flags-shadowed.json');
  ok(verdict === 'violated', '判定是 violated');
  ok(result.findings[0].code === 'TP012', '第一条 finding 是 TP012 死规则（最上游的问题排最前）');
  ok(result.findings[0].ruleId === 'internal-again', '被点名的规则是 internal-again');
  ok(/被 internal 完全覆盖（3\/12 个上下文）/.test(text), '屏幕上写出了覆盖者与上下文数');
  ok(result.flags[0].total === 12, '域是 country×plan = 12 个上下文（不是抽样）');
}

// ---- 2. 交错分配：配置层面就能表达「按 slot % 2 分组」这种坏法 ----
process.stdout.write('\n2) 斜坡被交错分配，调高流量时老用户会被重新洗牌\n');
{
  const { result, verdict, text } = inspect('flags-interleaved.json');
  ok(verdict === 'violated', '判定是 violated');
  const tp022 = result.findings.filter((f) => f.code === 'TP022');
  ok(tp022.length === 2, '两个 flag 各报一条 TP022');
  ok(tp022[0].detail.split.join(',') === 'on,off', '第一个 flag 的坏法是「被切成多段」');
  ok(tp022[1].detail.gaps.length === 1 && tp022[1].detail.gaps[0].from === 40, '第二个 flag 的坏法是「40..49 没有归属」');
  ok(/槽位没有归属：40\.\.49/.test(text), '屏幕上写出了具体的空档区间');
}

// ---- 3. 证据不足时不给结论 ----
process.stdout.write('\n3) 规则里写了一个没声明的取值：不给结论，也不说「没问题」\n');
{
  const { result, verdict, exitCode, text } = inspect('flags-undeclared.json');
  ok(verdict === 'inconclusive', '判定是 inconclusive（不是 proven）');
  ok(exitCode === 3, '退出码是 3，与「发现问题」的 1 分开');
  ok(result.flags[0].undecidable === true, '这条 flag 被标成不可判定');
  ok(!result.findings.some((f) => f.code === 'TP040'), '前提被破坏后不再下「落到默认值」这种全域结论');
  ok(/无法判断是死条件还是声明漏了值/.test(text), '屏幕上说清了为什么不下结论');
}

// ---- 4. 干净的配置必须真的干净 ----
process.stdout.write('\n4) 干净的配置：一条 finding 都没有\n');
{
  const { result, verdict, exitCode } = inspect('flags-clean.json');
  ok(verdict === 'proven', '判定是 proven');
  ok(exitCode === 0, '退出码是 0');
  ok(result.findings.length === 0, 'findings 是空数组');
}

// ---- 5. 单点解析：报告说被遮蔽了，可以自己核一遍 ----
process.stdout.write('\n5) 单点解析：同一个 key 落哪一格、命中哪条规则，可以自己核\n');
{
  const flag = parseConfig(readFileSync(resolve(ROOT, 'examples/fixtures/flags-clean.json'), 'utf8'), 'x').flags[0];
  const hit = resolveContext(flag, { country: 'CN', plan: 'pro' }, { key: 'user-1' });
  ok(hit.rule.id === 'ramp', '命中的是 ramp 这条规则');
  ok(hit.slot === 6665, 'user-1 落在 6665 号槽位');
  ok(hit.segment.variant === 'off', '6665 落在 off 段（0..8999）');
}

process.stdout.write(`\n${assertions} 条断言全部通过\n`);
