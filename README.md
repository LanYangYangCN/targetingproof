# targetingproof

**证明 feature flag 的定向规则里没有死规则、没有被遮蔽的变体、没有会被重新洗牌的斜坡——给出定理，不是抽样。**

零依赖 · 离线可跑 · Node ≥ 20 · MIT

---

## 它解决什么问题

feature flag 的定向规则是**按顺序第一条匹配就赢**（first-match）。这个语义有一个很贵的副作用：

- 你把一条规则从「`plan=pro`」放宽成「`plan=pro` 或 `country=CN`」，它就会**抢走**后面某条规则的流量。没有任何报错，那条规定还在配置里，看起来也在生效。
- 你写了两条规则，第一条的条件包含了第二条的全部条件。第二条从此**永远匹配不到**。它躺在配置里，让人以为「这块已经被处理了」。
- 你把斜坡（rollout）写成按 `slot % 2` 分组。现在把 10% 调到 20%，**老用户会被重新洗牌**——不是「只加人」，实验组被污染，依然没有任何报错。
- 两个 flag 用了同一个盐（salt）。同一个用户在两个实验里落同一个槽位，两组实验**完全相关**，A/B 的独立性假设是假的。
- 你声明了 `beta` 变体，但它的权重取整后是 0 个槽位。配置里看起来有 A/B/C 三组，实际只有两组在跑。

这些问题的共同点是：**配置能通过 JSON 校验、能被 SDK 正常加载、能跑出流量，但行为和作者以为的不一样。**

抽样测试抓不住它们——「我用 1000 个用户测过，没发现问题」不能证明「这条规则永远匹配不到」。`targetingproof` 换了一条路：把属性域补成**封闭的有限域**，然后穷举。于是「匹配集为空」是一个可判定的定理，不是一次抽样结果。

---

## 凭什么给「定理」

关键在域的构造。给每个属性**追加一个哨兵值** `OTHER`（内部用 `\u0000`），代表「声明取值之外的一切」：

```
attributes.country = ["CN", "US"]
  → 域 = { CN, US, <other> }        ← 任何真实用户都必然落在这三者之一
```

`<other>` 让域变成**有限且封闭**的上下文集合，于是三件事同时成立：

1. `country × plan` 只有 3 × 3 = 9 个上下文，可以**全部枚举**。不需要抽样，不需要生成随机用户。
2. 规则匹配集为空 ⟺ 这条规则永远拿不到流量。这是定理，不是测试结论。
3. 「这条规则抢走了后面多少流量」是精确计数，不是估算。

代价也要说清楚：如果 `attributes` 漏了一个线上真会出现的取值，那个取值会被折叠进 `<other>`，结论就不再覆盖它。所以工具必须先把「规则里写了一个没声明的取值」拦下来（TP010），并且在这种情况下**拒绝下全域结论**——退出码 3，而不是 0。

---

## 快速开始

```bash
git clone https://github.com/LanYangYangCN/targetingproof.git
cd targetingproof
node bin/targetingproof.mjs check examples/fixtures/flags-shadowed.json
```

不需要 `npm install`：这个项目**没有任何运行时依赖**，也不需要构建。

看一遍完整演示（5 个场景、21 条断言，不用测试框架）：

```bash
npm run demo
```

---

## 它长什么样

### 一条永远跑不到的规则

4 条规则，看起来都有用。第 4 条 `internal-again` 的条件被第 1 条 `internal` 完全包含：

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-shadowed.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-shadowed.json

flag checkout-v2
  域 country×plan = 12 个上下文
  桶 10000 · 变体 off, on, beta · 默认 off · 规则 4 条
  error       TP012 死规则：internal-again 永远匹配不到
    被 internal 完全覆盖（3/12 个上下文）
    示例：country=CN, plan=internal
  warn        TP013 部分遮蔽：cn 有 1/4 个上下文被更早的规则抢走
    抢走者 internal，示例：country=CN, plan=internal
    实际能拿到 3/12 个上下文
  warn        TP013 部分遮蔽：pro 有 1/3 个上下文被更早的规则抢走
    抢走者 cn，示例：country=CN, plan=pro
    实际能拿到 2/12 个上下文
  info        TP040 有 4/12 个上下文落到默认值 off
    示例：country=US, plan=free

判定 violated · 问题 4 个（critical 0 / error 1 / warn 2 / info 1 / undecidable 0）· 退出码 1
```

`TP012` 是死规则（它一条流量也拿不到），`TP013` 是部分遮蔽（还能拿到一部分，但比你以为的少），`TP040` 只是提醒你「这些人会落到默认值」——它是 info，不是错。

### 斜坡被交错分配

有人把 50/50 的斜坡写成了「偶数槽位给 on、奇数给 off」：

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-interleaved.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-interleaved.json

flag pricing-v3
  域 plan = 3 个上下文
  桶 100 · 变体 off, on · 默认 off · 规则 1 条
  critical    TP022 规则 even-split 的斜坡槽位不连续
    变体被切成多段：on, off
    调高总流量时老用户会被重新洗牌，而且不会有任何报错

flag search-v2
  域 plan = 3 个上下文
  桶 100 · 变体 off, on · 默认 off · 规则 1 条
  critical    TP022 规则 gap 的斜坡槽位不连续
    槽位没有归属：40..49
    调高总流量时老用户会被重新洗牌，而且不会有任何报错

判定 violated · 问题 2 个（critical 2 / error 0 / warn 0 / info 0 / undecidable 0）· 退出码 1
```

两种坏法被分开报：`pricing-v3` 的变体被**切成多段**（`split`），`search-v2` 有一整段槽位**没有归属**（`gaps`）。混成一句「斜坡不连续」会让人找错地方。

### 证据不足时，不给结论

规则里写了 `country=FR`，但 `attributes.country` 只声明了 `CN`：

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-undeclared.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-undeclared.json

flag geo
  域 country = 2 个上下文
  桶 10000 · 变体 off, on · 默认 off · 规则 1 条
  undecidable TP010 规则 fr 用了未声明的取值：country=FR
    域是按 attributes 闭包构造的，这些取值在域里不存在
    无法判断是死条件还是声明漏了值

判定 inconclusive · 问题 1 个（critical 0 / error 0 / warn 0 / info 0 / undecidable 1）· 退出码 3
```

判定是 `inconclusive`，退出码 **3**。注意它**没有**顺手报「有 1/2 个上下文落到默认值」——前提被破坏之后，覆盖率和变体可达性就不再是定理，只是「已看过的那部分」。把这种半成品结论混进报告，比不报更危险。

### 干净的配置

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-clean.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-clean.json

flag checkout-v2
  域 country×plan = 9 个上下文
  桶 10000 · 变体 off, on · 默认 off · 规则 1 条

判定 proven · 问题 0 个（critical 0 / error 0 / warn 0 / info 0 / undecidable 0）· 退出码 0
```

### 跨 flag：共用盐 + 互斥组重叠

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-salt.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-salt.json

flag exp-a
  域 plan = 3 个上下文
  桶 1000 · 变体 off, on · 默认 off · 规则 1 条
  error       TP050 2 个 flag 共用同一个盐 "shared-salt"
    exp-a, exp-b 对同一个 key 落在同一个槽位
    两组实验完全相关，A/B 的独立性假设失效
  error       TP051 互斥组 checkout 内 exp-a 与 exp-b 槽位重叠
    重叠 100/1000 个槽位，例如 900
    同一个 key 会同时进入两个实验，互斥承诺是假的

flag exp-b
  域 plan = 3 个上下文
  桶 1000 · 变体 off, on · 默认 off · 规则 1 条

判定 violated · 问题 2 个（critical 0 / error 2 / warn 0 / info 0 / undecidable 0）· 退出码 1
```

### 权重和不是 100

```bash
node bin/targetingproof.mjs check examples/fixtures/flags-weights.json
```

```text
targetingproof 0.1.0 · check
配置 examples/fixtures/flags-weights.json

flag billing-v2
  域 plan = 3 个上下文
  桶 1000 · 变体 off, on, beta · 默认 off · 规则 1 条
  error       TP020 规则 split 的权重和是 99.99，不是 100
    权重和差 0.01 个百分点，1/1000 个槽位没有归属
  warn        TP023 规则 split 的 off 槽位数有取整偏差
    权重 33.33% × 1000 桶 = 333.3，实际分到 333
  warn        TP023 规则 split 的 on 槽位数有取整偏差
    权重 33.33% × 1000 桶 = 333.3，实际分到 333
  warn        TP023 规则 split 的 beta 槽位数有取整偏差
    权重 33.33% × 1000 桶 = 333.3，实际分到 333

判定 violated · 问题 4 个（critical 0 / error 1 / warn 3 / info 0 / undecidable 0）· 退出码 1
```

`33.33 × 3 = 99.99`，在 1000 桶下是 **1 个整槽位**没归属（`1/1000`），不是 `0.01%` 个槽位。这两个百分比差 10 倍——把权重缺口当成槽位缺口写进报告，读者一核对就不信整份报告了。

### 单点解析：报告说被遮蔽了，自己核一遍

```bash
node bin/targetingproof.mjs resolve examples/fixtures/flags-clean.json --at country=CN,plan=pro --key user-1
```

```text
targetingproof 0.1.0 · resolve
配置 examples/fixtures/flags-clean.json
flag checkout-v2 · 上下文 country=CN, plan=pro

命中 规则 ramp（第 1 条）
桶位 6665/10000
变体 off（段 0..8999）
```

`resolve` 把判定路径摊开：命中哪条规则、落在哪个桶、属于哪个段。不给 `--key` 时它只说「取决于桶位」，不猜。

### 查一条规则

```bash
node bin/targetingproof.mjs explain TP012
```

```text
TP012 · error · 死规则

为什么
  在 first-match 语义下，前面所有规则已经覆盖了它的全部匹配空间，它一条流量也拿不到。它的存在会让人以为这里被检查过了，而实际上永远不会执行。

怎么修
  删掉它；或者把它的条件收窄到前面规则没覆盖的部分；如果它本该优先，就把它移到前面。
```

### 列出全部规则

```bash
node bin/targetingproof.mjs rules
```

```text
targetingproof 0.1.0 · rules

TP010  undecidable 规则引用了未声明的取值
TP032  undecidable 规则引用了未声明的属性
TP011  error       条件对任何上下文都不成立
TP030  critical    指向未声明的变体
TP031  error       没有默认变体
TP020  error       斜坡权重和不是 100
TP021  error       权重非法
TP022  critical    斜坡槽位不连续
TP023  warn        槽位分配有取整偏差
TP024  info        斜坡的实际占比小于声明占比
TP012  error       死规则
TP013  warn        部分遮蔽
TP014  warn        变体不可达
TP040  info        存在落到默认值的上下文
TP050  error       两个 flag 共用同一个盐
TP051  error       互斥组内的 flag 槽位重叠
TP060  warn        槽位分布不均匀（统计判定）

17 条规则
```

---

## 规则表

共 17 条规则。

| 编号 | 严重度 | 说明 |
| --- | --- | --- |
| TP010 | undecidable | 规则引用了未声明的取值 |
| TP032 | undecidable | 规则引用了未声明的属性 |
| TP011 | error | 条件对任何上下文都不成立 |
| TP030 | critical | 指向未声明的变体 |
| TP031 | error | 没有默认变体 |
| TP020 | error | 斜坡权重和不是 100 |
| TP021 | error | 权重非法 |
| TP022 | critical | 斜坡槽位不连续 |
| TP023 | warn | 槽位分配有取整偏差 |
| TP024 | info | 斜坡的实际占比小于声明占比 |
| TP012 | error | 死规则 |
| TP013 | warn | 部分遮蔽 |
| TP014 | warn | 变体不可达 |
| TP040 | info | 存在落到默认值的上下文 |
| TP050 | error | 两个 flag 共用同一个盐 |
| TP051 | error | 互斥组内的 flag 槽位重叠 |
| TP060 | warn | 槽位分布不均匀（统计判定） |

**报告按因果序排，不按编号排。** 前提问题（TP010/TP032）永远排在结构问题（TP020/TP022）前面，结构问题排在可达性问题（TP012/TP013）前面。第一个问题就是最上游的问题——按编号排会让人照着第一条症状去修错地方。

`undecidable` 是特殊的：它表示「这条规则的可达性无法判定」，会连带把整份报告的结论降为 `inconclusive`。

---

## 退出码

| 码 | 结论 | 含义 |
| --- | --- | --- |
| 0 | proven | 所有结论都成立 |
| 1 | violated | 发现问题（critical / error / warn 任一） |
| 2 | usage | 配置或参数本身不合法 |
| 3 | inconclusive | 证据不足：域的前提被破坏，或域太大无法穷举 |

四个码对应三种「红」，语义必须分开：**「你写错了」（2）、「你的配置有问题」（1）、「我证明不了」（3）** 是三种完全不同的处置方式。把 3 并进 0 是灾难——那等于把「没证明完」当成「没问题」。

`TP040` / `TP024` 是 `info`，单独出现时**不会**让结论变成 `violated`。

---

## 配置格式

```json
{
  "flag": "checkout-v2",
  "salt": "checkout-v2",
  "buckets": 10000,
  "attributes": { "country": ["CN", "US"], "plan": ["free", "pro"] },
  "variants": ["off", "on"],
  "default": "off",
  "rules": [
    { "id": "internal", "when": { "plan": ["internal"] }, "variant": "beta" },
    { "id": "ramp", "when": {}, "rollout": [{ "variant": "off", "weight": 90 }, { "variant": "on", "weight": 10 }] }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `flag` | 是 | flag 名，唯一 |
| `salt` | 否 | 槽位空间的盐，缺省等于 flag 名 |
| `buckets` | 否 | 桶数，缺省 10000，必须 ≥ 2 |
| `attributes` | 否 | `{ 属性名: [取值...] }`，域大小 = ∏(n_i + 1) |
| `variants` | 是 | 变体名数组，非空、不重复 |
| `default` | 否 | 默认变体名；没有它时，未覆盖的流量会落到 SDK 的隐式兜底 |
| `rules` | 否 | 规则数组，**按顺序 first-match** |

规则二选一：

- `variant`：命中就给固定变体。
- `rollout`：斜坡。两种写法，**语义不同，不能混用**：
  - `weights` 形式：`[{ variant, weight }]`，权重按百分比累加切段。**这是安全形式**——切段在构造上必然连续。
  - `ranges` 形式：`[{ variant, from, to }]`，`to` 开区间。这是**唯一能表达「交错分配」的写法**，也正是需要被拦下来的那种配置。

`when` 只有两种取值语义：

- `"*"`：该属性不设限（**连 `<other>` 也匹配**）。
- `["a", "b"]`：该属性必须命中其中之一（`<other>` **不匹配**——这正是漏声明取值的典型症状）。

多个 flag 用 `{ "flags": [...], "layers": [{ "name": "...", "flags": ["a", "b"] }] }` 包起来。`layers` 是互斥组：组内 flag 的活跃槽位必须两两不相交。

**不认识的字段一律报错。** 这是刻意的取舍：把 `rollout` 写成 `rollouts` 时，忽略它会安静地当成「一条没有变体的规则」，然后报一堆下游症状。宁可第一次运行就红，也不要绿得没有依据。

---

## 架构

```
配置 JSON
   │
   ├─ config.mjs ── 白名单校验 + 规范化（不认识的字段直接报错）
   │      │
   │      └─ universe.mjs ── 封闭有限域：每个属性追加 OTHER 哨兵
   │             │
   │             └─ enumerateDomain ── 笛卡尔积（顺序确定，witness 可复现）
   │
   ├─ when.mjs ──── 匹配语义（两条）+ 静态诊断（三个独立信号）
   ├─ rollout.mjs ─ 槽位图：切段 / 空档 / 重叠 / 多段 / 段序
   ├─ hash.mjs ──── murmur3 x86_32（槽位函数）
   │
   └─ analyze.mjs ─ 一次枚举 → 全部可达性结论
          │            文案与数据同时生成（finding.headline / lines）
          │
          ├─ verdict.mjs ─ 结论与退出码（证据不足不能落进「没问题」）
          └─ report.mjs ── 只排版，不判断
```

三条不变量贯穿全项目：

1. **域是封闭的。** 域里没有抽样、没有随机、没有「测了 N 个用户」。域超上限（缺省 100 万上下文）就抛 `DomainTooLarge`，退出 3——**绝不退化成抽样**，退化了就不是证明。
2. **结论只来自枚举或精确算术。** 唯一的例外是 TP060（卡方检验），它在报告里被明确标成「统计判定」，默认不跑，必须显式 `--uniformity N` 才启用。
3. **文案与数据同源。** `finding.headline` / `finding.lines` 在分析器里随数据一起生成，渲染器只负责缩进与对齐。这样就不存在「生产者写 `detail.buckets`、渲染器读 `detail.mismatches`」那种键名对不上、结论和数字全对但屏幕上少一行的坏情况。

为什么选 murmur3 x86_32 而不是 FNV-1a：槽位取的是 `hash % buckets`，也就是**低位**。FNV-1a 的低位分布很差。这个项目里既然有一条 TP060 在检查别人的分布，自己就得先过得了它——20 万 key 落 100 桶，χ² = 98.07，低于 α=0.001 的临界值 148.29。

---

## 与近邻的差别

这一节必须写清楚，否则就是过度声称。

| 近邻 | 它做什么 | 本项目的差别 |
| --- | --- | --- |
| `flagproof`（GitHub 上有 5 个同名 0★ 仓） | 全部是 Flagsmith 专用的一次性脚本 | 本项目是 SDK 无关的配置审计器，输入是通用 JSON |
| `RomanFedytskyi/flagbench` | 用 property-based testing 验证 resolver 的**正确性**（确定性、兜底） | 本项目不问「resolver 实现对不对」，问「**配置本身**能不能达成作者以为的效果」 |
| Batfish / 防火墙规则分析 | 用 BDD 做 ACL 的精确集合差，判定规则遮蔽与不可达 | **机制同源，对象不同**：本项目把「规则遮蔽分析」搬到 feature flag 定向，并且利用 flag 属性域天然有限这一点，用**穷举**取代 BDD——得到的是定理，不是符号执行 |
| 各家 flag 平台的「规则冲突提示」 | 只做两两条件的语法级交集检查 | 本项目算的是**整个域上的精确计数**（谁抢走多少、还剩多少），并且管斜坡连续性、盐独立性、互斥组 |

`targetingproof` 这个名字在 npm 与 GitHub 上都是 0 命中；`targeting rules overlap` 同样 0 命中。命名没有撞车，但**机制**确实来自 ACL 分析——这一点主动披露，不假装是新发明。

---

## 已知边界

诚实列出来，因为它们决定了这份报告能信到什么程度：

1. **只证明声明域内的性质。** `attributes` 漏了线上真会出现的取值，那个取值会被折叠进 `<other>`。TP010 只能拦下「规则里写出来的未声明取值」，拦不住「规则里没写、但线上真的存在」的取值。域写全，是这个工具给出定理的前提。
2. **不模拟各语言 SDK 的哈希实现。** 槽位只用于「斜坡切段是否连续」和「互斥组是否重叠」的判定，不用于「某个用户在线上会命中哪个变体」的对齐。`resolve --key` 用的是本项目的 murmur3，换 SDK 后槽位会不同——它验证的是**段结构**，不是线上值。
3. **TP060 是统计判定，不是证明。** 它只能说「这个哈希在这个样本量下不像均匀」，不能说「它不均匀」。所以它默认不跑，并且文案里带着这句限定。
4. **first-match 语义。** 不支持「按权重选规则」、不支持「条件里引用另一个 flag 的求值结果」。这类语义会让可达性变成不可判定问题，本项目选择不支持而不是给一个错的结论。
5. **域上限 100 万上下文。** 超了就退出 3，不抽样、不近似。5 个属性各 10 个取值就是 11^5 ≈ 16 万，还在范围内；再大就需要收窄 `attributes`，或用 `--max-domain` 显式放宽并接受耗时。

---

## 数量

| 项 | 数量 |
| --- | --- |
| 规则 | 17 |
| 用例 | 117 |
| 夹具 | 9 |
| 模块 | 14 |
| 导出 | 55 |

这张表由 `npm run sync` 与实现逐项对账——数字不是写在这里给人看的，是被检查的。正文刻意不重复这些数字：重复的数字会漂移，只留一处，漂移才是可见的。

---

## 开发

```bash
npm test              # 单元 + CLI 端到端（零依赖）
npm run demo          # 5 个场景、21 条断言，不用测试框架
npm run sync          # README ↔ 实现逐项对账（9 项）
npm run check:readme  # README 里每条命令实跑，示例输出逐字节比对
npm run mutate        # 变异测试：先断言基线全绿，再注入违反，断言红在预期那一行
```

三道门的分工：

- `npm test` 保证**行为**对。
- `npm run sync` 保证**说法**对（README 的数字、规则表、退出码表、npm 脚本都与实现一致）。
- `npm run check:readme` 保证**示例**对（README 里的输出不是手抄的，是跑出来的）。
- `npm run mutate` 保证**测试有强度**（用例全绿只说明断言都过了，不说明断言抓得住错误）。

### 目录

```
src/            14 个模块（rules / universe / when / hash / rollout / config /
                analyze / verdict / report / resolve / stats / cli / version / index）
bin/            CLI 入口
examples/       9 个夹具 + demo.mjs
test/           单元 + CLI 端到端用例
scripts/        三个对账脚本（sync / check:readme / mutate）
```

---

## License

MIT
