#!/usr/bin/env node
// 对账：README 说的每一件事，实现里都必须真的成立。
//
// 只维护**一份**问题清单。两份清单（一份「结构问题」、一份「数字问题」）会让人
// 修完第一份就以为完事了——这是家族里踩过的坑。
//
// 判据不是「有没有输出」，而是「每条断言是否成立」；退出码只区分三种状态：
//   0 全部通过 / 1 有问题 / 3 检查本身跑不起来（README 缺失之类）
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES, EXIT_CODES, VERDICTS } from '../src/rules.mjs';
import { USAGE } from '../src/cli.mjs';
import * as API from '../src/index.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README_PATH = resolve(ROOT, 'README.md');
const SRC = resolve(ROOT, 'src');
const TEST = resolve(ROOT, 'test');
const FIXTURES = resolve(ROOT, 'examples', 'fixtures');

if (!existsSync(README_PATH)) {
  process.stderr.write('无法对账：README.md 不存在\n');
  process.exitCode = 3;
} else {
  main();
}

function main() {
  const readme = readFileSync(README_PATH, 'utf8');
  const srcFiles = readdirSync(SRC).filter((f) => f.endsWith('.mjs'));
  const srcText = srcFiles.map((f) => readFileSync(resolve(SRC, f), 'utf8')).join('\n');
  const testFiles = readdirSync(TEST).filter((f) => f.endsWith('.test.mjs'));
  const testText = testFiles.map((f) => readFileSync(resolve(TEST, f), 'utf8')).join('\n');
  const fixtures = existsSync(FIXTURES) ? readdirSync(FIXTURES).filter((f) => f.endsWith('.json')) : [];
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

  const checks = [];
  const add = (name, note, problems) => checks.push({ name, note, problems });

  // ---- 1. README 规则表 ↔ RULES（双向）----
  // 只扫表格行：正文里提到「已删掉 TP099」不算表里有。
  {
    const problems = [];
    const tableRows = readme
      .split('\n')
      .filter((l) => /^\|\s*TP\d{3}\s*\|/.test(l))
      .map((l) => l.match(/^\|\s*(TP\d{3})\s*\|\s*([a-z]+)\s*\|/))
      .filter(Boolean)
      .map((m) => ({ code: m[1], severity: m[2] }));
    const inReadme = new Set(tableRows.map((r) => r.code));
    const inRules = new Set(RULES.map((r) => r.code));
    for (const r of RULES) if (!inReadme.has(r.code)) problems.push(`README 规则表缺 ${r.code}`);
    for (const c of inReadme) if (!inRules.has(c)) problems.push(`README 规则表里有 RULES 中不存在的 ${c}`);
    for (const row of tableRows) {
      const rule = RULES.find((r) => r.code === row.code);
      if (rule && rule.severity !== row.severity) {
        problems.push(`${row.code} 的 severity：README 写 ${row.severity}，实现是 ${rule.severity}`);
      }
    }
    add('rules-table', `${tableRows.length} 行 ↔ ${RULES.length} 条规则`, problems);
  }

  // ---- 2. 每条规则在 src/ 至少有一个发射点 ----
  // 永不触发的规则比没有规则更糟：它会让读者以为这里被检查过了。
  {
    const problems = [];
    const emitted = new Set([...srcText.matchAll(/(?:push|make)\('(TP\d{3})'/g)].map((m) => m[1]));
    for (const r of RULES) if (!emitted.has(r.code)) problems.push(`${r.code} 在 src/ 里没有发射点`);
    for (const c of emitted) if (!RULES.some((r) => r.code === c)) problems.push(`${c} 有发射点但不在 RULES 里`);
    add('rules-emitted', `${emitted.size} 条有发射点`, problems);
  }

  // ---- 3. 每条规则至少被一条用例提到 ----
  {
    const problems = [];
    const mentioned = new Set([...testText.matchAll(/(TP\d{3})/g)].map((m) => m[1]));
    const covered = RULES.filter((r) => mentioned.has(r.code)).length;
    for (const r of RULES) if (!mentioned.has(r.code)) problems.push(`${r.code} 没有任何用例覆盖`);
    add('rules-tested', `${covered}/${RULES.length} 条被用例提到`, problems);
  }

  // ---- 4. README 数量表 ↔ 实测 ----
  // 数字只能从执行里长出来：用例数问测试运行器，导出数问模块本身。
  const testCount = countTests();
  const actual = {
    规则: RULES.length,
    用例: testCount,
    夹具: fixtures.length,
    模块: srcFiles.length,
    导出: Object.keys(API).length,
  };
  {
    const problems = [];
    const claimed = {};
    for (const line of readme.split('\n')) {
      const m = line.match(/^\|\s*(规则|用例|夹具|模块|导出)\s*\|\s*(\d+)\s*\|/);
      if (m) claimed[m[1]] = Number(m[2]);
    }
    for (const [k, v] of Object.entries(actual)) {
      if (claimed[k] === undefined) problems.push(`README 数量表缺「${k}」一行`);
      else if (claimed[k] !== v) problems.push(`${k}：README 写 ${claimed[k]}，实测 ${v}`);
    }
    for (const k of Object.keys(claimed)) if (actual[k] === undefined) problems.push(`README 数量表多出「${k}」`);
    // 正文里散落的数字也要对账：ARCHITECTURE.md 不在数量表覆盖范围内，
    // 而「N 个用例」这种说法最容易在加完测试之后悄悄过时。
    //
    // 「条规则」必须带上「共」：正文里「这份配置有 4 条规则」是合法说法，
    // 拿裸的「N 条规则」去扫会把夹具的描述误判成过时数字。
    const PROSE = [
      [/(\d+) 个用例/g, actual['用例']],
      [/共 (\d+) 条规则/g, actual['规则']],
      [/(\d+) 个夹具/g, actual['夹具']],
      [/(\d+) 个模块/g, actual['模块']],
    ];
    for (const doc of ['README.md', 'ARCHITECTURE.md']) {
      const p = resolve(ROOT, doc);
      if (!existsSync(p)) continue;
      const body = readFileSync(p, 'utf8');
      for (const [re, want] of PROSE) {
        for (const m of body.matchAll(re)) {
          if (Number(m[1]) !== want) problems.push(`${doc} 正文写「${m[0]}」，实测 ${want}`);
        }
      }
    }
    add('numbers', `${Object.keys(actual).length} 项数字 + 正文`, problems);
  }

  // ---- 5. 退出码表 ↔ EXIT_CODES（双向）----
  // 三个结论四个码：USAGE 这个码本来就没有对应结论，所以不能假设双射。
  {
    const problems = [];
    const rows = readme
      .split('\n')
      .filter((l) => /^\|\s*\d\s*\|/.test(l))
      .map((l) => l.match(/^\|\s*(\d)\s*\|\s*([a-z]+)\s*\|/))
      .filter(Boolean)
      .map((m) => ({ code: Number(m[1]), verdict: m[2] }));
    const byCode = new Map(rows.map((r) => [r.code, r.verdict]));
    for (const [verdict, code] of Object.entries(EXIT_CODES)) {
      const claimed = byCode.get(code);
      if (claimed === undefined) problems.push(`README 退出码表缺 ${code}（${verdict}）`);
      else if (claimed !== verdict) problems.push(`退出码 ${code}：README 写 ${claimed}，实现是 ${verdict}`);
    }
    for (const row of rows) {
      if (EXIT_CODES[row.verdict] === undefined) problems.push(`README 退出码表里的 ${row.verdict} 不是结论`);
      else if (EXIT_CODES[row.verdict] !== row.code) {
        problems.push(`README 把 ${row.verdict} 写成 ${row.code}，实现是 ${EXIT_CODES[row.verdict]}`);
      }
    }
    for (const v of Object.values(VERDICTS)) {
      if (!rows.some((r) => r.verdict === v)) problems.push(`结论 ${v} 在退出码表里没有出现`);
    }
    add('exit-codes', `${rows.length} 行 ↔ ${Object.keys(EXIT_CODES).length} 个码`, problems);
  }

  // ---- 6. USAGE 里列出的每个子命令，run() 里都要有分支 ----
  {
    const problems = [];
    const cmds = [...USAGE.matchAll(/^\s+targetingproof (--?[\w-]+|\w+)/gm)].map((m) => m[1]);
    const uniq = [...new Set(cmds)];
    for (const c of uniq) {
      if (!srcText.includes(`head === '${c}'`)) problems.push(`USAGE 列了 ${c}，但 run() 里没有对应分支`);
    }
    add('usage-branches', `${uniq.length} 个子命令`, problems);
  }

  // ---- 7. package.json 的 scripts ↔ README 里出现的 npm 命令（双向）----
  {
    const problems = [];
    const inReadme = new Set();
    for (const m of readme.matchAll(/npm run ([\w:-]+)/g)) inReadme.add(m[1]);
    for (const m of readme.matchAll(/npm (test)\b/g)) inReadme.add(m[1]);
    for (const name of Object.keys(pkg.scripts ?? {})) {
      if (!inReadme.has(name)) problems.push(`package.json 有脚本 ${name}，README 里没提到`);
    }
    for (const name of inReadme) {
      if (!pkg.scripts?.[name]) problems.push(`README 提到 npm run ${name}，package.json 里没有`);
    }
    add('npm-scripts', `${Object.keys(pkg.scripts ?? {}).length} 个脚本`, problems);
  }

  // ---- 8. 每个夹具都是合法配置（退出码不能是 2）----
  {
    const problems = [];
    for (const f of fixtures) {
      const r = spawnSync(process.execPath, [resolve(ROOT, 'bin', 'targetingproof.mjs'), 'check', resolve(FIXTURES, f)], {
        encoding: 'utf8',
      });
      if (r.status === 2) problems.push(`夹具 ${f} 是非法配置：${(r.stderr || '').trim().split('\n')[0]}`);
      else if (r.status === null) problems.push(`夹具 ${f} 跑不起来：${r.error?.message ?? '未知原因'}`);
    }
    add('fixtures-valid', `${fixtures.length} 个夹具`, problems);
  }

  // ---- 9. bin 入口存在、有 shebang、且能被 --version 跑通 ----
  {
    const problems = [];
    const binPath = resolve(ROOT, 'bin', 'targetingproof.mjs');
    if (!existsSync(binPath)) problems.push('bin/targetingproof.mjs 不存在');
    else {
      if (!readFileSync(binPath, 'utf8').startsWith('#!/usr/bin/env node')) problems.push('bin 入口缺 shebang');
      const r = spawnSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' });
      if (r.status !== 0) problems.push(`bin --version 退出 ${r.status}`);
      if (!/^targetingproof \d+\.\d+\.\d+/.test(r.stdout ?? '')) problems.push('bin --version 输出不对');
    }
    add('bin-entry', 'shebang + --version', problems);
  }

  // ---- 输出 ----
  const lines = ['targetingproof · sync', ''];
  let bad = 0;
  for (const c of checks) {
    const ok = c.problems.length === 0;
    if (!ok) bad += 1;
    lines.push(`${ok ? '✓' : '✗'} ${c.name.padEnd(16)} ${c.note}`);
    for (const p of c.problems) lines.push(`    - ${p}`);
  }
  lines.push('');
  lines.push(bad === 0 ? `${checks.length} 项对账全部通过` : `${bad}/${checks.length} 项对账未通过`);
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exitCode = bad === 0 ? 0 : 1;
}

/** 用例数必须问测试运行器（`# tests N`），不能用正则数 `test(`：
 *  循环里生成的用例、以及 `test.describe` 之类的写法，正则都数不到。 */
function countTests() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test'], { cwd: ROOT, encoding: 'utf8', env });
  const m = (r.stdout ?? '').match(/^# tests (\d+)$/m);
  if (!m) return -1;
  return Number(m[1]);
}
