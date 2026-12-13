// 单点解析：给定上下文，这条 flag 会返回什么变体，以及为什么。
//
// 这是给「报告说某条规则被遮蔽了，但我不信」准备的入口：
// 它把判定路径（命中哪条规则、落在哪个桶、属于哪个段）摊开，而不是只给结论。
import { matchWhen } from './when.mjs';
import { segmentsOf } from './rollout.mjs';
import { slotOf } from './hash.mjs';

export function resolveContext(flag, ctx, { key } = {}) {
  for (const r of flag.rules) {
    if (!matchWhen(r.when, ctx)) continue;
    if (r.kind === 'variant') {
      return { kind: 'rule', rule: r, variant: r.variant, slot: null, segments: null, segment: null, buckets: flag.buckets };
    }
    const segments = segmentsOf(r.rollout, flag.buckets);
    const slot = key === undefined ? null : slotOf(flag.salt, key, flag.buckets);
    const segment = slot === null ? null : segments.find((s) => slot >= s.from && slot < s.to) ?? null;
    return { kind: 'rule', rule: r, slot, segments, segment, buckets: flag.buckets, variant: segment ? segment.variant : null };
  }
  return { kind: 'default', variant: flag.default ?? null, slot: null, segments: null, segment: null, buckets: flag.buckets };
}
