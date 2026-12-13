// 结论与退出码。
//
// 一条铁律：**证据不足不能落进「没问题」那一格**。
// 只要有一条 finding 是 undecidable（域的前提被破坏，证明做不下去），
// 整体结论就是 inconclusive，而不是「其余部分都没问题所以算通过」。
import { VERDICTS, EXIT_CODES } from './rules.mjs';

export const FAILING = new Set(['critical', 'error', 'warn']);

export function countsOf(findings) {
  const c = { critical: 0, error: 0, warn: 0, info: 0, undecidable: 0 };
  for (const f of findings) c[f.severity] += 1;
  return c;
}

export function verdictOf(findings) {
  if (findings.some((f) => f.severity === 'undecidable')) return VERDICTS.INCONCLUSIVE;
  if (findings.some((f) => FAILING.has(f.severity))) return VERDICTS.VIOLATED;
  return VERDICTS.PROVEN;
}

export function exitOf(verdict) {
  const code = EXIT_CODES[verdict];
  if (code === undefined) throw new RangeError(`未知结论：${verdict}`);
  return code;
}
