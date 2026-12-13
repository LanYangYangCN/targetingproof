// 分析器：把「配置 + 域」变成「发现」。
//
// 这里的每一条结论都必须能追溯到一次**枚举**或一次**精确算术**。
// 唯一的例外是 TP060（卡方），它在报告里被明确标成统计判定，并且默认不跑。
//
// 报告文案在分析器里生成，而不是在渲染器里拼。理由是本项目已经踩过这个坑：
// 生产方把明细放在 detail.buckets、渲染方读 detail.mismatches，字段名对不上时
// 结论、退出码、数字全都不变，只有屏幕上少一行——单元测试看不出来。
// 让文案跟着数据一起生成，渲染器只负责排版，就没有第二个键名契约。
import { RULES } from './rules.mjs';
import { domainContexts, formatContext } from './universe.mjs';
import { matchWhen, diagnoseWhen } from './when.mjs';
import { contiguityOf, segmentsOf, weightIssues, sumWeights, roundingDrift, rolloutForm } from './rollout.mjs';
import { slotOf } from './hash.mjs';
import { chiSquare, chiSquareCritical, Z_ALPHA_0001 } from './stats.mjs';

export class AnalyzeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AnalyzeError';
  }
}

const CAUSE_ORDER = new Map(RULES.map((r) => [r.code, r.causeOrder]));
const SEVERITY_OF = new Map(RULES.map((r) => [r.code, r.severity]));

const pct = (x) => `${Math.round(x * 10000) / 100}%`;
const range = (a, b) => `${a}..${b - 1}`;

/** 因果序优先，其次 flag 顺序，最后规则顺序。报告第一条永远是最上游的问题。 */
const byCause = (a, b) =>
  CAUSE_ORDER.get(a.code) - CAUSE_ORDER.get(b.code) || a.flagIndex - b.flagIndex || a.ruleIndex - b.ruleIndex;

function make(code, flag, fields) {
  return {
    code,
    severity: SEVERITY_OF.get(code),
    flag: flag.flag,
    flagIndex: flag.flagIndex,
    ruleIndex: fields.ruleIndex ?? -1,
    ...fields,
  };
}

function analyzeFlag(flag, opts) {
  const findings = [];
  const push = (code, fields) => findings.push(make(code, flag, fields));
  const ctxs = domainContexts(flag.domain, { limit: opts.maxDomain });
  const total = ctxs.length;
  const variantSet = new Set(flag.variants);
  const skipped = new Set();

  // ---- 默认值 ----
  if (flag.default !== undefined && !variantSet.has(flag.default)) {
    push('TP030', {
      ruleIndex: -1,
      headline: `默认变体 ${flag.default} 不在 variants 里`,
      lines: [`variants 只有 ${flag.variants.join(', ')}`],
      detail: { where: 'default', variant: flag.default },
    });
  }

  // ---- 单条规则的结构 ----
  for (const r of flag.rules) {
    const d = diagnoseWhen(r.when, flag.domain);
    if (d.undeclaredAttrs.length > 0) {
      skipped.add(r.index);
      push('TP032', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `规则 ${r.id} 引用了未声明的属性 ${d.undeclaredAttrs.join(', ')}`,
        lines: [`已声明：${flag.domain.names.length === 0 ? '（无）' : flag.domain.names.join(', ')}`, '这条规则的可达性无法判定'],
        detail: { ruleId: r.id, attrs: d.undeclaredAttrs },
      });
    }
    if (d.undeclaredValues.length > 0) {
      skipped.add(r.index);
      const list = d.undeclaredValues.map((x) => `${x.attr}=${x.value}`).join(', ');
      push('TP010', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `规则 ${r.id} 用了未声明的取值：${list}`,
        lines: ['域是按 attributes 闭包构造的，这些取值在域里不存在', '无法判断是死条件还是声明漏了值'],
        detail: { ruleId: r.id, values: d.undeclaredValues },
      });
    }
    if (d.emptyValues.length > 0) {
      skipped.add(r.index);
      push('TP011', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `规则 ${r.id} 的条件对任何上下文都不成立`,
        lines: [`when.${d.emptyValues.join(', when.')} 是空数组`, '即使把它移到第一条，它依然匹配不到任何东西'],
        detail: { ruleId: r.id, attrs: d.emptyValues },
      });
    }

    if (r.kind === 'variant' && !variantSet.has(r.variant)) {
      push('TP030', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `规则 ${r.id} 指向未声明的变体 ${r.variant}`,
        lines: [`variants 只有 ${flag.variants.join(', ')}`, '命中它的流量会拿到 SDK 不认识的变体名，通常静默回落到默认值'],
        detail: { where: 'rule', ruleId: r.id, variant: r.variant },
      });
    }

    if (r.kind === 'rollout') {
      const form = rolloutForm(r.rollout);
      let sumOk = true;
      const badWeights = form === 'weights' ? weightIssues(r.rollout) : [];
      for (const b of badWeights) {
        push('TP021', {
          ruleIndex: r.index,
          ruleId: r.id,
          headline: `规则 ${r.id} 的 ${b.variant} 权重非法：${String(b.weight)}`,
          lines: [b.reason],
          detail: { ruleId: r.id, ...b },
        });
      }
      // 槽位图只算一次，TP020 和 TP022 共用：TP020 说「差多少权重」，TP022 说「差哪些槽位」。
      const c = contiguityOf(r.rollout, flag.buckets);
      if (form === 'weights' && badWeights.length === 0) {
        const sum = sumWeights(r.rollout);
        sumOk = Math.abs(sum - 100) <= 1e-9;
        if (!sumOk) {
          // 这里必须报**槽位数**，不能把权重缺口当成槽位缺口：
          // 权重和 99.99 在 1000 桶下是 1 个整槽位没归属（0.1%），不是 0.01%。
          // 把两个百分比混着写，读者一核对就差 10 倍。
          const delta = Math.abs(100 - sum);
          const underflow = c.gaps.reduce((n, g) => n + (g.to - g.from), 0);
          const overflow = c.segments.reduce((n, s) => n + Math.max(0, s.to - Math.max(s.from, flag.buckets)), 0);
          push('TP020', {
            ruleIndex: r.index,
            ruleId: r.id,
            headline: `规则 ${r.id} 的权重和是 ${sum}，不是 100`,
            lines: [
              sum < 100
                ? `权重和差 ${delta.toFixed(2)} 个百分点，${underflow}/${flag.buckets} 个槽位没有归属`
                : `权重和超 ${delta.toFixed(2)} 个百分点，尾部 ${overflow} 个槽位落在 ${flag.buckets} 桶之外`,
            ],
            detail: { ruleId: r.id, sum, delta, underflow, overflow },
          });
        }
        for (const dft of roundingDrift(r.rollout, flag.buckets)) {
          push('TP023', {
            ruleIndex: r.index,
            ruleId: r.id,
            headline: `规则 ${r.id} 的 ${dft.variant} 槽位数有取整偏差`,
            lines: [`权重 ${dft.weight}% × ${flag.buckets} 桶 = ${dft.exact}，实际分到 ${dft.actual}`],
            detail: { ruleId: r.id, ...dft },
          });
        }
      }

      for (const item of r.rollout) {
        if (!variantSet.has(item.variant)) {
          push('TP030', {
            ruleIndex: r.index,
            ruleId: r.id,
            headline: `规则 ${r.id} 的斜坡里有未声明的变体 ${item.variant}`,
            lines: [`variants 只有 ${flag.variants.join(', ')}`],
            detail: { where: 'rollout', ruleId: r.id, variant: item.variant },
          });
        }
      }

      const problems = [];
      if (!c.overlapsOk) problems.push(`槽位被两个变体同时占用：${c.overlaps.map((o) => `${range(o.from, o.to)}（${o.variants.join(' / ')}）`).join('，')}`);
      // 权重和不是 100 时，尾部缺口是 TP020 的症状，不再单独报——否则同一个根因会出两条，
      // 读者会以为有两个问题。
      if (!c.gapsOk && sumOk) problems.push(`槽位没有归属：${c.gaps.map((g) => range(g.from, g.to)).join('，')}`);
      if (!c.splitOk) problems.push(`变体被切成多段：${c.split.join(', ')}`);
      if (!c.orderOk) problems.push(`段序 ${c.firstSeen.join(' → ')} 与声明序 ${[...new Set(c.declaredOrder)].join(' → ')} 不一致`);
      if (problems.length > 0) {
        push('TP022', {
          ruleIndex: r.index,
          ruleId: r.id,
          headline: `规则 ${r.id} 的斜坡槽位不连续`,
          lines: [...problems, '调高总流量时老用户会被重新洗牌，而且不会有任何报错'],
          detail: { ruleId: r.id, form, overlaps: c.overlaps, gaps: c.gaps, split: c.split, orderOk: c.orderOk },
        });
      }
    }
  }

  // ---- 可达性：一次枚举，全部结论 ----
  const matchSets = new Map();
  for (const r of flag.rules) {
    if (skipped.has(r.index)) continue;
    const idx = [];
    for (let i = 0; i < total; i += 1) if (matchWhen(r.when, ctxs[i])) idx.push(i);
    if (idx.length === 0) {
      // 跳过项之外的规则必须至少命中一格；命中不了说明诊断漏了一种不可满足的形状
      throw new AnalyzeError(`内部不一致：规则 ${r.id} 在 ${total} 个上下文里一格都没命中，但没有被诊断为不可满足`);
    }
    matchSets.set(r.index, idx);
  }

  const covered = new Set();
  const reachable = [];
  for (const r of flag.rules) {
    const s = matchSets.get(r.index);
    if (!s) continue;
    const fresh = s.filter((i) => !covered.has(i));
    if (fresh.length === 0) {
      const coverers = flag.rules
        .filter((o) => o.index < r.index && matchSets.has(o.index) && s.every((i) => matchSets.get(o.index).includes(i)))
        .map((o) => o.id);
      push('TP012', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `死规则：${r.id} 永远匹配不到`,
        lines: [
          coverers.length > 0
            ? `被 ${coverers.join(' + ')} 完全覆盖（${s.length}/${total} 个上下文）`
            : `被前面 ${r.index} 条规则联合覆盖（${s.length}/${total} 个上下文）`,
          `示例：${formatContext(ctxs[s[0]], flag.domain)}`,
        ],
        detail: { ruleId: r.id, coverers, matched: s.length, total, witness: ctxs[s[0]] },
      });
    } else if (fresh.length < s.length) {
      const stolen = s.filter((i) => covered.has(i));
      const first = stolen[0];
      const stealer = flag.rules.find((o) => o.index < r.index && matchSets.has(o.index) && matchSets.get(o.index).includes(first));
      push('TP013', {
        ruleIndex: r.index,
        ruleId: r.id,
        headline: `部分遮蔽：${r.id} 有 ${s.length - fresh.length}/${s.length} 个上下文被更早的规则抢走`,
        lines: [
          `抢走者 ${stealer ? stealer.id : '（多条联合）'}，示例：${formatContext(ctxs[first], flag.domain)}`,
          `实际能拿到 ${fresh.length}/${total} 个上下文`,
        ],
        detail: { ruleId: r.id, stolen: s.length - fresh.length, matched: s.length, total, stealer: stealer ? stealer.id : null, witness: ctxs[first] },
      });
    }
    reachable.push({ rule: r, fresh });
    for (const i of s) covered.add(i);
  }

  // 前提被破坏时，后面所有「全域性」的结论都不许下：
  // 有一条规则被跳过，覆盖率和变体可达性就不再是定理，只是「已看过的那部分」。
  const undecidable = findings.some((f) => f.severity === 'undecidable');

  // ---- 覆盖 ----
  const uncovered = total - covered.size;
  if (!undecidable && uncovered > 0) {
    const firstGap = ctxs.findIndex((_, i) => !covered.has(i));
    if (flag.default === undefined) {
      push('TP031', {
        ruleIndex: -1,
        headline: `有 ${uncovered}/${total} 个上下文没有规则匹配，且没有 default`,
        lines: [`示例：${formatContext(ctxs[firstGap], flag.domain)}`],
        detail: { uncovered, total, witness: ctxs[firstGap] },
      });
    } else {
      push('TP040', {
        ruleIndex: -1,
        headline: `有 ${uncovered}/${total} 个上下文落到默认值 ${flag.default}`,
        lines: [`示例：${formatContext(ctxs[firstGap], flag.domain)}`],
        detail: { uncovered, total, default: flag.default, witness: ctxs[firstGap] },
      });
    }
  }

  // ---- 变体可达 ----
  if (!undecidable) {
    const producible = new Set();
    if (flag.default !== undefined && variantSet.has(flag.default)) producible.add(flag.default);
    for (const { rule, fresh } of reachable) {
      if (fresh.length === 0) continue;
      if (rule.kind === 'variant') {
        if (variantSet.has(rule.variant)) producible.add(rule.variant);
      } else {
        for (const seg of segmentsOf(rule.rollout, flag.buckets)) {
          if (seg.to > seg.from && variantSet.has(seg.variant)) producible.add(seg.variant);
        }
      }
    }
    for (const v of flag.variants) {
      if (producible.has(v)) continue;
      push('TP014', {
        ruleIndex: -1,
        headline: `变体 ${v} 不可达`,
        lines: ['没有任何可达规则或默认值能产出它（或者它的权重取整后是 0 个槽位）', `可产出的变体：${[...producible].join(', ') || '（无）'}`],
        detail: { variant: v, producible: [...producible] },
      });
    }
  }

  // ---- 斜坡的实际占比 ----
  for (const { rule, fresh } of reachable) {
    if (undecidable) break;
    if (rule.kind !== 'rollout' || fresh.length === 0 || fresh.length === total) continue;
    const share = fresh.length / total;
    const lines = [];
    for (const seg of segmentsOf(rule.rollout, flag.buckets)) {
      const declared = (seg.to - seg.from) / flag.buckets;
      lines.push(`${seg.variant} 声明 ${pct(declared)}，实际 ${pct(declared * share)}`);
    }
    push('TP024', {
      ruleIndex: rule.index,
      ruleId: rule.id,
      headline: `规则 ${rule.id} 的斜坡只作用在 ${fresh.length}/${total} 个上下文上`,
      lines: [...lines, '声明权重是「剩余流量」的百分比，不是全量流量的百分比'],
      detail: { ruleId: rule.id, share, fresh: fresh.length, total },
    });
  }

  return { flag, findings: findings.sort(byCause), reachable, ctxs, total, undecidable };
}

/** 一个 flag 在「非默认变体」下占用的槽位集合，用于互斥组判定。 */
function activeSlots(flag, reachable) {
  const set = new Set();
  for (const { rule, fresh } of reachable) {
    if (fresh.length === 0) continue;
    if (rule.kind === 'variant') {
      if (rule.variant !== flag.default) for (let i = 0; i < flag.buckets; i += 1) set.add(i);
    } else {
      for (const seg of segmentsOf(rule.rollout, flag.buckets)) {
        if (seg.variant === flag.default) continue;
        for (let i = seg.from; i < seg.to; i += 1) set.add(i);
      }
    }
  }
  return set;
}

export function analyzeBundle(bundle, opts = {}) {
  const options = { maxDomain: 1_000_000, uniformity: 0, probe: slotOf, ...opts };
  const findings = [];
  const perFlag = [];

  bundle.flags.forEach((flag, i) => {
    const withIndex = { ...flag, flagIndex: i };
    const r = analyzeFlag(withIndex, options);
    perFlag.push(r);
    findings.push(...r.findings);
  });

  // ---- 盐冲突 ----
  const bySalt = new Map();
  for (const r of perFlag) {
    const s = r.flag.salt;
    if (!bySalt.has(s)) bySalt.set(s, []);
    bySalt.get(s).push(r.flag.flag);
  }
  for (const [salt, names] of bySalt) {
    if (names.length < 2) continue;
    const idx = bundle.flags.findIndex((f) => f.flag === names[0]);
    findings.push(
      make('TP050', { ...bundle.flags[idx], flagIndex: idx }, {
        ruleIndex: -1,
        headline: `${names.length} 个 flag 共用同一个盐 ${JSON.stringify(salt)}`,
        lines: [`${names.join(', ')} 对同一个 key 落在同一个槽位`, '两组实验完全相关，A/B 的独立性假设失效'],
        detail: { salt, flags: names },
      }),
    );
  }

  // ---- 互斥组 ----
  for (const layer of bundle.layers) {
    const members = layer.flags.map((n) => perFlag.find((r) => r.flag.flag === n));
    const salts = new Set(members.map((m) => m.flag.salt));
    const idx = bundle.flags.findIndex((f) => f.flag === layer.flags[0]);
    if (salts.size > 1) {
      findings.push(
        make('TP051', { ...bundle.flags[idx], flagIndex: idx }, {
          ruleIndex: -1,
          headline: `互斥组 ${layer.name} 的 flag 盐不一致，互斥性无法由槽位保证`,
          lines: [`盐：${members.map((m) => `${m.flag.flag}=${JSON.stringify(m.flag.salt)}`).join('，')}`, '互斥承诺只能靠同一槽位空间切段来兑现'],
          detail: { layer: layer.name, flags: layer.flags, salts: [...salts], kind: 'salt-mismatch' },
        }),
      );
      continue;
    }
    const sets = members.map((m) => activeSlots(m.flag, m.reachable));
    for (let a = 0; a < members.length; a += 1) {
      for (let b = a + 1; b < members.length; b += 1) {
        const inter = [...sets[a]].filter((x) => sets[b].has(x));
        if (inter.length === 0) continue;
        findings.push(
          make('TP051', { ...bundle.flags[idx], flagIndex: idx }, {
            ruleIndex: -1,
            headline: `互斥组 ${layer.name} 内 ${members[a].flag.flag} 与 ${members[b].flag.flag} 槽位重叠`,
            lines: [`重叠 ${inter.length}/${members[a].flag.buckets} 个槽位，例如 ${inter[0]}`, '同一个 key 会同时进入两个实验，互斥承诺是假的'],
            detail: { layer: layer.name, a: members[a].flag.flag, b: members[b].flag.flag, overlap: inter.length, sample: inter[0] },
          }),
        );
      }
    }
  }

  // ---- 分布均匀性（统计判定，显式开启才跑）----
  // probe 默认就是 slotOf。留这个口子有两个用处：一是让 TP060 有可证伪的输入
  // （否则拿本项目自己的 murmur3 永远测不出不均匀），二是别人可以用它校验自己的哈希实现。
  if (options.uniformity > 0) {
    const N = options.uniformity;
    const K = 100;
    for (const r of perFlag) {
      if (!r.flag.rules.some((x) => x.kind === 'rollout')) continue;
      const bins = new Array(K).fill(0);
      for (let i = 0; i < N; i += 1) {
        const slot = options.probe(r.flag.salt, `probe-${i}`, r.flag.buckets);
        bins[Math.min(K - 1, Math.floor((slot * K) / r.flag.buckets))] += 1;
      }
      const expected = new Array(K).fill(N / K);
      const chi = chiSquare(bins, expected);
      const crit = chiSquareCritical(K - 1, Z_ALPHA_0001);
      if (chi > crit) {
        findings.push(
          make('TP060', r.flag, {
            ruleIndex: -1,
            headline: `${r.flag.flag} 的槽位分布不均匀（统计判定）`,
            lines: [`N=${N}，K=${K} 桶，χ²=${chi.toFixed(2)}，α=0.001 临界值 ${crit.toFixed(2)}`, '这只说明样本不像均匀分布，不构成「不均匀」的证明'],
            detail: { flag: r.flag.flag, n: N, k: K, chi, critical: crit, alpha: 0.001 },
          }),
        );
      }
    }
  }

  findings.sort(byCause);

  return {
    source: bundle.source,
    flags: perFlag,
    layers: bundle.layers,
    findings,
  };
}
