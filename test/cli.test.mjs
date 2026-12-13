// CLI 必须端到端测：库函数测试照不到参数解析层。
// 每个子命令至少一条 spawnSync 用例，且断言到「输出里那一行」，不是只断退出码。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = resolve(ROOT, 'bin', 'targetingproof.mjs');
const CLEAN = 'examples/fixtures/flags-clean.json';

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8', ...opts });
}

test('--version：打印工具名与版本，退出 0', () => {
  const r = cli(['--version']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^targetingproof \d+\.\d+\.\d+$/m);
});

test('--help：用法里必须同时出现子命令与退出码表', () => {
  const r = cli(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /check <config\.json\|->/);
  assert.match(r.stdout, /退出码/);
  assert.match(r.stdout, /inconclusive/);
});

test('rules：列出 17 条并给出总数', () => {
  const r = cli(['rules']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /TP010/);
  assert.match(r.stdout, /17 条规则/);
});

test('explain：已知规则给出 why / fix', () => {
  const r = cli(['explain', 'TP010']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /规则引用了未声明的取值/);
  assert.match(r.stdout, /怎么修/);
});

test('explain：未知规则是用法错误（退出 2），不是「发现问题」（退出 1）', () => {
  const r = cli(['explain', 'TP999']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /没有 TP999 这条规则/);
  assert.equal(r.stdout, '');
});

test('check：干净配置退出 0 且判定 proven', () => {
  const r = cli(['check', CLEAN]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /判定 proven/);
  assert.match(r.stdout, /问题 0 个/);
  assert.match(r.stdout, /退出码 0/);
});

test('check：死规则退出 1 且正文里有那一行', () => {
  const r = cli(['check', 'examples/fixtures/flags-shadowed.json']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /TP012 死规则：internal-again 永远匹配不到/);
  assert.match(r.stdout, /退出码 1/);
});

test('check：证据不足退出 3，判定 inconclusive', () => {
  const r = cli(['check', 'examples/fixtures/flags-undeclared.json']);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /判定 inconclusive/);
  assert.match(r.stdout, /TP010/);
});

test('check --json：输出是合法 JSON，且退出码与 payload 一致', () => {
  const r = cli(['check', 'examples/fixtures/flags-shadowed.json', '--json']);
  assert.equal(r.status, 1);
  const p = JSON.parse(r.stdout);
  assert.equal(p.exitCode, 1);
  assert.equal(p.verdict, 'violated');
  assert.equal(p.flags[0].flag, 'checkout-v2');
});

test('check -：从 stdin 读，来源标成 <stdin>', () => {
  const text = readFileSync(resolve(ROOT, CLEAN), 'utf8');
  const r = cli(['check', '-'], { input: text });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /配置 <stdin>/);
  assert.match(r.stdout, /判定 proven/);
});

test('check：读不到文件是用法错误，退出 2', () => {
  const r = cli(['check', 'nope.json']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /读不到 nope\.json/);
});

test('check：未知选项退出 2，并把用法打出来', () => {
  const r = cli(['check', CLEAN, '--nope']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /未知选项 --nope/);
  assert.match(r.stderr, /用法/);
});

test('check --max-domain：域超限时退出 3，说的是「无法证明」而不是「没问题」', () => {
  const r = cli(['check', CLEAN, '--max-domain', '5']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /无法证明/);
  assert.match(r.stderr, /超过上限 5/);
});

test('check --max-domain：非整数是用法错误，退出 2（字符串数字也不能放过）', () => {
  for (const v of ['abc', '2.5', '-1']) {
    const r = cli(['check', CLEAN, '--max-domain', v]);
    assert.equal(r.status, 2, `--max-domain ${v} 应该是用法错误`);
    assert.match(r.stderr, /需要一个非负整数/);
  }
});

test('check：缺少值也是用法错误', () => {
  const r = cli(['check', CLEAN, '--max-domain']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--max-domain 缺少值/);
});

test('check：没有路径参数是用法错误', () => {
  const r = cli(['check']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check 需要且只需要一个配置文件路径/);
});

test('resolve：给出命中规则与桶位', () => {
  const r = cli(['resolve', CLEAN, '--at', 'country=CN,plan=pro', '--key', 'user-1']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /命中 规则 ramp/);
  assert.match(r.stdout, /桶位 6665\/10000/);
  assert.match(r.stdout, /变体 off（段 0\.\.8999）/);
});

test('resolve：不给 --key 时只说段，不给结论', () => {
  const r = cli(['resolve', CLEAN, '--at', 'country=CN,plan=pro']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /取决于桶位/);
  assert.ok(!r.stdout.includes('桶位 '), '没有 key 就不该出现具体槽位');
});

test('resolve：缺 --at / 上下文不全 / 属性未声明 / flag 不存在，四种都是退出 2', () => {
  const cases = [
    [['resolve', CLEAN], /resolve 需要 --at/],
    [['resolve', CLEAN, '--at', 'country=CN'], /上下文缺少属性 plan/],
    [['resolve', CLEAN, '--at', 'country=CN,plan=pro,zzz=1'], /未声明的属性 zzz/],
    [['resolve', CLEAN, '--at', 'country=CN,plan=pro', '--flag', 'nope'], /没有名为 nope 的 flag/],
    [['resolve', CLEAN, '--at', 'country'], /每一段都要写成 属性=值/],
  ];
  for (const [args, re] of cases) {
    const r = cli(args);
    assert.equal(r.status, 2, `${args.join(' ')} 应该是用法错误`);
    assert.match(r.stderr, re);
  }
});

test('无参数 / 未知子命令：都退出 2 并把用法打出来', () => {
  const none = cli([]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /用法/);
  const bad = cli(['nope']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /未知子命令 nope/);
});

test('配置本身不合法时退出 2，且不打印任何判定（不假装跑过）', () => {
  const r = cli(['check', '-'], { input: '{"flag":"f","variants":[],"attributes":{}}' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /variants 必须是非空数组/);
  assert.equal(r.stdout, '');
});
