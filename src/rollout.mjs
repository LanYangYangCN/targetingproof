// 斜坡：把 [0, buckets) 切成「槽位 → 变体」的映射。
//
// 支持两种写法，语义完全不同，必须分开处理：
//
//   weights 形式  [{ variant, weight }]          权重是百分比，累加切段
//   ranges  形式  [{ variant, from, to }]        from/to 是槽位下标，to 开区间
//
// 为什么不能只留 weights 形式：用累加权重切段，槽位图在构造上必然连续，
// 于是「槽位不连续」这条规则永远不可能触发——一条永不触发的规则比没有规则更糟，
// 它会让读者以为这里被检查过了。ranges 形式让「交错分配」这件事在配置层面可表达，
// TP022 才有真实输入。
//
// 反过来说：weights 形式是**安全形式**。想表达「按 slot % 2 分组」这种交错斜坡，
// 只能写 ranges——而这恰好就是需要被拦下来的那种配置。
import { DomainError } from './universe.mjs';

export class RolloutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RolloutError';
  }
}

export function rolloutForm(rollout) {
  if (!Array.isArray(rollout) || rollout.length === 0) {
    throw new RolloutError('rollout 必须是非空数组');
  }
  const hasWeight = rollout.some((r) => r && Object.hasOwn(r, 'weight'));
  const hasRange = rollout.some((r) => r && (Object.hasOwn(r, 'from') || Object.hasOwn(r, 'to')));
  if (hasWeight && hasRange) throw new RolloutError('rollout 里不能同时出现 weight 和 from/to');
  if (hasWeight) return 'weights';
  if (hasRange) return 'ranges';
  throw new RolloutError('rollout 的每一项必须给出 weight 或 from/to');
}

export function sumWeights(rollout) {
  let s = 0;
  for (const r of rollout) s += Number(r.weight);
  return s;
}

/** 权重必须为正的有限数。0 会让变体一个槽位都拿不到，NaN 会让整段变成 NaN。 */
export function weightIssues(rollout) {
  const bad = [];
  rollout.forEach((r, i) => {
    const w = r.weight;
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) {
      bad.push({ index: i, variant: r.variant, weight: w, reason: '权重必须是正的有限数' });
    }
  });
  return bad;
}

/**
 * 权重 → 槽位区间。用**累加后向下取整**，不用四舍五入：
 * round 会把「权重和 99.99」的 0.01% 悄悄塞给最后一个变体，于是「和不是 100」这条
 * 结论在屏幕上就变成假话（明明报了尾部没归属，实际一格没少）。floor 让缺口真的存在。
 */
export function allocateSlots(rollout, buckets) {
  const out = [];
  let cum = 0;
  for (const r of rollout) {
    const from = Math.floor((cum / 100) * buckets);
    cum += Number(r.weight);
    const to = Math.floor((cum / 100) * buckets);
    out.push({ variant: r.variant, weight: Number(r.weight), from, to });
  }
  return out;
}

export function rangesOf(rollout, buckets) {
  const out = [];
  for (const r of rollout) {
    const from = r.from;
    const to = r.to;
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      throw new RolloutError(`ranges 形式的 from/to 必须是整数：${JSON.stringify(r)}`);
    }
    if (from < 0 || to > buckets || from >= to) {
      throw new RolloutError(`槽位区间非法：${from}..${to}（要求 0 <= from < to <= ${buckets}）`);
    }
    out.push({ variant: r.variant, from, to });
  }
  return out;
}

export function segmentsOf(rollout, buckets) {
  const form = rolloutForm(rollout);
  return form === 'weights' ? allocateSlots(rollout, buckets) : rangesOf(rollout, buckets);
}

/**
 * 解出槽位图。返回的四个东西是四种独立的坏法，报告要分开说：
 *   slots    每格归属（null = 空档）
 *   overlaps 一格被两个变体同时占用
 *   gaps     没有任何变体占用的区间
 *   runs     同一变体的连续段
 */
export function resolveRamp(rollout, buckets) {
  const segs = segmentsOf(rollout, buckets);
  const slots = new Array(buckets).fill(null);
  const clash = new Array(buckets).fill(null);
  for (const seg of segs) {
    for (let i = seg.from; i < seg.to; i += 1) {
      if (slots[i] === null) slots[i] = seg.variant;
      else if (slots[i] !== seg.variant) clash[i] = [slots[i], seg.variant];
    }
  }
  const overlaps = [];
  let clashStart = -1;
  for (let i = 0; i <= buckets; i += 1) {
    const hit = i < buckets && clash[i] !== null;
    if (hit && clashStart < 0) clashStart = i;
    if (!hit && clashStart >= 0) {
      overlaps.push({ from: clashStart, to: i, variants: clash[clashStart] });
      clashStart = -1;
    }
  }
  const gaps = [];
  let gapStart = -1;
  for (let i = 0; i <= buckets; i += 1) {
    const empty = i < buckets && slots[i] === null;
    if (empty && gapStart < 0) gapStart = i;
    if (!empty && gapStart >= 0) {
      gaps.push({ from: gapStart, to: i });
      gapStart = -1;
    }
  }
  const runs = [];
  for (let i = 0; i < buckets; i += 1) {
    const v = slots[i];
    const last = runs[runs.length - 1];
    if (last && last.variant === v && v !== null) last.to = i + 1;
    else runs.push({ variant: v, from: i, to: i + 1 });
  }
  return { form: rolloutForm(rollout), segments: segs, slots, overlaps, gaps, runs };
}

/** 连续性的三个判据分开返回，报告才能说清是哪一种坏法。 */
export function contiguityOf(rollout, buckets) {
  const r = resolveRamp(rollout, buckets);
  // 零宽段（权重取整后是 0 格）不参与「段序」比较：它压根没有槽位，
  // 把它算进声明序会让一条只是「权重太小」的配置误报成「段序不一致」。
  const declaredOrder = segmentsOf(rollout, buckets)
    .filter((s) => s.to > s.from)
    .map((s) => s.variant);
  const firstSeen = [];
  for (const run of r.runs) {
    if (run.variant === null) continue;
    if (!firstSeen.includes(run.variant)) firstSeen.push(run.variant);
  }
  const perVariantRuns = new Map();
  for (const run of r.runs) {
    if (run.variant === null) continue;
    perVariantRuns.set(run.variant, (perVariantRuns.get(run.variant) ?? 0) + 1);
  }
  const split = [...perVariantRuns.entries()].filter(([, n]) => n > 1).map(([v]) => v);
  return {
    ...r,
    declaredOrder,
    firstSeen,
    split,
    gapsOk: r.gaps.length === 0,
    overlapsOk: r.overlaps.length === 0,
    splitOk: split.length === 0,
    orderOk: firstSeen.join('|') === [...new Set(declaredOrder)].join('|'),
    ok: r.gaps.length === 0 && r.overlaps.length === 0 && split.length === 0 && firstSeen.join('|') === [...new Set(declaredOrder)].join('|'),
  };
}

export function variantAtSlot(rollout, buckets, slot) {
  const seg = segmentsOf(rollout, buckets).find((s) => slot >= s.from && slot < s.to);
  return seg ? seg.variant : null;
}

/** 声明权重与实到槽位的偏差，用于 TP023。 */
export function roundingDrift(rollout, buckets) {
  const segs = allocateSlots(rollout, buckets);
  const out = [];
  for (const s of segs) {
    const exact = (s.weight / 100) * buckets;
    const actual = s.to - s.from;
    if (!Number.isInteger(exact)) out.push({ variant: s.variant, weight: s.weight, exact, actual });
  }
  return out;
}

export function assertRolloutShape(rollout) {
  if (!Array.isArray(rollout)) throw new DomainError('rollout 必须是数组');
  rolloutForm(rollout);
}
