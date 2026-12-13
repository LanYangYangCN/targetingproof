// 卡方检验。只在 `--uniformity N` 显式开启时才用，而且报告里必须标成「统计判定」。
//
// 为什么不用 p 值：p 值需要实现卡方分布的 CDF（不完整伽马函数），
// 手写的近似比 Wilson–Hilferty 反解临界值更容易出错，而且 p 值本身会诱导
// 「p<0.05 就是证明了」这种误读。直接给「统计量 vs α=0.001 的临界值」更诚实：
// 超过临界值只能说明「在这个样本量下不像均匀」，不能说明它不均匀。
export function chiSquare(observed, expected) {
  if (observed.length !== expected.length) throw new RangeError('observed 与 expected 长度不一致');
  let s = 0;
  for (let i = 0; i < observed.length; i += 1) {
    if (expected[i] <= 0) throw new RangeError('expected 必须为正');
    s += ((observed[i] - expected[i]) ** 2) / expected[i];
  }
  return s;
}

/** Wilson–Hilferty：把卡方分位数近似成正态分位数，df >= 30 时误差可忽略。 */
export function chiSquareCritical(df, z) {
  if (!Number.isInteger(df) || df < 1) throw new RangeError('df 必须是正整数');
  const a = 2 / (9 * df);
  return df * (1 - a + z * Math.sqrt(a)) ** 3;
}

export const Z_ALPHA_0001 = 3.090232306167813;
export const Z_ALPHA_001 = 2.3263478740408408;
