# 架构

## 一句话

把「属性 → 声明取值」补成**封闭的有限域**，然后穷举。于是「这条规则永远匹配不到」是定理，不是抽样结果。

---

## 数据流

```
配置 JSON
   │
   ├─ config.mjs      白名单校验 + 规范化。不认识的字段直接报错，不静默忽略。
   │      │
   │      └─ universe.mjs    封闭有限域：每个属性追加 OTHER 哨兵
   │             │
   │             └─ enumerateDomain    笛卡尔积，顺序确定（witness 可复现）
   │
   ├─ when.mjs        匹配语义（只有两条）+ 静态诊断（三个独立信号）
   ├─ rollout.mjs     槽位图：切段 / 空档 / 重叠 / 多段 / 段序
   ├─ hash.mjs        murmur3 x86_32（槽位函数）
   │
   └─ analyze.mjs     一次枚举 → 全部可达性结论
          │              文案与数据同时生成（finding.headline / finding.lines）
          │
          ├─ verdict.mjs    结论与退出码
          └─ report.mjs     只排版，不判断
```

`resolve.mjs` 是旁路：给定上下文（和可选的 key），把判定路径摊开——命中哪条规则、落在哪个桶、属于哪个段。它不参与 `check` 的结论，只用于对账。

---

## 三条不变量

### 1. 域是封闭的

`universe.mjs` 给每个属性追加哨兵 `OTHER = '\u0000'`，代表「声明取值之外的一切」。`attributes.country = ["CN","US"]` 的域是 `{CN, US, <other>}`，任何真实用户必然落在这三者之一。

于是 `size = ∏(n_i + 1)`，可以全部枚举。**没有抽样、没有随机、没有「测了 N 个用户」。**

域超过上限（缺省 100 万上下文）时抛 `DomainTooLarge`，CLI 退出 3。**绝不退化成抽样**——退化了就不是证明，只是换了个说法的测试。

代价写在 README 的「已知边界」里：`attributes` 漏了线上真会出现的取值，那个取值会被折叠进 `<other>`。所以 TP010 必须在域构造之后、结论之前把「规则里写出的未声明取值」拦下来，并把整份报告降为 `inconclusive`。

### 2. 结论只来自枚举或精确算术

唯一的例外是 TP060（卡方检验）。它在报告里被明确标成「统计判定」，默认不跑，必须 `--uniformity N` 显式启用，且文案里带着「这只说明样本不像均匀分布，不构成证明」。

`analyzeFlag` 里有一处**内部自检**：一条没有被诊断为不可满足的规则，如果枚举下来一格都没命中，就抛 `AnalyzeError`（退出 3）。因为那意味着诊断漏了一种不可满足的形状——这时候给结论一定是错的，宁可说「内部不一致」。

### 3. 文案与数据同源

`finding.headline` / `finding.lines` 在**分析器**里随数据一起生成，`report.mjs` 只负责缩进与对齐。

这是踩过坑之后的设计。反例是「生产者把明细放在 `detail.buckets`、渲染器读 `detail.mismatches`」：字段名对不上时，结论不变、退出码不变、数字不变，只有屏幕上少一行。单元测试看对象看不出来，只有逐字节比对 README 才抓得住。

让文案跟着数据生成，就不存在第二个键名契约。

---

## 逐个模块

### `rules.mjs`

共 17 条规则，唯一的「结论词表」。每条有 `code` / `severity` / `causeOrder` / `title` / `why` / `fix`。

`causeOrder` 是**因果序，不是编号序**：

| 区间 | 层次 |
| --- | --- |
| 10–12 | 前提（声明本身不完整，证明做不了） |
| 20–23 | 结构（单条规则 / 斜坡自身坏了） |
| 30–31 | 引用（指向不存在的东西） |
| 40–44 | 斜坡 |
| 50–52 | 可达（first-match 下拿不到流量） |
| 60 | 覆盖（落到默认） |
| 70–71 | 跨 flag（盐、互斥组） |
| 80 | 统计（不是证明，单独标注） |

报告按 `causeOrder` 排序，所以**第一个问题永远是最上游的问题**。按编号排会让人照着第一条症状去修错地方：`TP022`（编号 22）排在 `TP010`（编号 10）前面纯属巧合，而真正该先修的是「域的前提被破坏」。

`EXIT_CODES` 的键用的是结论的**值**（`'proven'`），不是常量名。混用会让 `exitOf` 静默返回 `undefined`——这个 bug 真的发生过，而且是在所有夹具一跑就崩的时候才暴露的。

### `universe.mjs`

`buildDomain(attributes)` → `{ names, values, size }`。属性名排序，`values[name]` 末尾追加 `OTHER`。

`enumerateDomain(domain)`：按属性名顺序做笛卡尔积，第一个属性最外层。顺序必须确定，否则报告里的「示例上下文」每次跑都不一样。

`formatContext(ctx, domain)` 用 `labelOf` 把哨兵显示成 `<other>`，不泄漏 `\u0000`。

### `when.mjs`

匹配语义只有两条，写死并被打包在测试里：

1. 值是字符串 `"*"` → 该属性不设限（**连 `<other>` 也匹配**）。
2. 值是字符串数组 → 该属性必须命中其中之一（**`<other>` 不匹配**）。

第 2 条是「死规则」结论成立的前提：一条只列了具体取值的规则，对未声明取值是不匹配的，而漏声明取值正是最常见的症状。

`diagnoseWhen` 返回三个**互相独立**的信号：`undeclaredAttrs`（TP032）、`undeclaredValues`（TP010）、`emptyValues`（TP011）。三个都可能导致「匹配集为空」，但原因不同，报告必须分开说。

### `hash.mjs`

`murmur3_32` 的 x86_32 实现，用 5 个官方向量逐位校验。`slotOf(salt, key, buckets)` = `murmur3_32(key, seed = murmur3_32(salt)) % buckets`。

为什么不用 FNV-1a：槽位取的是 `hash % buckets`，也就是**低位**，而 FNV 的低位分布很差。这个项目里既然有一条 TP060 在检查别人的分布，自己就得先过得了它。

### `rollout.mjs`

两种写法，**语义完全不同**，必须分开处理：

| 形式 | 写法 | 语义 |
| --- | --- | --- |
| `weights` | `[{ variant, weight }]` | 权重是百分比，累加切段。**安全形式** |
| `ranges` | `[{ variant, from, to }]` | `from`/`to` 是槽位下标，`to` 开区间。**唯一能表达交错分配的写法** |

为什么不能只留 `weights`：累加切段让槽位图在构造上必然连续，于是 TP022「槽位不连续」**永远不可能触发**。一条永不触发的规则比没有规则更糟——它会让读者以为这里被检查过了。`ranges` 形式让「按 `slot % 2` 分组」这件事在配置层面可表达，TP022 才有真实输入。

反过来说，`weights` 是安全形式：想写出交错斜坡，只能写 `ranges`，而这恰好就是需要被拦下来的那种配置。

**`allocateSlots` 用 `Math.floor`，不用 `Math.round`。** round 会把「权重和 99.99」的 0.01% 悄悄塞给最后一个变体，于是屏幕上写着「尾部槽位没有归属」，实际一格没少——说的原因不是真原因。floor 让缺口真的存在。

`contiguityOf` 把四种坏法分开返回，报告才能说清是哪一种：

- `overlaps` 一格被两个变体同时占用
- `gaps` 没有任何变体占用的区间
- `split` 同一变体被切成多段
- `orderOk` 段的出现顺序与声明顺序是否一致

`declaredOrder` 会**过滤掉零宽段**（`s.to > s.from`）。权重取整后是 0 格的变体不该参与段序比较，否则一条只是「权重太小」的配置会被误报成「段序不一致」。

### `config.mjs`

白名单校验：`FLAG_KEYS` / `BUNDLE_KEYS` / `RULE_KEYS`。**不认识的字段一律报错**。

这是刻意的取舍。把 `rollout` 写成 `rollouts` 时，忽略它会安静地当成「一条没有变体的规则」，然后报一堆下游症状；读者要花很久才能定位到「原来是我拼错了」。宁可第一次运行就红。

每条规则必须**且只能**有 `variant` 或 `rollout` 之一。两者都没有、或两者都有，都是配置错误（退出 2），不是「发现问题」（退出 1）。

### `analyze.mjs`

核心是 `analyzeFlag`，顺序经过刻意安排：

1. **默认值检查**（TP030）
2. **单条规则的结构**：诊断 → 变体引用 → 权重 → 槽位图
3. **一次枚举**得到全部 `matchSets`
4. **可达性**：按规则顺序，`fresh = matchSet - covered`。`fresh` 为空是死规则（TP012），部分被抢是部分遮蔽（TP013）
5. **覆盖**（TP031 / TP040）—— 只在 `!undecidable` 时做
6. **变体可达**（TP014）—— 只在 `!undecidable` 时做
7. **斜坡实际占比**（TP024）—— 只在 `!undecidable` 时做

第 5–7 步的门是关键：**有一条规则被跳过，覆盖率和变体可达性就不再是定理，只是「已看过的那部分」**。把这种半成品结论混进报告，比不报更危险。

`analyzeBundle` 额外做三件跨 flag 的事：盐冲突（TP050）、互斥组（TP051）、分布均匀性（TP060，需显式开启）。

TP060 留了一个 `probe` 注入点，默认是 `slotOf`。两个用处：一是让 TP060 有可证伪的输入（否则拿本项目自己的 murmur3 永远测不出不均匀），二是别人可以用它校验自己的哈希实现。

`TP020` 与 `TP022` 的缺口不重复报：权重和不是 100 时，尾部缺口是 TP020 的症状，不再单独报 TP022——同一个根因出两条，读者会以为有两个问题。

### `verdict.mjs`

```
有 undecidable  → inconclusive (3)
有 critical/error/warn → violated (1)
否则            → proven (0)
```

**证据不足不能落进「没问题」那一格。** 这条比「有 error 就红」重要得多：3 和 1 是两种不同的红（「我证明不了」vs「你的配置有问题」），处置方式完全不同。

### `report.mjs`

只排版。`renderCheck` 遍历的是 `result.findings` **一份**清单，按 `flagIndex` 分组打印。

早先的写法是遍历 `result.flags[i].findings`，结果跨 flag 的发现（TP050/TP051）进了计数却没进正文——屏幕上说「问题 2 个」，正文一行都没有。两份清单就是这个形状的根源。

### `resolve.mjs`

`resolveContext(flag, ctx, { key })` → `{ kind, rule, variant, slot, segments, segment, buckets }`。

不给 `key` 时 `slot` 是 `null`，`variant` 也是 `null`：**没有 key 就不猜**，只给出「取决于桶位」和段列表。

### `stats.mjs`

`chiSquare` + `chiSquareCritical`（Wilson–Hilferty 近似）。

为什么不用 p 值：p 值需要卡方分布的 CDF（不完整伽马函数），手写的近似比 Wilson–Hilferty 反解临界值更容易出错；而且 p 值本身会诱导「p<0.05 就是证明了」这种误读。直接给「统计量 vs α=0.001 的临界值」更诚实。

### `cli.mjs`

三条纪律写在文件头：

1. **不用 `process.exit()`**——管道里会丢未 flush 的 stdout；只设 `process.exitCode`。
2. **参数先转数字再用**（`Number.isFinite('2')` 是 `false`，字符串数字会让 `--max-domain` 被静默忽略）。
3. **屏幕上说的原因必须是真原因**：用法错误（2）、证据不足（3）、真的违规（1）三件事分开报。

参数解析是表驱动的（`SPEC`）。`--json` 是 flag，`--max-domain` / `--uniformity` 是 int，其余是 string。

`displayPath` 在 cwd 内给相对路径，cwd 外只给文件名——避免把本机绝对路径印到别人的终端里。

---

## 测试策略

117 个用例，分四层：

| 层 | 文件 | 关注 |
| --- | --- | --- |
| 纯函数 | `rules` `universe` `when` `hash` `rollout` `stats` | 边界、非法输入、官方测试向量 |
| 组装 | `config` `analyze` | 每条规则都有能触发它的输入；结论落到枚举值 |
| 渲染 | `report` | 屏幕上出现的东西与数据一致（行数、键名、文案） |
| 端到端 | `cli` | 5 个子命令 + 全部错误路径，断言到「输出里那一行」 |

四层之外还有三道门：

- `npm run sync`：README ↔ 实现逐项对账（9 项）。用例数问测试运行器（`# tests N`），导出数问模块本身——**数字只能从执行里长出来**。
- `npm run check:readme`：README 里 9 条命令实跑，示例输出逐字节比对。判据是「输出一致」，不是退出码（很多示例故意退出 1 或 3）。`--fill` 用实际输出机械重写示例块，杜绝手抄。
- `npm run mutate`：先断言基线全绿，再注入 10 个变异，每个都必须**红在预期的那条用例上**，最后确认复原后仍全绿。

第三道门抓出过一个真问题：`assert.equal(EXIT_CODES[value], EXIT[name])` 在键写错时两边一起变成 `undefined`，断言仍然通过。比较两个同源表达式，验的不是同一件事。

---

## 目录

```
src/
  rules.mjs      结论词表（17 条）
  universe.mjs   封闭有限域
  when.mjs       匹配语义 + 静态诊断
  hash.mjs       murmur3 x86_32
  rollout.mjs    槽位图
  config.mjs     白名单校验 + 规范化
  analyze.mjs    分析器（结论产地）
  verdict.mjs    结论与退出码
  report.mjs     渲染器
  resolve.mjs    单点解析
  stats.mjs      卡方
  cli.mjs        CLI 入口
  version.mjs    版本
  index.mjs      门面
bin/
  targetingproof.mjs
examples/
  fixtures/      9 个夹具
  demo.mjs       5 个场景、21 条断言
test/            117 个用例
scripts/
  check-rules-sync.mjs
  check-readme-commands.mjs
  mutate.mjs
```
