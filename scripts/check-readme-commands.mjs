#!/usr/bin/env node
// README 里的每条命令都真跑一遍，示例输出逐字节比对。
//
// 判据是「命令跑得起来且输出与文档一致」，**不是退出码**：
// 很多示例是故意违规的（退出 1）或故意证据不足的（退出 3），拿退出码当判据会把它们判成失败。
//
// `--fill` 用实际输出重写示例块——文档里的输出只能机械生成，不能手抄。
// 手抄的两种失败模式里，「写错了」好查，「写对了但不是程序输出的」才致命：它看起来完全正常，
// 却会在下一次真实输出变化时把读者带偏。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README = resolve(ROOT, 'README.md');
const FILL = process.argv.includes('--fill');

const text = readFileSync(README, 'utf8');
const lines = text.split('\n');

/** 扫出所有围栏块（含未闭合的，未闭合直接报错——否则后面的块会全部错位）。 */
function blocksOf(all) {
  const out = [];
  let i = 0;
  while (i < all.length) {
    const m = all[i].match(/^```(\w*)\s*$/);
    if (!m) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < all.length && !/^```\s*$/.test(all[j])) j += 1;
    if (j >= all.length) throw new Error(`第 ${i + 1} 行的围栏块没有闭合`);
    out.push({ lang: m[1], start: i, end: j, body: all.slice(i + 1, j) });
    i = j + 1;
  }
  return out;
}

const blocks = blocksOf(lines);

// 只有「bash 块紧跟 text 块」才算一组断言。没有 text 块的命令不声称任何输出。
const pairs = [];
for (let k = 0; k < blocks.length - 1; k += 1) {
  if (blocks[k].lang !== 'bash' || blocks[k + 1].lang !== 'text') continue;
  pairs.push({ bash: blocks[k], text: blocks[k + 1] });
}

if (pairs.length === 0) {
  process.stderr.write('没有找到任何「bash 块 + text 块」的组合，检查 README 的围栏格式\n');
  process.exitCode = 3;
} else {
  run();
}

function run() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const problems = [];
  const fills = [];
  const out = [];

  for (const pair of pairs) {
    const cmd = pair.bash.body.join('\n').trim();
    const label = cmd.length > 96 ? `${cmd.slice(0, 93)}...` : cmd;
    const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: ROOT, encoding: 'utf8', env, timeout: 60_000 });

    if (r.error) {
      problems.push({ label, line: pair.bash.start + 1, reason: `跑不起来：${r.error.message}` });
      continue;
    }
    // 命令本身失败不一定是问题（示例可能故意退出 1/3），但 shell 层错误要看一眼。
    const actual = r.stdout ?? '';
    const expected = `${pair.text.body.join('\n')}${pair.text.body.length > 0 ? '\n' : ''}`;

    if (FILL) {
      if (actual.includes('```')) {
        problems.push({ label, line: pair.bash.start + 1, reason: '输出里含 ``` 会把围栏块截断，不能自动填充' });
        continue;
      }
      if (actual !== expected) {
        fills.push({ start: pair.text.start, end: pair.text.end, body: actual.split('\n').slice(0, -1) });
        out.push(`  ~ 第 ${pair.text.start + 1} 行  ${label}`);
      } else {
        out.push(`  = 第 ${pair.text.start + 1} 行  ${label}`);
      }
      continue;
    }

    if (actual !== expected) {
      problems.push({ label, line: pair.bash.start + 1, reason: diff(expected, actual) });
    } else {
      out.push(`✓ 第 ${pair.bash.start + 1} 行  ${label}`);
    }
  }

  if (FILL) {
    // 倒序 splice：正序替换会让后面的行号全部失效。
    for (const f of [...fills].sort((a, b) => b.start - a.start)) {
      lines.splice(f.start + 1, f.end - f.start - 1, ...f.body);
    }
    if (fills.length > 0) writeFileSync(README, lines.join('\n'), 'utf8');
    process.stdout.write(['targetingproof · check:readme --fill', '', ...out, '', `${pairs.length} 组命令，${fills.length} 组输出被重写`].join('\n') + '\n');
    process.exitCode = problems.length === 0 ? 0 : 1;
    for (const p of problems) process.stderr.write(`✗ 第 ${p.line} 行 ${p.label}\n  ${p.reason}\n`);
    return;
  }

  const header = ['targetingproof · check:readme', ''];
  for (const p of problems) {
    header.push(`✗ 第 ${p.line} 行  ${p.label}`);
    header.push(p.reason);
    header.push('');
  }
  header.push(...out);
  header.push('');
  header.push(
    problems.length === 0
      ? `${pairs.length} 条命令实跑，示例输出逐字节一致`
      : `${problems.length}/${pairs.length} 组示例输出与实跑不一致（用 --fill 机械重写，别手改）`,
  );
  process.stdout.write(`${header.join('\n')}\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

/** 行级 diff：只给第一处差异附近的行，够定位就行。 */
function diff(expected, actual) {
  const a = expected.split('\n');
  const b = actual.split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const lines2 = [`第 ${i + 1} 行开始不一致`, `  文档：${JSON.stringify(a[i] ?? '（文件结束）')}`, `  实跑：${JSON.stringify(b[i] ?? '（输出结束）')}`];
  return lines2.join('\n');
}
