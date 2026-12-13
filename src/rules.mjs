// 规则表：本项目唯一的「结论词表」。
//
// causeOrder 是**因果序**，不是编号序。报告按它排序，所以第一个问题永远是
// 「上游前提」而不是「下游症状」。数字断点就是层次：
//   10-12 前提（声明本身不完整，证明做不了）
//   20-23 结构（单条规则/斜坡自身坏了）
//   30-31 引用（指向不存在的东西）
//   50-52 可达（first-match 语义下拿不到流量）
//   60    覆盖（落到默认）
//   70-71 跨 flag（盐、互斥组）
//   80    统计（不是证明，单独标注）
export const RULES = [
  {
    code: 'TP010',
    severity: 'undecidable',
    causeOrder: 10,
    title: '规则引用了未声明的取值',
    why: '规则里的取值不在 attributes 声明的取值集合里，也不在 <other> 里。域是按声明闭包构造的，所以这个取值在域中根本不存在——它到底是死条件，还是声明漏了一个值，本工具无法判断。',
    fix: '把该取值补进 attributes（如果线上真的会出现），或者从规则里删掉（如果是笔误）。',
  },
  {
    code: 'TP032',
    severity: 'undecidable',
    causeOrder: 12,
    title: '规则引用了未声明的属性',
    why: 'when 里的属性名不在 attributes 里。域里没有这个维度，无法枚举它的取值，因此这条规则的可达性不可判定。',
    fix: '在 attributes 里声明该属性及其取值集合，或者修正属性名拼写。',
  },
  {
    code: 'TP011',
    severity: 'error',
    causeOrder: 20,
    title: '条件对任何上下文都不成立',
    why: '某个属性的取值列表是空数组（when.plan: []），于是这条规则对域里任何上下文都不成立。它和「被前面的规则遮蔽」是两件事：即使把它移到第一条，它依然匹配不到任何东西。（注意 JSON 对象里重复的属性键会被 JSON.parse 合并，所以「同一属性要求两个不相交取值」这种写法根本到不了这里。）',
    fix: '把取值补进数组；如果这条规则本来就不该存在，直接删掉。',
  },
  {
    code: 'TP030',
    severity: 'critical',
    causeOrder: 30,
    title: '指向未声明的变体',
    why: '规则或默认值给出的变体名不在 variants 里。命中这条规则的流量会拿到一个 SDK 不认识的变体名，通常表现为静默回落到默认值——也就是你以为 A 组在跑，实际全部落在对照组。',
    fix: '把变体名改成 variants 里的一个，或者把它加进 variants。',
  },
  {
    code: 'TP031',
    severity: 'error',
    causeOrder: 31,
    title: '没有默认变体',
    why: '存在没有被任何规则匹配的上下文，而配置里没有 default。这些流量会落到 SDK 的隐式兜底上，各语言 SDK 的兜底并不一致。',
    fix: '显式写 default，或者补一条覆盖剩余空间的规则。',
  },
  {
    code: 'TP020',
    severity: 'error',
    causeOrder: 40,
    title: '斜坡权重和不是 100',
    why: '权重是按百分比解释的。和小于 100 时尾部槽位没有归属，大于 100 时尾部变体被静默截断——两种情况下实际流量分布都和你写的数字不同。',
    fix: '把权重调到和恰好为 100。',
  },
  {
    code: 'TP021',
    severity: 'error',
    causeOrder: 41,
    title: '权重非法',
    why: '权重必须是正的有限数。0 或负数会让某个变体一个槽位都拿不到，NaN/Infinity 会让槽位计算变成 NaN，最终整段斜坡落到未定义行为。',
    fix: '给每个变体一个大于 0 的有限权重；确实要停用某个变体就把它从 rollout 里删掉。',
  },
  {
    code: 'TP022',
    severity: 'critical',
    causeOrder: 42,
    title: '斜坡槽位不连续',
    why: '斜坡必须把 [0, buckets) 按声明顺序切成连续段。一旦某个变体的槽位被切开或交错（例如按 slot % 2 分配），调高总流量就不再是「只加人」——老用户会被重新洗牌，实验组被污染，而且没有任何报错。',
    fix: '用累加权重切段（本项目 allocateSlots 的做法），不要用取模或哈希低位做变体判定。',
  },
  {
    code: 'TP023',
    severity: 'warn',
    causeOrder: 43,
    title: '槽位分配有取整偏差',
    why: '某个权重乘以 buckets 不是整数，实际分到的槽位数与声明权重有偏差。偏差通常小于一个槽位，但在小 buckets（例如 100）下会变成肉眼可见的百分比误差。',
    fix: '把 buckets 调大（10000 起），或把权重调成 buckets 的整数分之几。',
  },
  {
    code: 'TP024',
    severity: 'info',
    causeOrder: 44,
    title: '斜坡的实际占比小于声明占比',
    why: '斜坡只作用在「前面的规则没拿走」的那部分上下文上。权重是**剩余流量**的百分比，不是全量流量的百分比，所以一条 10% 的斜坡挂在一条 50% 的规则后面，实际只覆盖 5% 的用户。这是只有把整个域枚举一遍才能算出来的数字。',
    fix: '如果目标就是全量的 10%，把斜坡放到第一条；如果本来就要作用在剩余流量上，忽略即可。',
  },
  {
    code: 'TP012',
    severity: 'error',
    causeOrder: 50,
    title: '死规则',
    why: '在 first-match 语义下，前面所有规则已经覆盖了它的全部匹配空间，它一条流量也拿不到。它的存在会让人以为这里被检查过了，而实际上永远不会执行。',
    fix: '删掉它；或者把它的条件收窄到前面规则没覆盖的部分；如果它本该优先，就把它移到前面。',
  },
  {
    code: 'TP013',
    severity: 'warn',
    causeOrder: 51,
    title: '部分遮蔽',
    why: '这条规则只有一部分匹配空间能拿到，其余被更早的规则抢先。这可能是刻意的优先级设计，也可能是把规则写宽了——两种情况下「这条规则覆盖了多少流量」都和作者以为的不同。',
    fix: '确认优先级是刻意的；如果不是，把条件收窄，或者调整规则顺序。',
  },
  {
    code: 'TP014',
    severity: 'warn',
    causeOrder: 52,
    title: '变体不可达',
    why: '这个变体声明了，但没有任何可达规则或默认值能产出它（或者它的权重在取整后是 0 个槽位）。配置里看起来有 A/B 两组，实际只有一组在跑。',
    fix: '检查权重是否被取整吃掉，或者把该变体挂到一条能真正匹配的规则上。',
  },
  {
    code: 'TP040',
    severity: 'info',
    causeOrder: 60,
    title: '存在落到默认值的上下文',
    why: '有些上下文没有被任何规则匹配，会拿到 default。默认值通常就是「关」，所以这未必是 bug，但它是「这条 flag 实际覆盖了多少人」的分母。',
    fix: '如果这是有意的，忽略即可；如果不是，补一条规则。',
  },
  {
    code: 'TP050',
    severity: 'error',
    causeOrder: 70,
    title: '两个 flag 共用同一个盐',
    why: '槽位由 hash(salt + key) 决定。两个 flag 用同一个盐时，同一个用户在两个 flag 里落在同一个槽位——两组实验完全相关，A/B 结果的独立性假设直接失效。',
    fix: '给每个 flag 一个唯一的盐（默认用 flag 名就够了，别手写同一个字符串）。',
  },
  {
    code: 'TP051',
    severity: 'error',
    causeOrder: 71,
    title: '互斥组内的 flag 槽位重叠',
    why: '互斥组承诺「一个用户最多进一个实验」。如果两个 flag 的斜坡段在槽位空间上相交，同一个用户会同时命中两个实验，互斥承诺是假的。',
    fix: '把互斥组的槽位切成不相交的段，或者让每个 flag 用独立的盐并接受相关性代价。',
  },
  {
    code: 'TP060',
    severity: 'warn',
    causeOrder: 80,
    title: '槽位分布不均匀（统计判定）',
    why: '用 N 个合成 key 落到 K 个桶做卡方检验，偏离均匀分布超过 α=0.001 的临界值。注意这一条是**统计判定**，不是证明：它只能说明「这个哈希在这个样本量下不像均匀」，不能证明它不均匀。',
    fix: '换一个雪崩性更好的哈希（本项目的 murmur3_32 就是），或者别用 hash % 小质数 做槽位。',
  },
];

export const SEVERITIES = ['critical', 'error', 'warn', 'info', 'undecidable'];

export const VERDICTS = {
  PROVEN: 'proven',
  VIOLATED: 'violated',
  INCONCLUSIVE: 'inconclusive',
  USAGE: 'usage',
};

// 结论 → 退出码。一个结论一个码，不允许两个结论共用一个码：
// 共用之后，「退出 1」到底是被判违规还是证据不足，读日志的人只能猜。
// 键用的是结论的**值**（'proven'），不是常量名——常量名和值混用会让 exitOf 静默返回 undefined。
export const EXIT_CODES = {
  [VERDICTS.PROVEN]: 0,
  [VERDICTS.VIOLATED]: 1,
  [VERDICTS.USAGE]: 2,
  [VERDICTS.INCONCLUSIVE]: 3,
};

export const EXIT = {
  PROVEN: EXIT_CODES[VERDICTS.PROVEN],
  VIOLATED: EXIT_CODES[VERDICTS.VIOLATED],
  USAGE: EXIT_CODES[VERDICTS.USAGE],
  INCONCLUSIVE: EXIT_CODES[VERDICTS.INCONCLUSIVE],
};

export function ruleOf(code) {
  return RULES.find((r) => r.code === code) ?? null;
}
