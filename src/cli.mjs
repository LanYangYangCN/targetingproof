// CLI 入口。三条纪律：
//   1. 不用 process.exit()——管道里会丢未 flush 的 stdout；只设 process.exitCode。
//   2. 参数先转数字再用（`Number.isFinite('2')` 是 false，字符串数字会让 --max-domain 被静默忽略）。
//   3. 屏幕上说的原因必须是真原因：用法错误、证据不足、真的违规，三件事分开报。
import { readFileSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve as resolvePath } from 'node:path';
import { parseConfig, ConfigError } from './config.mjs';
import { analyzeBundle, AnalyzeError } from './analyze.mjs';
import { verdictOf, countsOf, exitOf } from './verdict.mjs';
import { renderCheck, renderJson, renderRules, renderExplain, renderResolve } from './report.mjs';
import { formatContext, DomainTooLarge, DomainError } from './universe.mjs';
import { resolveContext } from './resolve.mjs';
import { RolloutError } from './rollout.mjs';
import { WhenError } from './when.mjs';
import { VERSION, TOOL } from './version.mjs';
import { EXIT, RULES } from './rules.mjs';

export const USAGE = `用法
  ${TOOL} check <config.json|-> [--json] [--max-domain N] [--uniformity N]
  ${TOOL} resolve <config.json|-> --at 属性=值[,属性=值...] [--key K] [--flag 名]
  ${TOOL} explain <TPnnn>
  ${TOOL} rules
  ${TOOL} --version
  ${TOOL} --help

退出码
  0  proven        所有结论都成立
  1  violated      发现问题
  2  usage         配置或参数本身不合法
  3  inconclusive  证据不足（域的前提被破坏，或域太大无法穷举）
`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function displayPath(p) {
  const abs = resolvePath(p);
  const rel = relative(process.cwd(), abs);
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
  return basename(p);
}

function readInput(path) {
  if (path === '-') return { text: readFileSync(0, 'utf8'), source: '<stdin>' };
  try {
    return { text: readFileSync(path, 'utf8'), source: displayPath(path) };
  } catch (e) {
    throw new UsageError(`读不到 ${path}：${e.code ?? e.message}`);
  }
}

const SPEC = {
  '--json': 'flag',
  '--max-domain': 'int',
  '--uniformity': 'int',
  '--at': 'string',
  '--key': 'string',
  '--flag': 'string',
};

function parseArgs(args) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-') {
      positional.push(a);
      continue;
    }
    if (!a.startsWith('-')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = eq >= 0 ? a.slice(0, eq) : a;
    const kind = SPEC[name];
    if (!kind) throw new UsageError(`未知选项 ${name}`);
    if (kind === 'flag') {
      if (eq >= 0) throw new UsageError(`${name} 不接受值`);
      opts[name] = true;
      continue;
    }
    let value;
    if (eq >= 0) value = a.slice(eq + 1);
    else {
      if (i + 1 >= args.length) throw new UsageError(`${name} 缺少值`);
      value = args[i + 1];
      i += 1;
    }
    if (kind === 'int') {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) throw new UsageError(`${name} 需要一个非负整数，收到 ${JSON.stringify(value)}`);
      opts[name] = n;
    } else {
      if (value === '') throw new UsageError(`${name} 缺少值`);
      opts[name] = value;
    }
  }
  return { opts, positional };
}

function cmdCheck(args) {
  const { opts, positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError('check 需要且只需要一个配置文件路径（用 - 从 stdin 读）');
  const { text, source } = readInput(positional[0]);
  const bundle = parseConfig(text, source);
  const result = analyzeBundle(bundle, { maxDomain: opts['--max-domain'] ?? 1_000_000, uniformity: opts['--uniformity'] ?? 0 });
  const verdict = verdictOf(result.findings);
  const counts = countsOf(result.findings);
  const exitCode = exitOf(verdict);
  const out = opts['--json']
    ? renderJson({ result, verdict, counts, exitCode })
    : renderCheck({ result, verdict, counts, exitCode });
  return { out, code: exitCode };
}

function cmdResolve(args) {
  const { opts, positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError('resolve 需要且只需要一个配置文件路径（用 - 从 stdin 读）');
  if (!opts['--at']) throw new UsageError('resolve 需要 --at 属性=值[,属性=值...]');
  const { text, source } = readInput(positional[0]);
  const bundle = parseConfig(text, source);
  const flag = opts['--flag'] ? bundle.flags.find((f) => f.flag === opts['--flag']) : bundle.flags[0];
  if (!flag) throw new UsageError(`没有名为 ${opts['--flag']} 的 flag（有：${bundle.flags.map((f) => f.flag).join(', ')}）`);

  const ctx = {};
  for (const pair of opts['--at'].split(',')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new UsageError(`--at 的每一段都要写成 属性=值，收到 ${JSON.stringify(pair)}`);
    ctx[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  const missing = flag.domain.names.filter((n) => !Object.hasOwn(ctx, n));
  if (missing.length > 0) {
    throw new UsageError(`上下文缺少属性 ${missing.join(', ')}（这条 flag 的域是 ${flag.domain.names.join('×') || '（无属性）'}）`);
  }
  const extra = Object.keys(ctx).filter((n) => !flag.domain.names.includes(n));
  if (extra.length > 0) throw new UsageError(`上下文里有未声明的属性 ${extra.join(', ')}`);

  const hit = resolveContext(flag, ctx, { key: opts['--key'] });
  return {
    out: renderResolve({ source, flagName: flag.flag, ctxLabel: formatContext(ctx, flag.domain), hit }),
    code: EXIT.PROVEN,
  };
}

function cmdExplain(args) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError('explain 需要且只需要一个规则编号');
  const text = renderExplain(positional[0].toUpperCase());
  if (text === null) throw new UsageError(`没有 ${positional[0]} 这条规则（共 ${RULES.length} 条，用 rules 列出）`);
  return { out: text, code: EXIT.PROVEN };
}

export function run(argv) {
  try {
    if (argv.length === 0) return { out: '', err: USAGE, code: EXIT.USAGE };
    const head = argv[0];
    if (head === '--version' || head === '-v') return { out: `${TOOL} ${VERSION}\n`, code: EXIT.PROVEN };
    if (head === '--help' || head === '-h' || head === 'help') return { out: USAGE, code: EXIT.PROVEN };
    if (head === 'rules') {
      parseArgs(argv.slice(1));
      return { out: renderRules(), code: EXIT.PROVEN };
    }
    if (head === 'check') return { ...cmdCheck(argv.slice(1)), err: '' };
    if (head === 'resolve') return { ...cmdResolve(argv.slice(1)), err: '' };
    if (head === 'explain') return { ...cmdExplain(argv.slice(1)), err: '' };
    throw new UsageError(`未知子命令 ${head}`);
  } catch (e) {
    if (e instanceof UsageError) return { out: '', err: `错误：${e.message}\n\n${USAGE}`, code: EXIT.USAGE };
    if (e instanceof ConfigError || e instanceof DomainError || e instanceof RolloutError || e instanceof WhenError) {
      return { out: '', err: `错误：${e.message}\n`, code: EXIT.USAGE };
    }
    if (e instanceof DomainTooLarge) {
      return {
        out: '',
        err: `无法证明：域的上下文数 ${e.size} 超过上限 ${e.limit}。穷举不了就不给结论——请收窄 attributes，或用 --max-domain 显式放宽。\n`,
        code: EXIT.INCONCLUSIVE,
      };
    }
    if (e instanceof AnalyzeError) return { out: '', err: `内部不一致：${e.message}\n`, code: EXIT.INCONCLUSIVE };
    throw e;
  }
}

export function main() {
  process.stdout.on('error', (e) => {
    if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw e;
  });
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
}
