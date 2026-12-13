#!/usr/bin/env node
// 变异测试：证明「测试全绿」不是空话。
//
// 三条纪律：
//   1. 先断言基线全绿。预存失败会让每个变异都被算成「抓住了」——那是最容易骗过自己的一种绿。
//   2. 每个变异必须**红在预期的那一行**。只断言「有失败」分不清「抓住了我造的变异」和
//      「因为别的原因红了」——而后者在变异存活时也会让人误以为抓住了。
//   3. 变异存活时补断言，不删变异。存活说明测试的形状没覆盖公式的形状。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = resolve(ROOT, 'src');

/** 每个变异：改哪、怎么改、应该被哪条用例抓住。 */
const MUTATIONS = [
  {
    name: 'hash: 槽位取模少一',
    file: 'hash.mjs',
    from: 'murmur3_32(String(key), seed) % buckets;',
    to: 'murmur3_32(String(key), seed) % Math.max(1, buckets - 1);',
    expect: 'slotOf 是纯函数',
  },
  {
    name: 'rollout: floor 换回 round（缺口被吃掉）',
    file: 'rollout.mjs',
    from: 'const to = Math.floor((cum / 100) * buckets);',
    to: 'const to = Math.round((cum / 100) * buckets);',
    expect: '权重和 99.99 时缺口真的存在',
  },
  {
    name: 'rollout: 零宽段不再过滤',
    file: 'rollout.mjs',
    from: '.filter((s) => s.to > s.from)',
    to: '.filter(() => true)',
    expect: '零宽段不参与段序判定',
  },
  {
    name: 'verdict: 证据不足落进「没问题」',
    file: 'verdict.mjs',
    from: "if (findings.some((f) => f.severity === 'undecidable')) return VERDICTS.INCONCLUSIVE;",
    to: 'if (false) return VERDICTS.INCONCLUSIVE;',
    expect: '有 undecidable 时结论是 inconclusive',
  },
  {
    name: 'rules: EXIT_CODES 的键写回常量名',
    file: 'rules.mjs',
    from: '  [VERDICTS.PROVEN]: 0,',
    to: '  PROVEN: 0,',
    expect: 'EXIT_CODES 的键',
  },
  {
    name: 'analyze: 前提被破坏时仍然下全域结论',
    file: 'analyze.mjs',
    from: '  if (!undecidable) {\n    const producible = new Set();',
    to: '  if (true) {\n    const producible = new Set();',
    expect: '有 undecidable 时不下全域性结论',
  },
  {
    name: 'analyze: TP020 把权重缺口写成槽位百分比',
    file: 'analyze.mjs',
    from: '`权重和差 ${delta.toFixed(2)} 个百分点，${underflow}/${flag.buckets} 个槽位没有归属`',
    to: '`尾部 ${pct(delta / 100)} 的槽位没有归属`',
    expect: 'TP020 报的是槽位数',
  },
  {
    name: 'report: 正文只认单个 flag 的 findings（跨 flag 发现消失）',
    file: 'report.mjs',
    from: '    for (const f of result.findings) {\n      if (f.flagIndex !== i) continue;',
    to: '    for (const f of r.findings) {\n      if (f.flagIndex !== i) continue;',
    expect: '正文里的 finding 行数必须等于计数行里的数字',
  },
  {
    name: 'when: 取值列表也匹配 <other>',
    file: 'when.mjs',
    from: '    if (!values.includes(ctx[attr])) return false;',
    to: '    if (values !== \'*\' && !values.includes(ctx[attr]) && ctx[attr] !== OTHER) return false;',
    expect: '匹配语义',
  },
  {
    name: 'universe: 不追加 OTHER 哨兵（域不再封闭）',
    file: 'universe.mjs',
    from: '    values[name] = [...list, OTHER];',
    to: '    values[name] = [...list];',
    expect: '每个属性追加哨兵 OTHER',
  },
];

function testRun() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test'], { cwd: ROOT, encoding: 'utf8', env, timeout: 300_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const tests = Number((out.match(/^# tests (\d+)$/m) ?? [])[1] ?? -1);
  return { status: r.status, out, failed, tests };
}

// ---- 0. 基线必须先全绿 ----
const base = testRun();
if (base.status !== 0 || base.failed.length > 0) {
  process.stdout.write(`基线不是全绿（${base.failed.length} 条失败），变异测试没有意义：\n`);
  for (const n of base.failed.slice(0, 10)) process.stdout.write(`  ✗ ${n}\n`);
  process.exitCode = 3;
} else {
  process.stdout.write(`targetingproof · mutate\n\n基线：${base.tests} 个用例全绿\n\n`);
  runAll();
}

function runAll() {
  const problems = [];
  const lines = [];
  const cache = new Map();

  for (const m of MUTATIONS) {
    const path = resolve(SRC, m.file);
    if (!cache.has(path)) cache.set(path, readFileSync(path, 'utf8'));
    const original = cache.get(path);

    const hits = original.split(m.from).length - 1;
    if (hits !== 1) {
      problems.push(`${m.name}：注入点出现 ${hits} 次（必须恰好 1 次），变异本身无效`);
      lines.push(`? ${m.name}  —— 注入点无效`);
      continue;
    }

    writeFileSync(path, original.replace(m.from, m.to), 'utf8');
    let r;
    try {
      r = testRun();
    } finally {
      writeFileSync(path, original, 'utf8');
    }

    if (r.failed.length === 0) {
      problems.push(`${m.name}：变异存活（${r.tests} 个用例全绿）——测试的形状没覆盖公式的形状`);
      lines.push(`✗ ${m.name}  —— 存活`);
      continue;
    }
    const caught = r.failed.some((n) => n.includes(m.expect));
    if (!caught) {
      problems.push(
        `${m.name}：红了，但不是红在预期那条用例（期望含「${m.expect}」，实际失败：${r.failed.slice(0, 3).join(' / ')}）`,
      );
      lines.push(`✗ ${m.name}  —— 红在别处`);
      continue;
    }
    lines.push(`✓ ${m.name}  —— 被「${m.expect}」抓住（${r.failed.length} 条红）`);
  }

  // 复原之后必须回到全绿：否则上面的「抓住」可能只是因为文件没恢复好。
  const back = testRun();
  if (back.status !== 0 || back.failed.length > 0) {
    problems.push(`复原后不是全绿（${back.failed.length} 条失败）——有变异没被正确还原`);
  }

  process.stdout.write(`${lines.join('\n')}\n\n`);
  for (const p of problems) process.stdout.write(`- ${p}\n`);
  process.stdout.write(
    problems.length === 0
      ? `\n${MUTATIONS.length} 个变异全部被抓住，复原后基线仍全绿\n`
      : `\n${problems.length}/${MUTATIONS.length} 个变异未被正确抓住\n`,
  );
  process.exitCode = problems.length === 0 ? 0 : 1;
}
