# patches/ 补丁分级清单

> **单一事实源是 [`scripts/patch-layers.mjs`](../scripts/patch-layers.mjs)**；本文件是它的说明与判据记录。
> 两者一致性由以下命令强制校验（`npm run gate -- patches`，也跑在 CI 的 test job 中）：
>
> ```bash
> npm run gate -- patches                                        # 逐个目标检查
> node scripts/patch-layers.mjs --list --dsh-target=alpha        # 看某目标的分级
> ```

---

## 0. 双通道：补丁按目标分目录（2026-09-15 起）

本仓同时维护**两条上游运行时通道**，各自持有一套补丁与 vendored 覆盖包：

| 目标 | 上游线 | 补丁目录 | vendored 覆盖包 | 对应桌面版本 |
|---|---|---|---|---|
| `next` | npm `next` dist-tag，**当前锚在上游 `next` 线的 `0.4.0-rc.2`**（2027-01-02 从 `0.4.0-rc.1` 推进；上游 sidebar 改写 `windowsTitlebar` 类名，12 个补丁按语义重建，`cordis-plugin-loader` 保持 `1.3.0`。本轮 **0 退役**；复检 clean 12 / conflict 0） | `patches/next/`（条数不写死：`--list` 为准） | `packages/next/`（**已清空**，2026-09-24） | `<x.y.z>-rc.<n>[+<w>]`（**合成号**，ADR-061；`<n>` = 台账 `builds[]` 同组 max+1；具体值以 `package.json` 为准） |
| `alpha` | npm `alpha` dist-tag（当前 `0.4.1-alpha.2`），2027-01-02 从 `0.4.0-alpha.3` **同 minor patch 位**推进；补丁按语义重建，`cordis-plugin-loader` 补丁随范围前进到 `1.3.1-alpha.3`。本轮 **0 退役**；复检 clean 12 / conflict 0 | `patches/alpha/`（条数不写死：`--list` 为准） | `packages/alpha/`（已清空） | `<x.y.z>-alpha.<n>[+<w>]`（合成号；ADR-057 的**跨通道单调**要求继续有效——alpha 构建须排在最高 rc 构建之上，旧数值示例已作废） |

构建时用 `npm run prepare:harness -- --dsh-target=<name>` 选一条；发布时由 **tag 的预发布
通道名**自动推导（`release.yml` 的 preflight 调 `scripts/dsh-targets.mjs --channel-of`）。
未知通道（如 `beta`）**直接失败**而不是回退默认目标——回退会产出「版本号说 beta、
运行时却是 next 线」的包，而用户要装上才发现。

**分级表按包名索引，不按文件名**：同一个包在两个目标下的补丁做的是同一件事，
只是行号随上游版本变化。按包名登记意味着新增一条上游线**不需要**动
`patch-layers.mjs`——否则每加一条线都要复制一遍全部 `why` 文案，而复制品迟早漂移。

## 1. 为什么需要分级

`patches/<target>/*.patch` 是 `patch-package` 的**行级 diff**，锁定在该目标的
`DSH_VERSION`（唯一产地是 `scripts/dsh-targets.mjs`）。上游 DSH 处于灰度迭代期，
任一被补丁包改动一行，`patch-package` 就会冲突。此前 `prepare-harness.mjs` 对补丁
只有两种结果：**全成**或**中断构建**——于是一次纯视觉补丁的冲突就能阻断整条打包
链路，而品牌与 UI 增强类补丁本不该有这种权力。

> ⚠️ **移植补丁时必须重算行号**：`patch-package` 按 `@@ -N` 给出的行号定位，
> 偏移取 0、-1、+1 … **超过 ±20 行即放弃**（`dist/patch/apply.js` 的 `fuzzingOffset`）。
> 「把补丁从一条上游线复制过来、只改文件名」会让行号漂到 20 行以上——此时预检
> （按内容搜索，比它宽松）报 clean、真实组装报 failed，缺陷只在下载 300MB 组装
> 之后才暴露。2026-09-15 的 alpha 线移植就撞上了（`trajectory` 漂移 135 行、
> `llm-deepseek` 漂移 369 行）。修法与守卫：
> `node scripts/recount-patches.mjs --dsh-target=<target> --pristine=<未打补丁的包根>`，
> 以及 `check-patch-applicability` 里那条按 ±20 窗口判定的断言。

## 2. 三级失败策略

| layer | 含义 | 补丁失败时 | 典型成员 |
|---|---|---|---|
| `brand` | 品牌资源 / 身份（图标、名称、品牌位） | 记 Warn 并继续；产物退回原生品牌 | 当前**为空**，见下文 |
| `ui-behavior` | 视觉、文案与产品增强 | 记 Warn 并继续；该项增强缺失，应用仍可用 | 全部 `client-ui-*`、错误码文案、会话删除能力 |
| `functional` | 缺失会让补丁体系或桌面插件加载失效（**启动相关**） | **立即中断构建**（fail-fast） | 桌面插件包声明、插件 loader / 模块解析兜底 |

- **默认层是 `ui-behavior`**：未登记的补丁按可降级处理，并在报告中显式标为未登记，
  **不会**被静默当成 critical，也**不会**被静默放行而不报。
- `prepare-harness.mjs --strict`：所有层都按 `functional` 处理，恢复旧的「任一处失败即中断」行为。
- 逐补丁结果（`applied` / `skipped` / `failed` / 层名）写入 `resources/MANIFEST.json` 的
  `patches` 字段并打印成表，**不存在「未打补丁却无任何提示」的静默态**。

### `brand` 层为什么当前为空

品牌资源**不走** `patch-package`，而是由 [`scripts/install-brand-assets.mjs`](../scripts/install-brand-assets.mjs)
把 `build/logo-*.png`、`app-icon.png` 等直接注入 Harness web 前端产物（见 `prepare-harness.mjs` 第 4 步）。
该层保留在策略中是刻意的：一旦将来出现必须以补丁形式改品牌位的场景（例如官方把品牌位写进 JS 常量），
它已有明确的、比 `ui-behavior` 更宽松的策略位。**空层不是遗漏，而是事实陈述。**

---

## 3. 逐个补丁的分类判据（2026-09-10 人工确认；2026-09-15 alpha 线复核；2026-09-30 双线推进后复核；2026-10-07 alpha 线推进后复核；2026-10-14 新增 `dsh-typert-registry` 加固；2026-10-29 next 线推进后复核；2026-11-07 双线推进后复核）

分类原则：**只有当缺失会导致「补丁体系失效」或「桌面插件挂不上 / 起不来」时才归 `functional`**；
其余一律 `ui-behavior`（可降级）。产品功能增强（如会话永久删除）虽然影响功能，
但缺失时只是该操作报错、应用整体可用，因此归入可降级层，并通过 `retireWhen` 记录其长期归属。

下表按**包名**列（两个目标同名同判据）；实际文件名带各自目标的版本段，
如 `patches/next/@deepseek-ai+dsh+0.2.0-rc.2.patch` 与
`patches/alpha/@deepseek-ai+dsh+0.2.1-alpha.1.patch`。

### functional（条数不写死：`node scripts/patch-layers.mjs --list --dsh-target=<t>` 是权威）

| 补丁（包名） | 判据 | 退役条件 |
|---|---|---|
| `@deepseek-ai/dsh` | 把 `dsh-desktop-client-ui` / `dsh-desktop-hmr-fallback` / `dsh-desktop-market-installer` 三个桌面插件包声明为 dsh 依赖（第四个 `dsh-desktop-preset-transfer` 已于 2026-09-30 整链退役）。缺失则 `build/dsh-desktop.patch.yml` 的 `insert: name` 解析不到包，**profile 启动即失败** | 官方提供声明式扩展点（无需改 `package.json` 即可挂载外部插件） |
| `@deepseek-ai/cordis-plugin-loader` | 插件 loader 对裸 specifier 的 import 失败时，基于 `ctx.baseUrl` 用 `createRequire` 回退解析。桌面插件包位于 `node_modules`，缺失则**插件 import 失败**。<br>**2026-10-10（B4）同一补丁加了另一半**：入口 specifier 被交成**绝对 `file://` URL 而该文件并不存在**（典型形态：硬写的 `<pkgDir>/index.js`，而包的真实入口在 `main`/`exports` 里）时，那条 URL 是一条**死路**——`require.resolve` 不收 URL，URL 也从不走包解析 ⇒ 热挂载无声失败、回落重启（用户感知为「点了插件没反应」）。补丁在**任何下游解析之前**把失效的 `file://` URL 修成其 owning package 的裸名（按 `/node_modules/` 取**最内层**，覆盖作用域包与 pnpm 虚拟 store），并留 warn 让这次替换**可见**（AGENTS §7.1 禁无声降级）。<br>🔴 落点必须在 `composeError` 异步体的**顶部**：`this.ctx.loader.internal` 存在时第一路直接 `return`，写在 `else` 分支里的救援在真机上**永不可达**（本仓实测判据 C1） | 官方 loader 支持从 `baseUrl` 解析裸包名，**且**上游解析器不再把绝对入口 URL 交给 loader。<br>⚠️ **2026-11-07 复核：前半已满足（loader 1.1.0 的 `createResolve`），后半未满足（`dsh-app-boot` 仍交绝对 URL；产出方 `resolveProfileEntry()` 在本仓外的 `dshmarket`）⇒ 保留**。同日补丁文件名由 `1.0.3` 前进到 `1.1.0`（文件名决定 `overrides`，钉旧版会装错版本），内容按 1.1.0 结构重做，裸名回退降为 `catch` 兜底——详见本文件 2026-11-07 节 |
| `@deepseek-ai/dsh-client-modules` | `ClientModuleRegistry` 解析 `${expectedPackageName}/package.json` 定位插件模块，渲染侧装载的最后一段依赖 | 官方 registry 自带 `createRequire` 解析 |
| `@deepseek-ai/dsh-typert-loader` | 上游把**启动路径**上「任一 contributor 注册失败」升级成 `AggregateError` 并从 `apply()` 抛出，而 typert-loader 本身是 profile 的一个 loader entry ⇒ 一个插件的 typert 声明有问题就让**整棵插件树**加载失败（`dsh: plugin tree failed to load`）。同一份代码在**动态路径**（后挂载的 entry）上只 `logger.error` 不抛——启动路径缺的正是这个降级。补丁把启动路径的失败也降级为带 entry 名的 logged error（保留 `AggregateError` 作结构化载荷） | 官方把 contributor 注册失败降级为非致命（或按 entry 隔离、不再整树原子） |
| `@deepseek-ai/dsh-client-file-upload` | `registerAgentResolver` 在「已注册」时抛错，而 Cordis `Fiber._reload()` 是**先重跑 apply、后处置上一轮 effects** ⇒ 任何对该 entry 的重放（插件管理器 live-apply、热挂载 bundle 重列核心行）都会命中守卫抛错，让 session-controller 整个 fiber 回滚；回滚连带摘掉它注册的 `typert.lookups.configure("agent"/"session")` ⇒ 冷会话切模式报 `lookup provider "agent" did not resolve`。补丁把守卫改为**接管 + warn**（旧 disposer 的 `=== resolve` 比较保证不误伤新注册者） | 官方把该注册改为幂等（或 reload 前先处置旧注册） |

### ui-behavior（条数不写死：`node scripts/patch-layers.mjs --list --dsh-target=<t>` 是权威；**已退役项**在表内以删除线标明，半退役项在判据列内注明）

| 补丁（包名） | 判据 | 退役条件 |
|---|---|---|
| `dsh-typert-registry` | lookup 族三处注册器（`LookupStore.configure` / `.register` / `ContextStore.configureHost`）在「键已在册」时**同步抛错**，抛点在 `ctx.effect(...)` **之前**（apply 期）⇒ 同一 owner 的 apply 被重跑、而上一轮 effect 尚未处置时，抛错会让 owner fiber 回滚。上游三处注释写「duplicate configuration is rejected, so this effect remains the key's unique owner」并配 `v8 ignore`——**该前提是错的**，注释与 `v8 ignore` 一并订正为「该分支**可达**」。补丁照 B2 先例改为**接管 + warn**（AGENTS §7.1：降级必须可见）；旧 effect 的 disposer 本就有 entry 身份比较（`if (resolvers.get(key) !== entry) return`），说明作者本就预期多 owner 并存，故接管不会误删新 entry。**只动 lookup 族这 3 个方法**：同文件另 6 处 `is already registered`（`validate` / Remote package `register` / `registerProvider` / `validatePackage` / `validateSchemas`）是**真冲突检测器**，接管会吞掉真错，不动；`register` 里那条「wire 声明不得中途改变」校验同样保留。<br>⚠️ **自 alpha `0.2.1-alpha.5` / next `0.2.1-rc.2` 起覆盖三个文件**：上游把 `lib/client.js` 拆成 `client.browser.js` / `client.node.js` / `index.js`，同一段代码三份并存 ⇒ 每份各 6 处改动，只补一份会让浏览器 / Node / 汇总入口三个消费者行为分裂。<br>⚠️ **为何不归 `functional`**：本机真机 Cordis 夹具**未构造出可达路径**（详见本节末「typert lookup 守卫」），「缺失即起不来」不成立，按 §4 规则 3 归此层。缺失时仅少一层纵深防御 | 官方把 lookup 族注册改为幂等（或 reload 前先处置旧 effect、不再假定「重复配置不可能」） |
| ~~`dsh-client-ui-layout`~~ | 🗄️ **已全线退役**：alpha 线 2026-09-16、next 线 2026-09-30（上游 0.2.0 的 `computeColumns(…, collapsedWidth)` + `data-platform` 推导覆盖本补丁全部意图，两线判据均已满足）。补丁文件两线均已删除 | 官方区分平台宽度 ← **已满足（两线）** |
| `dsh-client-ui-sidebar` | 注入壳层锚点属性（`data-dsh-sidebar-root` / `-wide` / `-settings`），供 Harness 页注入脚本挂载手机状态指示器。**自定义 padding 已于 2026-09-16 移除**（上游原生适配 macOS，叠加会成双份留白） | 官方侧栏暴露等效锚点（本仓注入脚本可挂到官方标记上）时 |
| ~~`dsh-client-ui-workspace`~~ | 🗄️ **两线退役（2026-09-30）**：上游原生 `completionUnread` → `SessionStatusDots`/`StateDot` 未读完成态 + 完整会话行样式。补丁文件两线均已删除 | 官方列表补齐未读与行样式 ← **已满足（两线）** |
| ~~`dsh-client-ui-settings-models`~~ | 🗄️ **两线退役（2026-10-18）**：alpha 随锚点 `0.2.1-alpha.5`、next 随锚点 `0.2.1-rc.2`。上游自 `0.2.1-alpha.4` 起原生提供「自定义模型 API 的每模型推理等级」（`reasoningLevels` prop、`ModelReasoningEfforts` 组件、`modelReasoning*` 中英文案，含 API 参数值 / Off 语义 / 空值校验），能力**严格强于**本补丁的 `advancedExtra` 插槽 + 逗号分隔字符串 ⇒ 属「上游追上我们」而非能力回退（与 `model-selection` 同类型）。补丁文件两线均已删除，分层表条目同步移除 | 官方提供 per-model 推理等级控件 ← **已满足（两线）** |
| ~~`dsh-client-ui-model-selection`~~ | 🗄️ **已全线退役**：next 线 2026-09-30、alpha 线 2026-10-07（上游 `0.2.1-alpha.1` 实测自带模糊搜索 `search`×30 / `fuzzy` / 键盘导航 `moveFocus`，判据满足）。补丁文件两线均已删除 | 官方自带搜索 ← **已满足（两线）** |
| ~~`dsh-client-ui-agent-preset`~~ | 🗄️ **两线退役（2026-09-30）**：上游重写为卡片式预设管理 UI（`cardBroken`/`guideTitle` 键域），旧菜单/对话框锚点整体消失；**整条预设传递链路同轮退役**（`dsh-desktop-preset-transfer`）。补丁文件两线均已删除 | 官方提供预设包导入导出 ← **判据已转化为「上游重写」** |
| `dsh-client-ui-chat` | 会话内 `FORBIDDEN` 错误文案。（`QUOTA` / `ACCOUNT_*` 族上游已于 `0.2.1-alpha.1` 内置，自 2026-10-07 起本补丁只重放 `FORBIDDEN`） | 官方补齐 `FORBIDDEN` 文案 |
| `dsh-client-ui-trajectory` | 轨迹页 `QUOTA` / `FORBIDDEN` 错误文案 | 同上 |
| `dsh-client-ui-deliverables` | Codex 风格本地路径引用解析；`paths` 为 `null` 时的空数组兜底 | 官方支持本地路径引用解析 |
| `dsh-llm-deepseek` | 把 HTTP 403 从 `AUTH` 拆成独立 `FORBIDDEN` 码；缺失时 403 显示为鉴权错误（文案不准，不影响运行） | 官方错误码分类含 `FORBIDDEN` |
| `dsh-llm-pi-ai` | 同上：消息文本中的 403 归类为 `FORBIDDEN` | 同上 |

### next 线（0.1.5-rc.3）的移植裁定（2026-09-24）

上游 `latest` 从 `0.1.5-rc.2` 前进到 `0.1.5-rc.3`。预检 **clean 14 · conflict 0**——
14 个补丁（含 `cordis-plugin-loader`，它跟自己的版本号 `1.0.3`，不跟 DSH）**全部干净可用**，
**无需重算行号、无需重写语义**，机械改版本段即可。

**vendored 覆盖包全部退役：** `packages/next/` 原有的三个 tgz（`agent-preset` /
`settings-models` / `workspace`）已验证**不再需要**——逐个把 vendored tgz 与 registry 的
同版本 `0.1.5-rc.2` tarball 做 `diff -rq`，**三对全部逐字节一致**（vendoring 的前提是
「上游静默重发布过 tarball、同版本号不同字节」，此处不成立）。删除后 `packages/` 目录整体消失；
`prepare-harness` 以 `readdirSafe(vendoredDir)` + `existsSync(vendoredDir)` 双重容忍缺失，
无需额外改动。这与 alpha 线（2026-09-16）的退役判据完全一致。

> ⚠️ **本批次未推进到上游 `next`（`0.1.7-rc.1`）**——那是**跨两个 minor 的升级**：
> 预检为 clean 5 · conflict 9，**79 个 hunk 需重新撰写**（`workspace` 34 / `settings-models` 17 /
> `agent-preset` 15 / `model-selection` 6 / `deliverables` 2 / `llm-deepseek` 2 / `layout` 1 /
> `sidebar` 1 / `dsh` 1，其中 `dsh` 属 `functional` 层）。抽样 `dsh-llm-deepseek` 证实是
> **上游重构**而非行号漂移：rc.2 的 `function httpErrorCode`（2089 行文件、函数在 1526）在
> rc.1（2231 行）被整体删除，逻辑并入 `type`-based 判定。**另立批次处理。**
>
> 📌 **`dsh-client-ui-layout` 的退役判据只在 `0.1.7` 线满足**：该上游改进
> （`computeColumns(…, collapsedWidth)` + `data-platform` 推导）在 `0.1.6-alpha.2` 引入，
> **rc.3 尚未回灌**——预检显示同一个 `layout` 补丁在 rc.1 有 1/2 段未匹配、在 rc.3 判 clean。
> 故本批次 `layout` 补丁**必须保留**，不可照搬 alpha 线的退役结论。

### alpha 线（0.1.6-alpha.2）的移植裁定（2026-09-16）

上游 alpha 通道从 `0.1.6-alpha.1` 前进到 `alpha.2`。预检显示 **9 个补丁是纯行号漂移**
（`recount-patches.mjs` 重算即可）、**5 个有真实内容冲突**；按 `retireWhen` 逐条裁定后
**13 个补丁**（原 14 个，退役 1 个）。

**两处退役——上游补上了同类能力，我们的实现被取代：**

1. **`dsh-client-ui-layout`（整条补丁退役）**。我们做的是「折叠侧栏宽度按平台区分」
   （UA 嗅探 macOS → 80px）。上游把折叠宽度**参数化**了：
   `computeColumns(viewport, sidebar, rightbar, collapsedWidth = 56)`，由
   `documentElement.dataset.platform === "darwin" || hasAttribute("data-windows-titlebar")`
   推导，macOS 折叠时**直接收到 0**、其他平台 56，并处理了 Windows 标题栏。
   这正是该补丁 `retireWhen` 写明的条件（「官方区分平台侧边栏宽度时」），且上游实现
   比我们的 UA 嗅探更完整（后者还会在 Windows 上误判）。
2. **`dsh-client-ui-sidebar` 的自定义 padding（补丁保留，功能缩减）**。上游已原生适配
   macOS：`topStrip` 元素 + `[data-platform=darwin]` 规则 + `-webkit-app-region: drag`
   拖拽区 + `[data-sidebar-collapsed]` 下的交通灯留白。我们的 UA 嗅探 padding 会与之
   **叠加成双份留白**，因此移除。该补丁现在只做一件事：**注入壳层锚点属性**
   （`data-dsh-sidebar-root` / `data-dsh-sidebar-wide` / `data-dsh-sidebar-settings`）——
   注入脚本（`src-tauri/frontend/harness-ui-inject.js`）依赖它们，不能退役。

**一处上游反向采纳：** `dsh-client-ui-model-selection` 的键盘导航修复
（`active < 0` 时按 `moveFocus` 方向落到首/尾）上游已自行实现且语义一致——取上游写法。
同包的**搜索框增强上游仍没有**，保留。

**其余冲突按「上游新结构 + 保留我们的增强」合并：**

- **`settings-models`**：上游把模型行重构成 `ModelRow` 组件、以 `ModelInputTypes` 取代我们的
  `ModelImageInputToggle`（前者的 fieldset 支持「未覆写时显示继承值」，更完整；我们的
  `modelImageInput*` 三个文案键随之删除）。我们的**目录搜索**与**每模型推理等级**上游都没有
  （后者上游源码明确注释「刻意不做」——理由是 provider 级控件不合理，而每模型能力由 composer
  的模型选择器提供，正是我们做的形态）。接入方式：遍历源换成 `visibleModels`（保留搜索过滤，
  条目自带原始下标，`ModelRow` 正需要它），推理等级经 `ModelRow` 新增的 `advancedExtra` 插槽注入。
- **`workspace`**：上游把 `useSessionPendingInteraction` 重命名为 `useSessionStatus`、会话行加了
  标题裁剪（`titleRef` / `revealClippedTitle`）与 `padding-inline-start` 缩进，并把内联会话树
  重构成 `renderGroup` 闭包（支持嵌套工作区）。未读标记与右键菜单按新结构重新接入。
- **`agent-preset`**：上游给 `AgentPresetSeat` 加了 `sessionId` / `useSessionRetainInfo`，
  我们的搜索框状态（`query` / `recentIds`）按新签名保留。

**vendored 覆盖包全部退役：** `packages/alpha/` 原有的三个 tgz 已验证**不再需要**——逐个用
registry 内容做应用判定，13 个补丁全部干净可用（vendoring 的前提是「上游静默重发布过 tarball、
同版本号不同字节」，这次不成立）。删除后真实组装仍 13/13 applied。

### alpha 线（0.1.6-alpha.1）的移植裁定（2026-09-15）

14 个补丁全部移植到 alpha 线，做法是**在 alpha 纯净树上重建我们的改动**（而不是逐块解
三路合并的冲突）——上游把 `SessionTree` / `FlatList` 从 `useSessions` 改成了 `list` prop、
订单模型也换成了 `saveSessionOrder`，逐块解冲突会把旧结构带回来，反而更脆。

两处**有意的差异**，各自有明确理由：

1. **`dsh-client-ui-workspace` 不再移植「在 Finder 中打开」菜单项**。该菜单项的实现是
   `window.dshDesktop?.openInFinder(...)` 加一个 `typeof window.dshDesktop === 'function'`
   的存在性判断——而 `window.dshDesktop` 在全仓**从未被定义**（注入脚本只定义
   `__dshDesktopPhone`，见 `src-tauri/frontend/harness-ui-inject.js`）。也就是说这段代码
   在 rc.2 线上**永远不会显示那个菜单项**，是一段死代码。保留它等于把一个「看起来能点、
   点了没反应」的入口写进补丁，与本仓「不为远程 origin 开反向 IPC」的结论（INV-2）冲突。
   要让它在 alpha 线上真的可见，必须先按 INV-2 立项定义这个全局——那是一件独立的事，
   不该顺手夹带在版本升级里。
2. **`dsh-client-ui-deliverables` 的 `chatFileMentions` 取 alpha 的宿主实现**。我们的改动
   原本是「把 presented 文件路由到 `opener.open`，并在 `paths === null` 时不早退」；
   alpha 把同一段重写成了走 `owner.openFile` + `presented.previewButton`。保留我们那版会把
   上游新引入的 presented 预览入口覆盖掉，因此取上游实现，只保留**本仓的独立增强**——
   `localPathReference`（Codex 风格本地路径解析）。

> ### ⚠️「会话永久删除」特性已随 0.1.5-rc.1 升级移除（2026-09-12）
>
> 该特性此前由**四条补丁 + 一个跨进程契约**构成：`dsh-api-session-controller`（`session.delete`
> RPC 客户端）、`dsh-session-persistence`（删除原语）、`dsh-session-persistence-jsonl`（后端
> `deleteStored`）、`dsh-workspace`（`forgetSession`），外加 `dsh-client-ui-workspace` 里的会话
> 删除菜单与确认对话框。
>
> **移除原因**：0.1.5-rc.1 把会话持久化层整体重构——我们删除逻辑挂钩的 `PersistenceCoordinator`
> 类**已被删除**（`dsh-session-persistence/lib/index.js` 从 1594 行缩到 267 行），改为基于
> **handle** 的新模型（`JsonlSessionPersistence`，3361 行）。这四条补丁的目标代码已不存在，
> 无法机械移植，只能按新模型**重写**；而在无三平台运行证据前重写并交付，属于本仓宣称纪律
> 明令禁止的「无法验证却声称可用」。
>
> **当前状态**：四条后端补丁已删除；`dsh-client-ui-workspace` 里的会话删除 UI（菜单项、确认
> 对话框、`deleteSession` action、三处 locale 文案）已同步剥离，**未读标记等其余增强保留**。
> 这是 `ui-behavior` 层允许的降级：**缺失的只是一项本仓自加的功能，不是上游能力回退**——
> 0.1.5-rc.1 本身同样没有会话永久删除，alpha 线（0.1.6-alpha.1）同样没有。
>
> **恢复条件**：按 handle 模型重写删除链路，且**必须有三平台真实运行证据**
> （`smoke.yml -f scope=full`）才能合入。参见 `docs/roadmap.md` 的补丁退役机制。
>
> **本次升级的验证状态**：`0.1.5-rc.1` 的 14 个补丁已于 2026-09-13 通过完整验证并随
> **v0.3.0** 发布（三平台 CI + Smoke full 全绿）。两条通道于 2026-09-15 首次发布：
>
> | 版本 | 上游 | 补丁数 | 证据 |
> |---|---|---|---|
> | **v0.5.0-next.1** | DSH `0.1.5-rc.2` | 14 | 本机真实组装 14/14 + L1 5/5；三平台 CI + Smoke `scope=full` 全绿；release 8/8 job 绿、19 资产 |
> | **v0.6.0-alpha.1** | DSH `0.1.6-alpha.1` | 14 | 同上（alpha 线补丁为本次按语义重做，非机械移植） |
> | **v0.6.0-alpha.2** | DSH `0.1.6-alpha.2` | **13** | 本机真实组装 13/13 + L1 5/5（`layout` 退役、vendored 覆盖包退役）；三平台证据由 Release 流程产出 |
>
> `0.1.6-alpha.1 → alpha.2` 是首次出现**补丁净减少**的一次推进（14 → 13）：上游补齐了
> 平台化侧栏宽度，我们那条补丁按 `retireWhen` 退役。这正是补丁退役机制想要的方向——
> 补丁数随上游成熟而下降，而不是只增不减。
>
> 三者均为 `prerelease: true`，且实测确认 `releases/latest` 仍指向 `v0.4.0`——
> 预发布**不会**进入 stable 更新链路。

### alpha 线（0.2.1-alpha.1）的移植裁定（2026-10-07）

上游 `alpha` dist-tag 从 `0.1.7-alpha.2` 直跳到 `0.2.1-alpha.1`（跨 minor，含上游重构）。
本轮**没有本地组装基线**，全部裁定基于「上游 tgz 实测 + 纯净树按内容定位」，纯净树与
取证目录一律放仓库外（`%TEMP%`）——上游 npm 代码落入 `harness-deps/` 会被安全门扫出高危。

**预检基线**：clean 4 / conflict 7（11 个补丁）。与 2026-09-30 next 线那次落在同一个上游
重构窗口，语义裁定沿用先例。

**行号重算**：用 [`relocate-patch-hunks.mjs`](../scripts/relocate-patch-hunks.mjs)
（本机 `spawnSync git` 报 EBUSY，故走「只改 `@@` 行、无外部进程」这条路径）。
首轮 **8/10 个补丁、27 个 hunk 自动重算，6 个 hunk 定位不到**（`chat` 3 + `settings-models` 3）；
逐条重写后 **41 个 hunk 全部对齐（10/10 补丁）**。最终 `check:patch-applicability` =
**clean 10 / conflict 0**。

**退役 1 个（`retireWhen` 已实证满足）**：

| 补丁 | 判据的核实结果（对 `0.2.1-alpha.1` tgz 实测） | 结论 |
|------|--------------------------------------------|------|
| `dsh-client-ui-model-selection` | 上游自带模糊搜索与键盘导航：`search`×30 / `searchRow`×9 / `searchRef`×6 / `fuzzy`×1 / `moveFocus`×2（`lib/`） | **alpha 线退役**（next 线已于 2026-09-30 退役）——**两线归一** |

**语义重做 3 个**：

- **`dsh-client-ui-chat`**（3 个 hunk 全部重写）：上游已内置 `ACCOUNT_SIGNED_OUT` /
  `ACCOUNT_SIGN_IN_REQUIRED` / `QUOTA` / `ACCOUNT_QUOTA` 四个分支与对应 zh/en 文案
  （`failureMessage()` 现为 4 行 if 链），**仍无 `FORBIDDEN`**。补丁相应收窄：只重放
  `code === "FORBIDDEN"` 分支 + zh/en `message.failure.forbidden` 词条，
  **不再覆盖 `quota` 文案**（上游已接管——属「上游追上我们」，不是能力回退）。
- **`dsh-client-ui-settings-models`**：24 个 hunk 自动定位；3 个定位不到的根因是
  **上游把 `EditorFooter` 的 `onSubmit` 扩成两段**（新增 `props.onSubmitCredential?.()`）。
  裁定：`footerProps` 的 `onSubmit` 与 `1805` hunk 的 before 块**都补回该行**——
  这属于「上游新增行为能力不得因移植而丢失」，而本补丁的 Provider 编辑器 sticky footer
  改造正建立在此 `footerProps` 提取之上。另 2 个 hunk 的 `welcomeBody` 上下文文案
  随上游从 `0.1`→`0.2` 更新，**仅校正上下文，不动本仓新增的 onboarding 词条**。
  🔴 **注入点未变的前提已核实**：本线上游仍无 `reasoningEffort*` 控件（4 处注释明确
  「per-MODEL, deliberately none」），故每模型推理等级增强仍需保留。
- **`dsh-llm-deepseek` / `dsh-llm-pi-ai`**：纯行号重算（2 + 1 个 hunk），无语义变化。

**一个刻意不改的值**：`@deepseek-ai/cordis-plugin-loader` 的上游解析范围由 `~1.0.5`
变为 `~1.0.6-alpha.1`，本仓**保持补丁文件名 `1.0.3`**——`prepare-harness.mjs` 由文件名推导
override，把它反向钉到补丁所针对的 `1.0.3`；这与两线既有做法一致（`~1.0.5` 时同样钉 `1.0.3`），
且 1.0.x 段代码未变（`EntryTree` 的裸 specifier 回退逻辑逐字相同）。

> 🔴 **该前提已于 2026-11-07 失效，勿再照抄这条做法**：上面「1.0.x 段代码未变」是当时
> 的事实，**不是**一条可以一直沿用的规则。上游 `dsh@0.2.2-rc.1` 把 loader 的解析范围推到
> `~1.1.0`，而 1.1.0 **改了 1.0.x 的代码**（`internal/config` 由 `function(_config, next)`
> 改为取 `fiber` 形参，修掉 cordis 4.1 `Proxy.waterfall` 下 null `this` 的崩溃）。
> 继续把文件名钉在 `1.0.3` 的后果不是「保守一点」，而是**装错版本**：`prepare-harness.mjs`
> 由文件名推导 overrides ⇒ 强行装回 1.0.3 ⇒ 启动即崩
> （`Cannot read properties of null (reading 'entry')`，实测于 L1 烟雾）。
> 因此 2026-11-07 起**补丁文件名随上游前进到 `1.1.0`**，补丁内容按 1.1.0 的
> `createResolve` 结构重做（原 `createRequire` 回退降为 `catch` 兜底，见本文件 2026-11-07 节）。
> 判据是**上游是否改了该包代码**，不是「DSH 版本号是否变化」。

**退役后的净结果**：alpha 11 → 10 条（**与 next 线补丁集在包名层面归一**）。

**体积（清单 Step 6，如实记录）**：本轮**无本地组装基线**（`src-tauri/resources/` 与
`harness-deps/` 均不存在），无法给出增量对比；按计划取代理基线并显式标注
「基线缺失，增量不可比」——不重蹈 2026-09-30 那次「跳过体积对比」的流程教训。

### alpha 线（0.2.1-alpha.2）的移植裁定（2026-10-14）

上游 `alpha` dist-tag 从 `0.2.1-alpha.1` 前进到 `0.2.1-alpha.2`。
**预检基线**：clean 10 / conflict 2（12 个补丁）。

**行号重算**：用 [`relocate-patch-hunks.mjs`](../scripts/relocate-patch-hunks.mjs)
自动重算行号。首轮 11/12 补丁 clean；`dsh-client-ui-trajectory` 的第二个 hunk 因上游在
`requestErrorMessage` 中插入 `details.lastAttemptError` 键而定位失败，需人工重写。

**人工修复 3 个补丁（上游微调导致上下文或行号偏移）**：

- **`@deepseek-ai/dsh`**：`package.json` 的 `files` 数组与依赖顺序在上游 0.2.1-alpha.2
  中保持不变，但 recount 产出的行号偏移 1 行（`dsh-desktop-*` 三个依赖的插入点从
  `license` 后第 1 行变为第 2 行）。**只校正行号，不动语义**。
- **`@deepseek-ai/dsh-client-ui-deliverables`**：上游把 `producedFileMentions`
  的第二参数从 `label` 扩成 `label, operations = []`（`operations` 为新增可选参数），
  补丁的 `localPathReference` 回退逻辑与 `paths === null` guard 移除仍成立，但三个 hunk
  的行号全部偏移（`producedFileMentions` +7、`presentedForClosing` 后插入点 +0 但
  `chatFileMentions` 行号漂移）。**只校正行号与上下文，不动语义**。
- **`@deepseek-ai/dsh-client-ui-trajectory`**：上游在错误文案对象里新增
  `details.lastAttemptError` 键，导致 `requestErrorMessage` 函数的行号下移；
  补丁的 `QUOTA` / `FORBIDDEN` 分支逻辑仍成立，只校正行号。

**退役与语义重做**：本轮 **0 个退役、0 个语义重做**。12 个补丁的意图在 0.2.1-alpha.2
上全部仍然成立，仅需行号与上下文校正。

**验证（仅预检）**：在 `harness-deps/alpha-pristine-0.2.1-alpha.2/` 纯净树上逐补丁用
`patch -p1 --dry-run` 验证，12/12 通过，但其中 3 个需要 fuzz 1~2；尚未通过 fuzz 0 或真实 `patch-package` 验证，不能据此认定组装成功。

---

### alpha 线两个既有冲突的逐个裁定（2026-10-15）

> 背景：0.2.1-alpha.2 推进时**预检已报** `clean 10 / conflict 2`，但那一轮只做了「行号重算 +
> 人工修复」，这两个冲突**未被处置**。2026-10-15 逐个取证并裁定。
> 取证方法：从**真实 registry tgz** 拉上游 `lib/client.js`，**复用**
> `check-patch-applicability.mjs` 的解析器与 fuzz 模型（直接 import，不重写判据），
> 判「期望块能否逐字连续命中」与「漂移是否 ≤ 20」。
>
> 📌 **判据分水岭**：`patch-package` 的 fuzz 只是 `fuzzingOffset` **移动起始位置**（±20），
> **不裁剪上下文** ⇒ `fuzz = 0` 才是对真实组装的忠实建模；`fuzz > 0` 一律判「真实组装仍会失败」。

**取证结果（两个补丁病因完全不同，不能一把抓）：**

| 补丁 | 诊断 | 病因 |
|---|---|---|
| `dsh-client-ui-deliverables` | hunk#2 / #3 **`fuzz=0 / drift=0` 干净**；hunk#1 `fuzz=2 / drift=0` | hunk#1 期望块第 5、6 行 context **缺 `* ` 前缀**（上游真实为 `\t\t* paths…` / `\t\t* exact…`） |
| `dsh-client-ui-trajectory` | 唯一 hunk `fuzz=4`、命中行 **5,074**、漂移 **4,667 行** | 期望块把「i18n 键表 4 行」与「`requestErrorMessage` 5 行」拼成**连续块**，而真实文件里两者相距约 4,667 行；段头声明 `-407,5 +407,7`，实为 **9 行 / 13 行** |

**根因（blob 级取证，不是推断）**：`8383225 Update patches/alpha/…trajectory….patch`
（作者 `qianyeyixi`，2026-10-14 14:24）把**两个本应独立的 hunk 合并成一个**——删掉 hunk#1 的
一行 context（`"details.failure.auth": "API key is invalid",`）与第二个 hunk 的段头
`@@ -5074,5 +5076,7 @@`，补入 `"details.retry": "Retry",`，**且没有更新段头计数**。
`-407,5 +407,7` 恰好等于合并前 hunk#1 的形态（5 ctx + 2 add），完全吻合；该提交自身
`1 file changed, 1 insertion(+), 3 deletions(-)` 也印证是「删 3 加 1」的手工拼接。
`git show 8383225^:<path>` 可见合并前的**正确 2 hunk 形态**。

**为何当时没被发现**：上一轮记录的验证是 `patch -p1 --dry-run`，报告「12/12 通过，
**但其中 3 个需要 fuzz 1~2**」。**`fuzz ≠ 0` 本身就是红旗**——GNU `patch` 允许裁剪上下文，
`patch-package` 不允许。这条红旗当时已落在纸面，只是没走到「因此这 3 个在真实组装时必然失败」这一步。

**裁定与处置：**

| 补丁 | 裁定 | 处置 |
|---|---|---|
| `dsh-client-ui-deliverables` | **重生成**（最小修） | 只补 hunk#1 那 2 个 `* ` 字符，**不动语义、不动段头计数** |
| `dsh-client-ui-trajectory` | **重做** | 生成器重做：拉真实 tgz → 3 处编辑（中文键表 / 英文键表 / `requestErrorMessage`）→ `git diff --no-index` → 归一化落盘 |

**为何不退役**：上游 **0.2.1-alpha.2 与 0.2.0-rc.2 都搜不到** `details.failure.quota` /
`details.failure.forbidden` / `"QUOTA"` / `"FORBIDDEN"`（`errorCode === "AUTH"` 各仅 1 处）
⇒ 两个补丁的意图在两线**都仍成立**，`retireWhen`（「官方支持 …」）未满足。

**顺带补齐的缺口（显式记录，属发现而非裁定范围）**：重做前的 alpha `trajectory` 补丁
**从来没有中文键表 hunk**（next 线补丁自始就有），中文 UI 下 `QUOTA` / `FORBIDDEN` 只回落英文文案。
重做时按 next 线的正确形态补回（上游 alpha 中文键表 `details.failure.auth` 邻域确实缺这两条）。
若只想修冲突、不扩范围，可只保留英文键表 + 函数两段。

**验证（红→绿成对，本地可复跑）：**

| 判据 | 证据 |
|---|---|
| 适用性（真实 registry tgz） | **修复前**：alpha `clean 11 / conflict 2`、next `clean 13 / conflict 0`；**修复后**：alpha **`clean 13 / conflict 0`**、next **`clean 13 / conflict 0`**（两线同命令重跑） |
| 成对对照（证明与同日 T2 补丁无关） | 同命令同树只差 T2：HEAD（12 补丁）`clean 10 / conflict 2` vs T2 后（13 补丁）`clean 11 / conflict 2`，**冲突项逐字相同** |
| patch-package 忠实建模 | 两个补丁各自的 3 个 hunk 在真实上游 `0.2.1-alpha.2` 上 **`fuzz=0`** 全部可应用，drift ≤ 20 |
| 段头计数自洽 | 全部 hunk 的 `@@ -a,b +c,d @@` 与 `ctx+del` / `ctx+add` 逐一相符（修前 trajectory **不相符**） |
| 真实 `patch -p1` | 两补丁各打到一份纯净副本上：退出码 0、无 `FAILED`、关键新增行全部在位（trajectory 4 项 / deliverables 2 项） |
| 锚点唯一性 | trajectory 重做的 3 处编辑各按**唯一字符串锚点**命中**恰好 1 次**（不依赖行号） |
| 静态门禁 | `gate --tier=fast --no-cargo` 全绿 |

**未覆盖（诚实声明）**：仍只到「上下文能对上 + GNU patch 能打上」这一层；**组装态**
（`npm ci` 后 patch-package 逐条 `applied`）与「能启动」本机验不了
（`prepare:harness --force` 被 `koffi` 拦），须由 CI 的 build / portable job 按名点名确认。

### alpha 线（0.2.1-alpha.5）的移植裁定（2026-10-18；**补丁 13 → 12**）

上游 `alpha` dist-tag 从 `0.2.1-alpha.2` 一路推进到 `0.2.1-alpha.5`（alpha.3 / .4 / .5 三个增量）。

**预检基线**（`npm run check:patch-applicability -- --dsh-target=alpha --target=0.2.1-alpha.5`）：
clean 7 / conflict 6，其中 **2 个 functional**（`@deepseek-ai/dsh`、`dsh-typert-loader`）。

**做法**：三路合并移植（[`merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)
`merge` → 人工裁定 → `regen --write`），基 = `0.2.1-alpha.2` 纯净包，ours = 旧版+旧补丁，
theirs = `0.2.1-alpha.5` 纯净包。自动消解后只剩 2 个文件需人判：

| 文件 | 冲突 | 裁定 |
|---|---|---|
| `@deepseek-ai/dsh` 的 `package.json` | 1 | 取 **theirs** 整套 `dependencies`，再插入 3 条 `dsh-desktop-*`——原补丁的全部意图就是这 3 个 `+` 行（489 字节），上游版本号变动把整块拖进冲突区 |
| `dsh-client-ui-settings-models` | 4 | **退役**（见下），不迁移 |

**退役 1 个（`dsh-client-ui-settings-models`，判据成立）**：上游 `0.2.1-alpha.4` 起原生提供
「自定义模型 API 的每模型推理等级」，`0.2.1-alpha.5` 代码中实见 `reasoningLevels` prop、
`ModelReasoningEfforts` 组件、`modelReasoning*` 中英文案（含「API 参数值」「Off 语义」
「Off 以外必须有值」校验）。本补丁的形态是 `advancedExtra` 插槽 + 逗号分隔字符串 + 默认等级，
**能力严格弱于上游**；`retireWhen` 原文「官方提供 per-model 推理等级控件时」命中。
该补丁自包含（`advancedExtra` 无 `vendor/` 消费方），退役不连带其它补丁。
> 与 2026-10-07 `model-selection` 退役同性质：**上游追上我们，不是能力回退**。

**重定向 1 个（`dsh-typert-registry`，1 文件 → 3 文件）**：上游把 `lib/client.js` 拆成
`lib/client.browser.js`（655 行）/ `lib/client.node.js`（645 行）/ `lib/index.js`（632 行），
lookup 族三处注册器与三处 `v8 ignore` 注释**三份并存**。补丁按原意图在**每一份**上各重放
6 处（3 处 throw→接管 + 3 处 disposer 注释订正）；其余 6 处 `is already registered`
（真冲突检测器）在三份里均未触碰。逐文件 `node --check` 通过，与纯净版差异各 21 行。

**结果（预检口径）**：`clean 12 / conflict 0 / skip 0`；补丁文件数 13 → 12。
⚠️ 预检只判「上下文能否对上」，**不判语义**；组装（`MANIFEST.json` 逐条 `applied`）
与三平台 smoke 是独立判据。

**CI 实测（2026-10-18，run 39116222295）**：`scope=full` + `dsh_target=alpha` + 三平台全绿。
日志实证 —— `DSH_TARGET: alpha` → `staged patches for target alpha (DSH 0.2.1-alpha.5)`
→ 12 个补丁逐条 `applied`（无 skip）→ `MANIFEST: dsh=0.2.1-alpha.5 node=24.9.0 patches=12/12`
→ L2 GUI 冒烟与安装包体积采集通过。**这一轮是「真组装过」而非仅预检通过。**

### next 线（0.2.1-rc.2）的移植裁定（2026-10-18；**补丁 13 → 12**）

上游 `next` dist-tag 已从 `0.2.0-rc.2` 改指 `0.2.1-rc.2`（2026-10-17）。若不跟随，next 线
会在一条上游已离开的分支上继续打补丁，且与 alpha 线共享的大部分修复无法比对。故同轮推进。

**预检基线**（`npm run check:patch-applicability -- --dsh-target=next --target=0.2.1-rc.2`）：
clean 5 / conflict 6，其中 **2 个 functional**（`@deepseek-ai/dsh`、`dsh-typert-loader`）。

**做法**：复用 alpha 的三路合并流程与裁定，但 rc.2 相对 alpha.5 有自己的差异，额外需要人判
3 个文件（`dsh/package.json`、`ui-chat`、`deliverables`）：

| 文件 | 冲突形态 | 裁定 |
|---|---|---|
| `@deepseek-ai/dsh/package.json` | 整块 `dependencies` 对撞 | 取上游整套依赖 + 插入 3 条 `dsh-desktop-*`。**比 alpha 少一条**：`dsh-desktop-preset-transfer` 已于 2026-09-30 双线退役（上游 `agent-presets` → `agent-preset` 重铸，`vendor/` 源码已删），next 补丁里那行是残留，本轮一并去掉 |
| `dsh-client-ui-chat` | 3 处一行插入被三路合并判成 **358 行冲突区**（上游在同区域重构 `UserStyleBubble` / `PendingSteeringBubble`） | 取上游 + **按新锚点重放** 3 处一行插入：`FORBIDDEN` 分支、中英文案各一条。上游 `0.2.1-rc.2` 仍无 `message.failure.forbidden`（实测计数 0），`retireWhen` 未成立 |
| `dsh-client-ui-deliverables` | 3 处 | 两条意图都仍成立（上游 `localPathReference` 计数 0）：a) Codex 风格本地路径兜底 —— 上游把 `onlyPathWithBasename` **内联进了 Set 匹配**，兜底改挂在 `matches.size === 1 ? … : matches.size === 0 ? localPathReference(value) : void 0` 上。⚠️ **`matches.size === 0` 这个守卫不可省**：`size > 1` 是**歧义**（同一 basename 命中多个本轮产物），此时回退到 `localPathReference` 会把 `index.js` 解析成相对路径 `index.js` 并打开一个本不该打开的目标，直接违反该函数 docstring 的「Ambiguous and unknown tokens stay inert」。alpha 线自始就带这个守卫，next 线 2026-10-18 迁移时一度简化成二元三元的版本已按本条修正，两线行为现一致（行为断言见本节末）；b) `paths === null` 早退 —— 上游原样保留，照旧删除。⚠️ 上游新增 `operations` 参数（按 `argumentPath` 补匹配），与本补丁**正交**，未触碰 |

**`dsh-typert-loader` / `dsh-llm-pi-ai` / `dsh-client-ui-trajectory`**：预检判「内容匹配但行号
漂移超 20 行窗口」，三路合并自动消解（0 冲突），`regen` 时重算行号。

**同轮处理**：`dsh-client-ui-settings-models` 退役（判据同 alpha 节）、`dsh-typert-registry`
按三文件拆分重定向（逐文件 `node --check` 通过）。

**结果（预检口径）**：`clean 12 / conflict 0 / skip 0`；补丁文件数 13 → 12。
⚠️ 预检只判「上下文能否对上」，**不判语义**；组装结果须以 `MANIFEST` 为准。

**CI 实测（2026-10-18，run 39118619794）**：`scope=full` + `dsh_target=next` + 三平台全绿。
日志实证 —— `DSH_TARGET: next` → `staged patches for target next (DSH 0.2.1-rc.2)`
→ `MANIFEST: dsh=0.2.1-rc.2 node=24.9.0 patches=12/12` → L2 GUI 冒烟与安装包体积采集通过。

**`dsh-client-ui-deliverables` 兜底守卫的行为断言（2026-10-18，CodeRabbit 评审后补）**
把补丁打到一个洁净的上游树上（真实 `patch-package --error-on-fail`），再对**打补丁后的
`lib/client.js` 原文**取 `localPathReference` + `producedFileMentions` 两段做 `new Function`
求值，直接调用 `resolve()` 断言六种输入：

| 场景（`paths` / `value`） | 期望 | 修前（无 `size===0` 守卫） |
|---|---|---|
| `['a/index.js','b/index.js']` / `index.js`（歧义，2 命中） | `undefined` | **`"index.js"`（错）** |
| `['src/app.ts']` / `app.ts`（唯一 basename） | `src/app.ts` | 同 |
| `['a/index.js','b/index.js']` / `a/index.js`（精确） | `a/index.js` | 同 |
| `[]` / `src/other.ts`（零命中 + 像路径） | `src/other.ts` | 同 |
| `[]` / `npm`（裸标识符） | `undefined` | 同 |
| `[]` / `https://x.test/a.ts`（URL） | `undefined` | 同 |

⚠️ **可证伪性**：把守卫换回旧写法后，第一行从 `undefined` 变成 `"index.js"` —— 该断言
**能**捕获这个缺陷，不是恒绿的摆设。

---

### next 线（0.2.1-rc.4）的移植裁定（2026-10-29；**补丁 12 → 12，0 退役**）

上游 rc 线自 `0.2.1-rc.2` 连推两个补丁版（rc.3 于 10-23、rc.4 于 10-26），均属阶段内增量：
rc.3 给左侧栏 / 会话视图 / 右侧栏加「更多」菜单（浏览与创建插件）、修新会话草稿丢失、
把 DeepSeek API Key 适配器的模型列表更新方式与账号登录对齐；rc.4 只修 ACP 模式下诊断
输出混入 stdout。

预检 `clean 10 / conflict 2`，两处都是**机械冲突**，没有任何语义裁定：

| 补丁 | 冲突性质 | 处理 |
|---|---|---|
| `dsh`（package.json） | hunk 上下文里带 `"@deepseek-ai/dsh-hmr": "0.2.1-rc.2"` | 只把该家族版本串改成 `0.2.1-rc.4`；hunk 行号未变（`@@ -20,6`） |
| `dsh-client-ui-sidebar` | 3/3 hunk 内容匹配，行号漂 24 / 94 / 112 行（rc.3 的侧栏改动） | `relocate-patch-hunks.mjs --write` 重算行号，其余原文逐字节保真 |

另 `llm-deepseek` 的 2 个 hunk 也被 relocate 顺带重算（预检判 clean 说明漂移仍在 ±20 窗口内，
但 `patch-package` 只在该窗口内试探；重算后不再依赖余量）。**0 个补丁退役**——12 条补丁的
`retireWhen` 在本轮上游改动里均未命中。

⚠️ **`typert-registry` 的两个 hunk 保持原样**：`relocate` 报 `client.browser.js @@306` /
`client.node.js @@300`「上下文 8 行与 @@ 声明的 7 行不符」并因此定位不到。核对结论：
① `client.browser.js` / `client.node.js` / `index.js` 三个文件的 sha256 在 `0.2.1-rc.2` 与
`0.2.1-rc.4` 上**完全相同**（上游没动这三个文件）；② 该 hunk 计数自洽（旧 6 context +
1 removed = 7，新 6 context + 2 added = 8）。⇒ 这是 `relocate` 的解析口径差异，**不是本轮
引入的补丁缺陷**，故不动——改它会引入与升级无关的补丁重写。最终裁据是真实组装
（`patch-package`）结果，见本节末的组装记录。

---

### next 线（0.2.2-rc.1）的移植裁定（2026-11-07；**补丁 12 → 12，0 退役**）

上游 rc 线从 `0.2.1-rc.4` 直接跳到 `0.2.2-rc.1`（**跳过了 `0.2.1-rc.5`**，上游 Release
`dsh-v0.2.2-rc.1` 发布于 2026-11-04），跨度比 10-29 那轮大：rc.1 汇总自 v0.2.1-rc.5 以来的
变更，含统一右键 / 键盘菜单（左侧栏 / 会话视图 / 右侧栏）、自动化任务的宿主级管理、
Git 工作树入口。

**预检基线**：`clean 5 / conflict 7`（12 个补丁）。预检按**内容搜索**判定，比
`patch-package` 的「`@@ -N` 行号起探 + ±20 行窗口」宽松，因此 7 处 conflict 里只有 4 处是
真冲突——其余 3 个（`dsh-client-modules` / `dsh-client-ui-chat` / `dsh-client-ui-trajectory`）
经三路合并**自动合并干净**。

**迁移路径**：本轮统一走 [`merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)
（`merge` → 人工裁定 → `regen --write`），**未混用 `recount-patches.mjs` / `relocate-patch-hunks.mjs`**
——上游同时改了定位与上下文，纯行号重算覆盖不到。纯净树与取证目录一律放仓库外
（`D:\works\pristine\merge-next\`）。裁定依据为逐包 `retireWhen` 复核 + 上游 0.2.2-rc.1 基线。

**4 处冲突的逐个裁定**：

| 补丁 | 冲突性质 | 裁定 |
|---|---|---|
| `dsh`（`package.json`） | 上游整段重写 `dependencies` 的家族版本串，与我们在顶部插入的 3 个桌面包冲突 | **只保留桌面插入行，其余取上游**——补丁的意图是「声明桌面包依赖」，不是钉上游版本串 |
| `dsh-client-file-upload`（`lib/index.js`） | `retireWhen` 未命中（上游仍抛「已注册」错误），但上游把 `agentResolution` 收进了新字段名 | **保留「接管 + warn」语义，映射到新字段名 `this.agentResolution.resolver`**；`resolve` 形参名随上游 |
| `dsh-client-ui-deliverables`（`lib/client.js`） | 我们删掉的 `paths === null` 早退，正好落在上游新增的参数表上 | **保留删除早退的意图（含注释），参数表取上游新形态**——上游扩了形参，不能因移植把它退回旧签名 |
| `dsh-client-ui-sidebar`（`lib/client.js`） | 我们的 `data-dsh-sidebar-*` 锚点属性与上游新增的 a11y 属性 / `className` / `style` 同行冲突 | **锚点属性必留（注入挂载点），a11y 演进取上游**——两侧都要，不是二选一 |

**0 个补丁退役**——12 条补丁的 `retireWhen` 在本轮上游改动里均未命中。特别复核了
「统一右键 / 键盘菜单」是否让 `ui-*` 系补丁的判据成立：没有，上游加的是**新的**菜单入口，
不是我们补丁在做的那件事。

**`cordis-plugin-loader` 补丁重做并改名 `1.0.3` → `1.1.0`（本轮唯一的非机械改动）**：
预检阶段它报 clean，因为 `targetPackageVersion()` 对独立版本号的包**以文件名版本段为基准**
（`1.0.3` 对 `1.0.3`，自洽）——**但上游 0.2.2 已把 loader 的解析范围推到 `~1.1.0`**。真正的
因果链是：`prepare-harness.mjs` 由补丁文件名推导 `overrides`，文件名把 loader **钉回 1.0.3**，
而 1.0.3 的 `internal/config` 在 cordis 4.1 的 `Proxy.waterfall` 下取到 null `this` ⇒
L1 烟雾启动即崩（`Cannot read properties of null (reading 'entry')`，
`cordis-plugin-loader/lib/index.js:730:14`）。**这不是「保守地留在旧版」，是装错版本。**

裁定与做法：
- **不退役**。`retireWhen` 两半逐条复核：前半（官方 loader 支持从 `baseUrl` 解析裸包名）
  1.1.0 **已满足**（`createResolve(this.ctx.baseUrl)`，`resolve.mjs` 即 `import.meta.resolve`）；
  后半（上游解析器不再把绝对入口 URL 交给 loader）**未满足**——`dsh-app-boot` 仍在
  `pathToFileURL(...)`，而 B4 的产出方 `resolveProfileEntry()` 位于 `dshmarket@1.52.0`（本仓外）。
  ⇒ 保留，条数仍 12。
- **按 1.1.0 的结构重做，不是照抄 1.0.3 的内容**。裸名回退（原 `createRequire` 救援）
  **降为 `catch` 兜底**：1.1.0 自己有 `createResolve(baseUrl)`，它只在「baseUrl 够不到
  `package.json` 作用域」或「`<scope>/.cordis` 写不进去」时返回 undefined 并降级为裸
  `import(name)`（看不见只声明 CJS `main` 的包）——那正是兜底要覆盖的形状。前半（失效
  `file://` URL 修成裸名）**原样保留**，落点仍在 `composeError` 异步体顶部（B4 判据 C1）。
- **文件名必须跟着前进**。文件名版本段决定装哪一版，因此改名本身是修复的一部分，
  不能只改补丁内容。判据是**上游是否改了该包代码**，不是「DSH 版本号是否变化」——
  `patches/LAYERS.md` §3 表内旧文「一个刻意不改的值」的前提已于本轮失效（已在原位标注）。

**组装侧同批适配（非补丁）**：上游 0.2.2 把 web manifest 的单个 `favicon.svg` 换成标准 PWA
位图三件套（`icon-192.png` / `icon-512.png` / `icon-maskable-512.png`），`display` 也从
`fullscreen` 变 `standalone`。`scripts/install-brand-assets.mjs` 的旧匹配链只认
`favicon.svg`，会在组装时报 `no icon entry to replace`——本轮同批改为按**形状**匹配
（`icon-(?:maskable-)?\d+\.png`）并按 `purpose` 决定优先级，同时修掉 `replaceIconLink`
在「两个 scheme-gated link」上会写出重复标签的问题。自检 11 项（含可证伪性：旧匹配链必须
在新形态上失败），已登记 `scripts/gate-manifest.mjs` 的 `brand-assets` 门禁。

**最终裁据是真实组装**（`patch-package` 12/12 applied + 逐行读 `MANIFEST.json` 补丁表），
不是预检结论——预检 clean ≠ 组装成功，这轮 4 处冲突正是预检报 conflict 的那几条。

---

### alpha 线（0.2.2-alpha.3）的移植裁定（2026-11-08；**补丁 12 → 12，0 退役**）

alpha 线从 `0.2.1-alpha.5` 跨 minor 推进到 `0.2.2-alpha.3`（与 rc 线同一上游代次，见上一节）：
统一右键 / 键盘菜单、自动化任务的宿主级管理、Git 工作树入口。**两线由此重新站在同一个上游
minor（`0.2.2`）上**——这是自 2026-09-30 分叉（next 走 `0.2.0` / alpha 停 `0.1.7`）以来第一次。

**预检基线**：`clean 5 / conflict 7 / skip 0`（12 个补丁），其中 **3 个 functional 层冲突**
（`dsh` / `dsh-client-file-upload` / `dsh-client-modules`）——按预检口径属「缺失会阻断启动」，
必须先解决。预检按内容搜索判定，比 `patch-package` 的「`@@ -N` 行号起探 + ±20 行窗口」宽松，
因此 7 处 conflict 里只有 4 处是真冲突——其余 3 个（`dsh-client-modules` / `dsh-client-ui-chat` /
`dsh-client-ui-trajectory`）经三路合并**自动合并干净**。

**迁移路径**：与 rc 线同批统一走 [`merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)
（`merge` → 人工裁定 → `regen --write`），未混用 `recount-patches.mjs` / `relocate-patch-hunks.mjs`。
纯净树与取证目录放仓库外（`D:\works\pristine\merge-alpha\`）。逐包取证记录
`report.json`：`0.2.1-alpha.5 → 0.2.2-alpha.3`，**12 个包 / 4 CONFLICT ×1 / 2 upstream-unchanged /
6 merged-clean**（文件级计数为 8 merged-clean，`typert-registry` 一个包覆盖
`client.browser.js` / `client.node.js` / `index.js` 三个文件）。

**4 处冲突的逐个裁定**：

| 补丁 | 冲突性质 | 裁定 |
|---|---|---|
| `dsh`（`package.json`） | 上游整段重写 `dependencies` 的家族版本串（`@deepseek-ai/cordis` → `~4.0.6-alpha.2`、`cordis-plugin-include` → `~1.0.11-alpha.2`），与我们在 `dependencies` 顶部插入的 3 个桌面包冲突 | **只保留桌面插入行，其余取上游**——补丁意图是「声明桌面包依赖」，不是钉上游版本串 |
| `dsh-client-file-upload`（`lib/index.js`） | `retireWhen` 未命中（上游仍抛「已注册」错误），但上游把 `agentResolution` 收进了新字段名 | **保留「接管 + warn」语义，映射到 `this.agentResolution.resolver`**，并保留 `resolver !== resolve` 的**身份比较**（旧 disposer 因此不会清掉新注册者）；`resolve` 形参名随上游 |
| `dsh-client-ui-deliverables`（`lib/client.js`） | 我们删掉的 `paths === null` 早退，正好落在上游新增的参数表上 | **保留删除早退的意图，参数表取上游新形态**；实现用 `let path` + `if` 块而非三元链（三元里 `matches.size === 0` 与 `path === void 0` 两个条件读起来像一个条件，块形式把「先取唯一匹配，取不到才试本地路径，且仅在无匹配时」三步分开） |
| `dsh-client-ui-sidebar`（`lib/client.js`） | 我们的 `data-dsh-sidebar-*` 锚点属性与上游新增的 a11y 属性 / `className` / `style` 同行冲突 | **锚点属性必留（注入挂载点），a11y 演进取上游**——两侧都要，不是二选一 |

**0 个补丁退役**——12 条补丁的 `retireWhen` 在本轮上游改动里均未命中（与 rc 线同批复核结论一致：
「统一右键 / 键盘菜单」是**新的**菜单入口，不是我们补丁在做的那件事）。

**`cordis-plugin-loader` 补丁按 `1.0.7-alpha.2` 重做并改名（本轮唯一的非机械改动）**：
预检阶段它报 `clean`，因为 `targetPackageVersion()` 对独立版本号的包**以文件名版本段为基准**
（`1.0.3` 对 `1.0.3`，自洽）——**该判据是循环的，测不出「装错版本」**。真正的因果链与 rc 线
同形：`prepare-harness.mjs` 由补丁文件名推导 `overrides`，文件名把 loader **钉回 `1.0.3`**，
而 alpha 上游 `0.2.2-alpha.3` 已把解析范围推到 `~1.0.7-alpha.2`（cordis `~4.0.6-alpha.2`、
`cordis-plugin-include` `~1.0.11-alpha.2`）⇒ 1.0.3 的 `internal/config` 在 cordis 4.x 的
`Proxy.waterfall` 下取到 null `this`，L1 烟雾启动即崩
（`Cannot read properties of null (reading 'entry')`，`cordis-plugin-loader/lib/index.js:730:14`）。

- **补丁内容按 1.0.7-alpha.2 的结构重做，不是照抄 1.0.3 的内容**：单 hunk 从
  `@@ -271,15 +271,58 @@` 变为 `@@ -339,18 +339,64 @@`；裸名回退（原 `createRequire` 救援）**降为
  `catch` 兜底**（1.0.7 自带 `createResolve(baseUrl)`），失效 `file://` URL 修成裸名那半**原样保留**。
  改完后与 rc 线的 `+1.1.0.patch` **逐字节一致**（`md5 7a5223574b0e39d75195b4854e3ec4aa`）——
  两条线的 loader 代码同源，补丁自然同源，只有文件名版本段各自跟随本线上游。
- **文件名版本段 `1.0.3` → `1.0.7-alpha.2` 是修复的一部分**：`overrides` 由文件名推导，
  文件名写 `1.0.3` 就等于在 alpha 线上把 loader 钉回 1.0.3。

**两线补丁同源性审计（本轮新做的对照，结论留档）**：12 个包里 **8 个与 rc 线逐字节一致**
（loader / file-upload / modules / trajectory / llm-deepseek / llm-pi-ai / typert-loader /
typert-registry），**4 个不同**——`dsh`（家族版本串按线不同，预期）、`ui-chat`（hunk 起点差 1 行
`@@ -6037` vs `@@ -6038`，且 `FORBIDDEN` 那行相对 `ACCOUNT_SIGN_IN_REQUIRED` / `QUOTA` 的
插入位置不同）、`ui-deliverables`（alpha 用 `let` + `if` 块，rc 用三元链 + 2 行中文注释）、
`ui-sidebar`（**alpha 早在 2026-09-16 就退役了自定义 padding，本补丁只插一条说明注释、
`tag.textContent = css;` 原样不动；rc 线在本轮才退役，因此那一 hunk 是「替换 `tag.textContent`」**）。
两侧上游树本身不同（`lib/client.js` 行号与上下文各异），所以这 4 处差异是**真实的线间差异，
不是漂移**——12 个补丁全部 apply 成功即为证。

**最终裁据是真实组装**（`patch-package` 12/12 applied + 逐行读 `MANIFEST.json` 补丁表）：
`target=alpha`、`versions.dsh=0.2.2-alpha.3`、`patchFilesPresent=12`、12 条全 `applied`、
lockfile `86126a09dd46…`。组装侧的同批适配（brand assets 的 PWA 三件套匹配链）已在 rc 线提交里
落地，alpha 线复用同一脚本，无需再改。

---

### next 线（0.2.2-rc.3）的移植裁定（2026-11-14；**补丁 12 → 12，0 退役，1 个 hunk 补裁退役**）

next 线从 `0.2.2-rc.1` 推进到 `0.2.2-rc.3`（上游 Release `dsh-v0.2.2-rc.3` 发布于 2026-11-13，
npm `next` dist-tag 同步）。rc.3 相对 rc.1 的可见变更集中在 `dsh` 主包；**真正的结构变化在
打包形态**。

**🔴 本轮的主发现：上游 rc.2 起把 `client-ui-*` 与 `typert-registry` 的浏览器产物从
pretty-printed（万行级带缩进）改为 minified（单行压缩包）**——`ui-chat` 509KB 仅 19 行、
`ui-sidebar` 41KB 仅 2 行。这不是行号漂移，**三路合并对它无能为力**（base 与 theirs 无任何
公共行，merge-file 产出整文件冲突）。受影响的 5 个宿主文件：4 个 `client-ui-*` 的
`lib/client.js` + `typert-registry` 的 `lib/client.browser.js`。

**预检基线**：`clean 4 / conflict 8`（12 个补丁）。其中 `llm-deepseek` 是纯行号漂移
（±20 窗口外 50 行，内容匹配）、`llm-pi-ai` 是真冲突（上游重写分类函数）；其余 6 个全是
minified 形态变化。

**迁移路径**：7 个 pretty 宿主的补丁照旧走 [`merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)
三路合并；5 个 minified 宿主**逐锚点手工重建**——先在 rc.3 纯净文件上核对每个锚点字符串
**恰好命中 1 次**（fail-closed，0 或 2+ 即中止），替换后 `node --check` 逐文件过语法，再进
工作目录由 regen 统一重生成。纯净树与取证目录在仓外（`D:\tmp\dsh-migrate-022-rc3\`）。

**重建的语义判据（逐补丁）**：

| 补丁 | minified 上的落点 | 语义 |
|---|---|---|
| `ui-chat` | 错误映射 `if(code===\`QUOTA\`…)return t(…)` 前插 FORBIDDEN 分支；zh/en 字典 quota 条目后各插 forbidden 条目 | 与旧补丁同意图；插入顺序（FORBIDDEN 先于 QUOTA）随旧补丁 |
| `ui-deliverables` | `localPathReference` 函数体**逐字节取自旧 rc.1 补丁的 + 行**（pretty 形态插入 minified 巨型行间，合法且可读）；resolve 三元链扩出 `matches.size===0` 分支；`paths===null` 早退删除（注释改为块注释——minified 巨型行内 `//` 会吞掉行尾全部代码） | 与旧补丁同意图 |
| `ui-sidebar` | 3 个锚点属性落点全部幸存（`pluginCss` style tag、`ref:column` div、settingsArea div） | **padding hunk 本轮退役**（见下）；锚点属性保留 |
| `ui-trajectory` | zh/en 字典 auth→retry 相邻对（各恰 1 处）间插 quota/forbidden；`errorCode===\`AUTH\`` 映射后插 QUOTA/FORBIDDEN | 与旧补丁同意图 |
| `typert-registry`（browser） | 3 处 `throw new Error(…already…)` → `ctx.logger?.warn(…; taking over during replay)` | 与 client.node.js / index.js 的同语义 hunk 对齐；v8-ignore 注释类 hunk 在 minified 里天然消失（注释被剥离），语义由 entry 身份比较行承担 |

**🔴 补裁退役：`ui-sidebar` 的自定义 padding hunk（rc 线欠了 58 天的账）**。§3 分级表
（按包名索引、两线共用）第 97 行明文「自定义 padding 已于 2026-09-16 移除（上游原生适配
macOS，叠加会成双份留白）」，alpha 线补丁也一直是「退役注释 + `tag.textContent = css;`
原样不动」；但 rc 线补丁直到 `0.2.2-rc.1` 仍带着 UA 嗅探版 padding 替换——**上游 rc.1 的
sidebar 就已带 `topStrip` ×7 / `data-platform=darwin` ×7 的原生适配**（本轮实测），11-07
轮在 rc 线漏裁了这一条（上一节同源性审计括注里「rc 线在本轮才退役」的说法与事实不符，
以本节为准）。本轮按分级表补裁：padding 替换退役、留块注释（§7.1 规则 3：退役必须可见）、
`data-dsh-sidebar-*` 锚点属性保留（`harness-ui-inject.js` 的挂载点依赖它们）。仓内核对：
`src-tauri/frontend/harness-ui-inject.js` 只消费锚点属性，不依赖被退役的 padding。

**`llm-pi-ai` 真冲突的裁定**：上游把 `classifyPiAiError` 重写为 `statusSource` 形态
（`LEADING_HTTP_STATUS.exec(message)?.[0] ?? message`——只有**行首** HTTP 状态才参与分类，
且把 401/403 合并进一条 `AUTH` 分支）。我们的意图（403 归 `FORBIDDEN`，文案才不会显示成
「密钥无效」）上游仍未实现 ⇒ `retireWhen` 不命中，补丁保留：采上游 `statusSource` 纪律，
在合并的 `(401|403)→AUTH` **之前**拆出 `403→FORBIDDEN`（401 仍落 AUTH）。
🔴 **2026-11-14 当日勘误（qodo #22-finding-1）**：初版重建把 403/AUTH 分支放在
`isQuotaExceededError` **之前**，跟随了上游 rc.3 的语句序——那是上游 statusSource 重构的
**副产品**，不是产品决策；桌面意图一直是 **quota 优先**（rc.1 补丁与 alpha.3 补丁同序：
quota 检查先于 401/403）。初版让「行首 401/403 且正文含配额耗尽」的错误从 QUOTA_EXCEEDED
变成 FORBIDDEN/AUTH（文案错 + 两线行为分叉）。终版恢复 quota 首位：
`quota → 403→FORBIDDEN → (401|403)→AUTH`——quota 优先（两线一致）、FORBIDDEN 拆分保留、
`statusSource` 纪律保留。`llm-deepseek`
经三路合并自动干净，合并产物逐行复核：401→AUTH、403/permission_error→FORBIDDEN 的拆分
在新基线上原样落地（rc.3 的 `providerError` 结构未变），无需人工干预。

🔴 **2026-11-14 当日勘误二（qodo #22-finding-2）**：`ui-sidebar` 退役注释初版锚在
`tag.textContent=css$1;`——那是 **HeaderLeadingControls.module.css** 的 style tag；
退役的 padding 属于 **SidebarRoot.module.css** 的块（`pluginCss=tagId;tag.textContent=css;`）。
minified 后两个块都有同形的 `tag.textContent=css…` 行，初版断言的「唯一命中」命中的是**错的
块**——「锚点唯一」只保证打得上，不保证打在对的地方。终版锚改为
`pluginCss=tagId;tag.textContent=css;`（仍唯一），HeaderLeadingControls 块恢复上游原样。

**0 个补丁退役**——12 条补丁全部保留；变化只有 hunk 形态（5 个 minified 重建 + 1 个
padding hunk 退役）。

**台账（`harness-locks/dsh-releases.json`）**：`0.2.2-rc.1` → dormant（builds 原样保留），
新增 `0.2.2-rc.3` active（builds 为空 ⇒ 首个发布 n=1）；upstreamTag / upstreamCommit
按纪律留空，待发布前门（`sync-upstream-release.mjs`，本轮 `--plan` 已核实 Release 存在 +
npm 精确可解析，因脚本在「锚点已动、键未建」路径上有一个 plan 为 null 的空引用崩溃而未走
`--apply`——那是发布时刻的事，此处只登记索引层）。

**验证（分层，强弱不同）**：
- 预检 clean 12 / conflict 0（合并后复检）。
- 真实组装 `prepare:harness --force` 两轮（补丁定稿前后各一轮，最终轮为准）：MANIFEST
  `target=next`、`versions.dsh=0.2.2-rc.3`、`patchFilesPresent=12`、**12/12 applied、
  0 failed / 0 skipped**（逐行读补丁表）。
- 语义抽查（组装后 staging 树逐字 grep）：ui-chat 有 `message.failure.forbidden`、
  typert browser 有 `taking over during replay`、sidebar 有 `data-dsh-sidebar-root` 且
  **`padding-top:32px` 零命中**（退役生效的直接证据）。
- L1 无头烟雾 **5/5 PASS**（最终补丁集），日志自证 `dsh=0.2.2-rc.3 node=24.9.0 patches=12/12`。
- **scope=full 三平台烟雾全绿**（run
  [43664041543](https://github.com/wang-yi-bit64/dsh-desktop/actions/runs/43664041543)，main
  `a92d283`，2026-11-15 补跑：真实资源树 L1 + 打包 + L2 GUI + 故障注入，三平台 job 全部
  success）；alpha 线同日补跑 **run
  [43691550361](https://github.com/wang-yi-bit64/dsh-desktop/actions/runs/43691550361) 同样
  三平台全绿**（CodeRabbit #29-finding-1 指出 runbook §8.6 没有「树未变即免跑」的豁免条款，
  本仓先例是每轮推进都实跑——2026-11-15 起该句不再作依据，改为实跑证据）——发布前证据链
  （runbook §8.6「两条线各自都要有证据」）至此完备。
- 门禁：`patches` / `drift`（next 未落后：0.2.2-rc.3 ≥ 0.2.2-rc.3）/ `doc-facts` /
  `plan-facts` / `verify:fast`（除 `cargo test` 一项外全绿——`supervisor_lifecycle_races`
  在本机为已知 flaky，A/B 对照：**干净树同样失败**，与本轮零 Rust 改动无关）。
- 提交式锁 `harness-locks/next/{inputs,package-lock}.json` 经 `--update-lockfile` 重生成
  （首轮组装走了「lockfile 失配 → 在线解析」回退，staging 已是 rc.3 但锁未重写——plan-facts
  抓住后补跑 `--update-lockfile`）。

#### 2026-11-15 补勘：CodeRabbit 四个 PR 的 actionable findings 全量复核（补丁侧 4 项语义修正）

**流程教训先行**：2026-11-14 的合并只盯三平台 CI 与 check 状态，**没有读 CodeRabbit 的
review 正文**（"Actionable comments posted: N" 是独立通道），qodo 又因订阅暂停没有出
findings——事后审计（`gh api pulls/<n>/reviews` + `pulls/<n>/comments` 双通道）发现 4 个
PR 共 **11 条 actionable**（#22×4 / #26×3 / #29×1 / #30×3），全部逐条核实：#26 的 3 条已被
后续轮次修复（拒写不 restore / 扫描错误 fail-closed / 年龄判据换 PID 存活性），其余 8 条
本轮全量修复。

**补丁侧 4 项语义修正**（全部重建、组装、L1 烟雾 5/5 后落盘）：

| 补丁 | finding | 修复 |
|---|---|---|
| `cordis-plugin-loader`（**Major**） | 回退 `try` 同时包住 `createResolve` 解析与 `import` 执行 ⇒ 插件顶层异常被 catch 吞掉、半执行的模块经 **require 入口二次执行**（条件导出下 import/require 指向不同文件） | 去掉 try：require 兜底**只在 `createResolve` 返回 undefined（裸 import 降级路径）** 时发生（与 11-07 节登记的意图逐字对齐）——插件自身异常原样上抛，双入口执行消失。初版 11-07 的「catch 兜底」写宽了，本轮勘误 |
| `llm-pi-ai`（Minor） | 403 检查在 401 之前：无行首状态、正文同时含 401+403 的消息会判 FORBIDDEN，而 rc.1/alpha 判 AUTH（11-14 节的顺序裁定引入的两线分叉） | 终版顺序 `quota → 401→AUTH → 403→FORBIDDEN`（全部经 `statusSource`；上游的合并 `(401\|403)` 行被两条拆分覆盖）——401 仍落 AUTH，与 11-14 节「401 仍落 AUTH」的登记逐字一致 |
| `ui-chat`（Minor） | `message.failure.forbidden` 只登记了 zh/en；quota 键在 **8 种语言**字典里都有（ja/es/fr/de/ru/pt 缺失） | 补齐 6 种语言（逐字典锚点断言唯一命中）；8 字典全部实装 |
| `ui-deliverables`（Minor） | 带位置后缀的引用（`report.md:12`）不参与 paths/basename 匹配（后缀在 value 上）⇒ 落到 `localPathReference` 只剥后缀不查产出集 ⇒ 打开错误的文件 | `matches` 过滤**先剥位置后缀**再匹配（`report.md:12` 命中 `src/report.md`） |

**alpha 线跟进事项（登记，非欠账批次）**：alpha 的 0.2.2-alpha.3 补丁集仍是移植前形态
（loader 宽 catch、pi-ai rc.1 序、i18n 缺 6 语言、deliverables 无后缀剥离——除 pi-ai 顺序
外其余三项 alpha 本来就与 rc.1 同形，不构成两线分叉；pi-ai 顺序在 alpha 下轮推进移植时按
本节终版对齐即可）。

**门禁侧 1 项修正**（CodeRabbit #26-round2-finding）：sync 的并发比较基线与台账对象必须
来自**同一次读取**——`release-ledger.mjs` 抽出 `readLedgerFromRaw(raw)`（解析+校验），两条
写路径改为 `readFileSync` 拿基线字节后从**同一字节**解析对象。原两段式读取存在「另一写方
写入后又回滚到同字节状态」的漏检窗口。

---

### 双线（2026-12-06）：next → 0.2.2-rc.5、alpha → 0.2.3-alpha.4（**两条线各 12 → 12，0 退役**）

两线**同批**前移。上游 Release：`dsh-v0.2.2-rc.4`（模型异常响应处理、桌面端 LiveShare 创建）、
`dsh-v0.2.2-rc.5`（DeepSeek 模型使用服务端搜索）；`dsh-v0.2.3-alpha.4`（实验性 Environment
SSH 远端沙箱、会话续跑插件、工作区「归档所有会话」、启动/会话加载/页面交互提速）。

**预检基线**：next `clean 10 / conflict 2`；alpha **跨 minor** `clean 3 / conflict 9`（其中 2 个
functional：`dsh` / `dsh-client-modules`）。迁移仍统一走
[`merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)（`merge` → 人工裁定 →
`regen --write`），纯净树与取证目录在仓外（`/tmp/dsh-migrate-{next,alpha}`）。

**next 线的 2 处人工裁定**：

| 补丁 | 冲突性质 | 裁定 |
|---|---|---|
| `dsh`（`package.json`） | 上游整段依赖串随 rc.5 重写，与顶部 3 条桌面包插入冲突（三路合并实际自动消解，仍按意图重建以确认） | 取上游整套依赖 + **只保留** `dsh-desktop-client-ui` / `-hmr-fallback` / `-market-installer` 三条插入 |
| `ui-sidebar`（`lib/client.js`） | minified 产物整行冲突（rc.3 与 rc.5 无公共行） | 在 rc.5 纯净文件上按**唯一锚点**重建 3 处：`data-dsh-sidebar-root` + `-wide`、`data-dsh-sidebar-settings`、padding 退役说明注释；`padding-top:32px` 实装计数 0 |

其余 10 个补丁三路合并自动干净（`dsh-client-modules` / `ui-chat` / `ui-trajectory` 的预检
conflict 属内容搜索与行号窗口的差异，合并后 0 冲突）。

**alpha 线的主结构变化：上游 alpha.4 的浏览器产物也改为 minified**（与 rc 线 rc.2 同形）。
5 个宿主文件按唯一锚点重建：

| 补丁 | minified 上的落点 | 语义对齐 |
|---|---|---|
| `ui-chat` | `FORBIDDEN` 分支插在 `QUOTA` **之前**；8 个语言字典（zh/en/ja/es/fr/de/ru/pt）的 `message.failure.quota` 后各插 `forbidden` 条目 | 同时把 2026-11-15 rc 线的「补齐 6 语言」修正带到 alpha 线，消除两线文案分叉 |
| `ui-deliverables` | 插入 `localPathReference`（含位置后缀剥离）；`matches` 过滤先剥 `:12` / `#L12C3` 后缀再匹配；`matches.size===0` 才回退；删除 `paths===null` 早退 | 采用 rc 线终版语义（含 CodeRabbit 的位置后缀修正），保留 alpha 既有 `let path` + `if` 块写法 |
| `ui-sidebar` | `reactive` 根 div 与 `settingsArea` div 两个锚点；上游已无 `pluginCss` style tag，padding 说明注释随该代码块自然消失 | **只留锚点属性**——注入脚本的唯一依赖 |
| `ui-trajectory` | zh/en 字典 `details.failure.auth` 后插 `quota` / `forbidden`；`requestErrorMessage` 的 `AUTH` 后插两条分支 | 与旧补丁同意图 |
| `typert-registry`（`client.browser.js`） | 3 处 `throw new Error(…already…)` → `ctx.logger?.warn(…taking over during replay)` | 与 `client.node.js` / `index.js` 的同语义 hunk 对齐；minified 里 `v8 ignore` 注释类 hunk 天然消失 |

**两个 pretty-printed 宿主的真冲突**：

| 补丁 | 冲突性质 | 裁定 |
|---|---|---|
| `llm-deepseek`（`lib/index.js`） | 上游把 `providerError` / `DeepSeekFilesError` 所在区段**搬家**，三路合并把旧位置的整块判成删除（theirs 为空） | 丢弃搬移残留，在**新位置**重放两处语义：构造函数保留上游 `headers` + `retryAfterMs`，`401→AUTH`、`403→FORBIDDEN`；`providerError` 同样拆分 `401` / `403\|permission_error`，quota 检查仍在其后 |
| `llm-pi-ai`（`lib/index.js`） | 上游把 `classifyPiAiError` 改为 `statusSource` 形态（新增 `status` / `rawStopReason` 形参） | 采上游形态与 `statusSource` 纪律，按 **2026-11-15 终版顺序**：`quota → 401 AUTH → 403 FORBIDDEN → 429…`；401 不落 FORBIDDEN、quota 优先于鉴权 |

**供应链同批两处适配（非补丁文件本身，但同属推进的正确性）**：

1. **`cordis-plugin-loader` 补丁按 `1.2.0-alpha.3` 重做并改名**：alpha 上游把 loader 范围推到
   `~1.2.0-alpha.3`（cordis `~4.2.0-alpha.3`）。预检对独立版本号的包是**自洽的**（期望值来自
   文件名自身），`1.0.7-alpha.2` 会报 clean——但 `prepare-harness.mjs` 由文件名推导 `overrides`，
   它会真的把 loader 装回旧版。处理与 2026-11-07/11-08 同形：拉取 `1.2.0-alpha.3` 纯净源码，
   在新的 `composeError` 结构上重放两半意图——失效 `file://` 入口 URL 修成裸包名（B4 前半），
   以及 **只在 `createResolve` 返回 undefined 时**走 `createRequire` 兜底（11-15 终版，**不再**
   用 try/catch 包住整个 `import`，否则插件顶层异常会被吞、半执行模块经 require 入口二次执行）。
2. **内置 `NODE_VERSION` `24.9.0` → `24.23.0`**：`dsh@0.2.3-alpha.4` 的 engines 是
   `^24.22.3 || >=26.13.1`，旧的 24.9.0 在 `npm ci` 阶段即报 EBADENGINE。next 线的
   `>=24.9.0` 仍满足；`PNPM_VERSION` 不动。lockfile 已按新 Node 原子重生成。

**评审驱动的二次修正（PR #34，2026-12-06 同日，qodo / CodeRabbit / PR-Agent 共 7 条 + 1 条同类）**：
首轮提交后逐条核实，**全部成立并当场修**（无「记录不修」项）：

| 文件 | finding | 处理 |
|---|---|---|
| `cordis-plugin-loader`（Major ×2） | ① `!resolve` 分支把 require 入口放在裸 `import(name)` 之前，改变了既有加载顺序；② 有 resolver 时 `resolve(name)` 失败直接抛出，丢了「只有 `require` 条件导出」包的救援 | `!resolve` 分支恢复**裸 import 第一路径**，并先用 `import.meta.resolve(name)` **只判可解析性**（不执行；与裸 import 同一解析作用域）；不可解析才回退 `createRequire`。链接 / 执行期异常（含**插件依赖**缺失导致的 `ERR_MODULE_NOT_FOUND`）原样上抛，不会被误判成「specifier 不可解析」而二次执行；resolver 分支在 `resolve(name)` 抛错时同样救援——两处都**只把 `req.resolve` 放进 try**，`import` 在 try 外。hunk 头重算为 `@@ -579,8 +607,56 @@` |
| `cordis-plugin-loader`（同类，未报） | 失效 `file://` 修复的 warn 写成 `ctx.logger?.warn?.`，logger 缺失时静默 | 改 `ctx.logger.warn`（同文件上游另有 4 处非可选调用，logger 必然存在） |
| `typert-registry`（两侧同文，中） | `ctx.logger?.warn(...)` 在 logger 缺失时把重复注册变成**完全静默**的接管，违反 §7.1 规则 3 | 9 处改 `ctx.logger.warn(...)`（三个 lib 文件各 3 处；上游同文件另有 6 处非可选调用） |
| `ui-deliverables`（Minor） | 先剥位置后缀再匹配 ⇒ 同时交付 `notes` 与 `notes#L10` 时会打开**错的文件** | 先做**精确匹配**（原值 / basename），有命中即用；否则再剥后缀（同一行改写，hunk 头不变） |
| `scripts/package-portable.mjs`（Minor） | Windows 自测只断言 `endsWith('tar.exe')` / `includes('-C')`：裸 `tar.exe`（PATH 可能命中 GNU tar）或删掉目标目录仍会绿 | 断言改为 `/System32[\\/]tar\.exe$/` + 完整参数（`['-xf','a.zip','-C','d']`） |
| `scripts/package-portable.mjs`（Minor） | sidecar 探针 `stdio: 'ignore'` 且不读 `status`：解包失败会被误报成「包里缺 DLL」 | 断言解包成功，失败信息带退出码 / stderr（同 `verifyDownloaded` 形态） |
| `scripts/package-cli.mjs` + 新增 `scripts/zip-entries.mjs`（Low） | CLI 的诊断读取器与便携打包器的中央目录解析是两份手写实现，无任何联动 | 抽到 `scripts/zip-entries.mjs`（只依赖 `node:fs`），两边共用；`package-portable.mjs` re-export 保持导出面 |
| `patches/LAYERS.md`（Minor） | 2026-11-15 表格里的 `403\|permission_error` 未转义，GitHub 渲染把三列拆成四格 | 改为 `403\|permission_error` |

`package-cli` 自测 39 项通过；`package-portable` 的 zip 侧断言在 Windows CI 的
`portable-package:self-test` 里跑（本机 Linux 无法打包便携版，属已知边界）。

**台账推进的工具缺口（如实登记）**：两条线的锚点**同时**移动时，`--advance-key` 的单目标
入口会在写盘前的全局判据处拒绝——它先校验「**所有**在役目标的锚点在台账里都有键」，而另一条
线的键此刻也还没建（`checkIndexAgainstTargets` 对两个目标各报一条）。本次用同一份导出的纯
函数 `advanceLedgerKeys()` + `checkLedger()` / `checkIndexAgainstTargets()` 在**一次进程内**
为两条线建键（旧键置 dormant、builds 原样保留、新键 active + 空 builds），再落盘复核。
**这不是推荐路径**，是双线同批推进的工具边界；后续若再出现同批推进，`--advance-key` 应支持
多目标或先提供「预建键」的批量入口。

**验证**：

| 判据 | 结果 |
|---|---|
| 预检（合并后复检） | next `clean 12 / conflict 0`；alpha `clean 12 / conflict 0` |
| 补丁后语法自检（`node --check`） | 两棵合并树的全部 `.js` 通过 |
| lockfile | `harness-locks/{next,alpha}` 已按新锚点 + Node 24.23.0 重生成 |
| 真实组装（唯一能证明补丁落盘） | **next**：MANIFEST `target=next`、`dsh=0.2.2-rc.5`、`node=24.23.0`、`patchFilesPresent=12`、**12/12 applied**（0 failed / 0 skipped）；**alpha**：`target=alpha`、`dsh=0.2.3-alpha.4`、`node=24.23.0`、**12/12 applied** |
| 语义抽查（组装后 staging 树逐字 grep） | next：chat `message.failure.forbidden` ×9、sidebar 锚点 4 处且 `padding-top:32px` **0**、typert `taking over during replay` ×3、deepseek `FORBIDDEN` ×2、loader B4 warn ×1；alpha：chat ×9、deliverables `localPathReference` ×2 且位置后缀正则 ×2、sidebar 锚点 ×3、typert ×3（browser 与 node 各 3）、deepseek ×2、pi-ai 顺序 `quota → 401 AUTH → 403 FORBIDDEN`、loader B4 ×1 |
| 启动黑盒（本机替代 L1） | 两线各用**内置 Node 24.23.0** + 真实 `harness-node-entry.mjs` + `dsh/lib/bin.js web --patch dsh-desktop.patch.yml` 在新 `DSH_HOME` 下启动：next `phase ready 19.4s`、alpha `phase ready 14.8s`（原文 `phase ready 14803.9ms`），均打印 `dsh web: http://127.0.0.1:…/?token=…`，HTTP 303，`dsh-plugin-fault` / `did not activate` / `SyntaxError` 计数 **0**；退出后无残留进程 |
| 门禁 | 23 个可离线门禁全绿（claims / plan-facts / doc-facts / github-config / version / release-ledger / version-policy / ipc-surface / error-code-parity / install-mode / shell-pages / harness-inject / harness-entry / profile-names / fault-patterns / unwrap-hygiene / patches / patch-applicability / cargo-lock-scope / dsh-host-headless / release-workflow / release-assets / gates）；`drift` 两线均「未落后」 |
| 体积 | 本机最后一次组装（alpha）资源树 **719 MB**；最大子项 `@deepseek-ai/libreoffice-kit-linux-x64-glibc` **244 MB**（该大件自 alpha.2 起就在树内，非本轮新增）。本机无体积基线（`.workbuddy/size-baseline.json` 不存在），不做增量判定 |
| ⚠️ 本机未跑 `smoke:headless`（正式 L1） | 宿主机**没有 Rust 工具链**（`cargo: 未找到命令`），无法构建 `dsh-host-cli`，而 `smoke-launch.mjs` 以该二进制为入口。上表「启动黑盒」用同一入口脚本与同一组启动参数替代，**不能**替代正式 L1 的孤儿/退出码/超时断言——发布前须在 CI 上跑 `smoke:headless`（或三平台 `smoke.yml`）。另：alpha 组装期 `npm ci` 报了 `EBADENGINE`（本机工具 Node 24.19.0 < 上游 `^24.22.3`），**运行时用的是内置 24.23.0**，故不影响产物；CI 的 `.nvmrc` 已同步到 24.23.0 |

### 双线（2027-01-02）：next → 0.4.0-rc.2、alpha → 0.4.1-alpha.2（**两条线各 12 → 12，0 退役**）

两线同批推进：next 为同 minor 补丁位推进（`0.4.0-rc.1` → `0.4.0-rc.2`），alpha 为同 minor
patch 位推进（`0.4.0-alpha.3` → `0.4.1-alpha.2`）。上游 `dsh-v0.4.0-rc.2` / `dsh-v0.4.1-alpha.2`
分别发布于 2026-12-29 / 2027-01-01（均 prerelease）。预检 next `clean 10 / conflict 2`，
alpha `clean 7 / conflict 5`；全部补丁在**新纯净**文件上按语义重放，**0 退役**。

**逐包裁定（两线同语义）**：

| 补丁 | 新上游落点 | 重放语义 |
|---|---|---|
| `dsh`（`package.json`） | `dependencies` 首部 | 3 条桌面包插入（两线同形；alpha 上游依赖串更新后保留插入行） |
| `cordis-plugin-loader` | `EntryTree.import` | B4 失效 `file://` 入口修复 + `import.meta.resolve` 可达性 + `createRequire` 救援；alpha 文件名前进到 `1.3.1-alpha.3`（next 保持 `1.3.0`） |
| `dsh-client-modules` | `locatePkgJson` 的 `catch` | `createRequire(baseUrl).resolve(\`${expectedPackageName}/package.json\`)` 回退 |
| `dsh-client-file-upload` | `registerAgentResolver` | 重复注册接管 + warn |
| `dsh-client-ui-chat` | minified `client.js` | next：`FORBIDDEN` 分支 + 8 语言字典 `message.failure.forbidden`；alpha：上游重构为 `FAILURE_RULES`，补 `FORBIDDEN:{cause:\`forbidden\`,diagnostic:false}` + `LLM_FAILURE_CODES` 登记 + 8 语言字典 |
| `dsh-client-ui-deliverables` | minified `client.js` | `localPathReference`、bare 匹配、paths-null 兜底；采纳上游 CSS（`border-radius` 顺序 / `corner-shape`） |
| `dsh-client-ui-sidebar` | minified `client.js` | `data-dsh-sidebar-root` / `-wide` / `-settings` 三个锚点属性与上游 `windowsTitlebar` 类名改写并存（alpha 同时采纳 `ctx.uiWorkspace` 写法）；保留根节点 `ref:column`（修复旧补丁丢失 ref 导致模态层/焦点交还失效） |
| `dsh-client-ui-trajectory` | minified `client.js` | zh/en 字典 `QUOTA` / `FORBIDDEN` + `requestErrorMessage` 两条分支（与上游 `ACCOUNT_TOKEN_INVALID` 并存） |
| `dsh-llm-deepseek` | `DeepSeekFilesError` / `providerError` | 401→AUTH、403→FORBIDDEN 拆分（保留 quota 优先） |
| `dsh-llm-pi-ai` | `classifyPiAiError` | `statusSource` 形态下 `quota → 401 AUTH → 403 FORBIDDEN` 顺序 |
| `dsh-typert-loader` | `apply` 的 `flush` | 启动路径 contributor 失败降级为 `ctx.logger.error` + 带 entry 名 |
| `dsh-typert-registry` | `index.js` / `client.node.js` / `client.browser.js` | 3 处 lookup 注册改接管 + warn |

**同批供应链/声明面适配**：

1. **loader 版本前进**：alpha 上游 `@deepseek-ai/dsh@0.4.1-alpha.2` 要求
   `cordis-plugin-loader ~1.3.1-alpha.3`（补丁在该版本上干净可用），文件名随之前进；
   next 上游仍要求 `~1.3.0`，保持 `1.3.0`。
2. **`vendor/*` 的 `dsh-*` peer 区间**改锚
   `>=0.4.0-rc.2 <0.5.0-0 || >=0.4.1-alpha.2 <0.5.0-0`（union：默认 npm 预发布匹配要求
   比较器与目标同 major.minor.patch，单段区间会排除 `0.4.1-alpha.2`；union 同时满足两条
   在役线并拒绝下一 minor 探针），三个 `package.json` 同批更新；两线
   `harness-locks/{next,alpha}` 重生成。
3. **`NODE_VERSION` 不动**：上游 engines 仍为 `^24.22.3 || >=26.13.1`，内置 `24.23.0` 满足。
4. **`Cargo.lock`**：`zbus` / `zbus_macros` 5.19.2 → 5.19.3，清 `RUSTSEC-2026-0752`。

**验证**：

| 判据 | 结果 |
|---|---|
| 预检（重生成后复检） | next `clean 12 / conflict 0`；alpha `clean 12 / conflict 0` |
| 补丁语法自检 | 两线重建产物 `node --check` 全过 |
| 真实组装（唯一能证明补丁落盘） | **next** `dsh=0.4.0-rc.2` **12/12 applied**；**alpha** `dsh=0.4.1-alpha.2` **12/12 applied**（0 failed / 0 skipped）；harness-tree 完整性通过 |
| L1 无头烟雾 | next 5/5 PASS、alpha 5/5 PASS（`MANIFEST: dsh=0.4.0-rc.2 / 0.4.1-alpha.2 node=24.23.0 patches=12/12`，退出干净、无孤儿） |
| 门禁 | `gate -- --tier=fast --no-cargo`（64 步）与 `gate -- --tier=release`（63 步）全绿；`harness-tree` 规则 3a/3c/3d 通过 |

### 双线（2026-12-28）：next → 0.4.0-rc.1、alpha → 0.4.0-alpha.3（**两条线各 12 → 12，0 退役**）

两线**同批**跨两个 minor 推进（next 自 `0.2.2-rc.5`，alpha 自 `0.2.3-alpha.4`）。上游
`dsh-v0.4.0-rc.1` / `dsh-v0.4.0-alpha.3` 发布于 2026-12-26（均 prerelease）。做法：把新旧版本
全部被补丁包拉到仓库外工作目录（`D:/work-code/dsh-upgrade-040`，不污染检出），以
「旧纯净 ↔ 旧补丁后」的语义差为准，在**新纯净**文件上重放并生成新补丁；预检前先跑
`check:patch-applicability`（next `clean 4 / conflict 8`，alpha `clean 5 / conflict 7`）。

**逐包裁定（两线同语义；0 退役）**：

| 补丁 | 新上游落点 | 重放语义 |
|---|---|---|
| `dsh`（`package.json`） | `dependencies` 首部 | 3 条桌面包插入（`dsh-desktop-client-ui` / `-hmr-fallback` / `-market-installer`） |
| `cordis-plugin-loader` | `EntryTree.import` | B4 失效 `file://` 入口修复（`ctx.logger.warn` 非可选）+ `createResolve` 未定义/仅 `require` 导出时的 `import.meta.resolve` 判可达 + `createRequire` 救援（2026-12-06 评审终版语义，两线一致）；文件名前进到 next `1.3.0` / alpha `1.2.2-alpha.4` |
| `dsh-client-modules` | `locatePkgJson` 的 `catch` | `createRequire(baseUrl).resolve(\`${expectedPackageName}/package.json\`)` 回退 |
| `dsh-client-file-upload` | `registerAgentResolver` | 重复注册接管 + warn |
| `dsh-client-ui-chat` | minified `client.js` | `FORBIDDEN` 分支（QUOTA 前）+ 8 语言字典 `message.failure.forbidden` |
| `dsh-client-ui-deliverables` | minified `client.js` | `localPathReference`、bare 匹配、paths-null 兜底（alpha 保留 exact-first，next 保留 bare-filter 形态） |
| `dsh-client-ui-sidebar` | minified `client.js` | `data-dsh-sidebar-root` / `-wide` / `-settings` 三个锚点属性（上游已无 `pluginCss` style tag，注释自然消失） |
| `dsh-client-ui-trajectory` | minified `client.js` | zh/en 字典 quota/forbidden + `requestErrorMessage` 两条分支 |
| `dsh-llm-deepseek` | `DeepSeekFilesError` / `providerError` | 401→AUTH、403→FORBIDDEN 拆分（保留 quota 优先） |
| `dsh-llm-pi-ai` | `classifyPiAiError` | `statusSource` 形态下 `quota → 401 AUTH → 403 FORBIDDEN` 顺序 |
| `dsh-typert-loader` | `apply` 的 `flush` | 启动路径 contributor 失败降级为 `ctx.logger.error` + 带 entry 名 |
| `dsh-typert-registry` | `index.js` / `client.node.js` / `client.browser.js` | 3 处 lookup 注册改接管 + warn（pretty 文件保留 3 处注释订正） |

**同批供应链/声明面适配**：

1. **loader 版本前进**：`@deepseek-ai/dsh@0.4.0-rc.1` 要求 `cordis-plugin-loader ~1.3.0`，
   `0.4.0-alpha.3` 要求 `~1.2.2-alpha.4`（两者 lib/index.js 逐字节相同）。补丁文件名随之前进，
   否则 `prepare-harness` 由文件名推导的 `overrides` 会把 loader 钉回过旧版本。
2. **`vendor/*` 的 `dsh-*` peer 区间**由 `>=0.2.0-rc.2 <0.3.0-0` 改锚
   `>=0.4.0-alpha.3 <0.5.0-0`（同时满足两条在役线、拒绝下一 minor 探针），三个
   `package.json` 同批更新；两线 `harness-locks/{next,alpha}` 重生成（registry 均为
   `registry.npmjs.org`，`inputs.json` overrides 383 条、loader 分别钉 `1.3.0` /
   `1.2.2-alpha.4`）。
3. **`NODE_VERSION` 不动**：上游 engines 仍为 `^24.22.3 || >=26.13.1`，内置 `24.23.0` 满足。

**验证**：

| 判据 | 结果 |
|---|---|
| 预检（重生成后复检） | next `clean 12 / conflict 0`；alpha `clean 12 / conflict 0` |
| 补丁语法/计数自检 | 两线 24 个补丁 hunk 计数自洽、重建产物 `node --check --input-type=module` 全过；`typert-registry` 多文件补丁无空行分隔（patch-package 可解析） |
| 真实组装（唯一能证明补丁落盘） | **next** `dsh=0.4.0-rc.1` **12/12 applied**；**alpha** `dsh=0.4.0-alpha.3` **12/12 applied**（0 failed / 0 skipped） |
| L1 无头烟雾 | next 5/5 PASS、alpha 5/5 PASS（`MANIFEST: dsh=0.4.0-… node=24.23.0 patches=12/12`，退出干净、无孤儿） |
| `harness-tree` | 组装树规则 1/2/3 通过（含 `vendor/*` peer 3a/3c 与 lock 3d） |
| 门禁 | `--tier=fast --no-cargo` 全绿（含 `patches` / `patch-layers-selftest` / `harness-lockfile:self-test`）；`drift` 两线不再落后 |

**如实登记的上游兼容变化（本轮未改代码，属既有 CX-17 遗留）**：上游 0.2.2-alpha.3 起
`DSH_BUNDLED_PRIMARY_RUNTIME` 已改名 `DSH_PRIMARY_RUNTIME`，且 0.4.0 的
`dsh-skill-office` 资产布局改为 `assets/office/SKILL.md`（不再有
`office-docx`/`office-pptx`/`office-xlsx` 与 `check_office.py`，上游改由 `office` 路由技能 +
Host 侧 Office 工具承担）。本仓 `runtime-locks/primary-runtime.json` 的 `officeSkills` 与
Rust/脚本侧的旧载荷布局因此**刻意未动**（改动会连带破坏 `fetch-primary-runtime` /
`prepare-primary-runtime` / `paths.rs` 的 fail-closed 判据，超出本轮补丁迁移范围）；
`web` profile 下该载荷本就未被上游消费（workspace-dependencies 仅对 `desktop` profile 生效）。

### next 线（0.2.0-rc.2）与 alpha 线（0.1.7-alpha.2）的移植裁定（2026-09-30）

本轮推进的**做法**是把升级清单 §2 的三路合并移植**工具化**：新增
[`scripts/merge-migrate-patches.mjs`](../scripts/merge-migrate-patches.mjs)（`merge` 模式产出
「新版纯净 ↔ 已解决」两棵树与冲突清单，`regen` 模式从两棵树 `git diff --no-index` 重生成补丁）。
它把「摆三棵树、跑 git merge-file、再重生成补丁」这段此前纯手工的工序变成可复跑的命令，
24 个 hunk 级冲突逐条可审。**语义裁定仍由人做**，工具只保证文本合并与行号正确。

**预检基线**（本轮开始时）：next 对 0.2.0-rc.2 clean 2 / conflict 12；alpha 对 0.1.7-alpha.2
clean 4 / conflict 9。经 merge 工具自动三路合并后，需要人工裁定的只剩 **5 个包 55 处冲突**
（workspace 29 / settings-models 13 / agent-preset 7 / chat 3 / deliverables 2 / llm-deepseek 1）。
裁定的最终结果：**四个包整体退役**（上游已完整覆盖我们的意图或锚点结构性失效），
三个包按语义重做，其余七个零冲突接受。

**四个整线退役（按 retireWhen 逐条核实上游实现后裁定）**：

| 补丁 | 退役判据的核实结果 | 结论 |
|------|--------------------|------|
| `dsh-client-ui-layout` | next 0.2.0-rc.2 与 alpha 0.1.7-alpha.2 均有 `computeColumns(…, collapsedWidth)` + `data-platform` 推导（`lib/client.js` 实测命中三关键词） | **两线退役**（next 线原「待跟进」的预言兑现） |
| `dsh-client-ui-workspace` | 两线上游均原生 `completionUnread` → `SessionStatusDots`/`StateDot` 未读完成态 + 完整会话行样式（含 hover 卡片） | **两线退役**；「手动标记未读」如需在新结构上恢复，另立批次 |
| `dsh-client-ui-model-selection` | next 上游自带模糊搜索 + 键盘选择（`search`/`fuzzy`/`moveFocus` 实测命中）；alpha 上游仅有 `moveFocus`，**无搜索** | **仅 next 退役**；alpha 保留（同包两通道不同命，正是分级表按包名登记的代价与价值） |
| `dsh-client-ui-agent-preset` | 上游重写为**卡片式**预设管理 UI（`cardBroken`/`guideTitle` 键域；2089 → 1702 行），旧菜单/对话框锚点整体消失——`copyTitle` 等 9 个 locale 键归零 | **两线退役**（「上游重构使补丁前提失效」）；**整条预设传递链路同轮退役**：插件 `dsh-desktop-preset-transfer` 依赖的 `@deepseek-ai/dsh-agent-presets`（roots/scanRoot 文件模型）被上游重命名并重铸为 `@deepseek-ai/dsh-agent-preset` + agentPresets 注册模型，四个导入符号（`COMPOSITION_FILE`/`SETTINGS_NAMESPACE`/`scanRoot`/`writableRoot`）整体消失，插件无法移植。vendor 源码已删，`@deepseek-ai/dsh` 补丁的依赖声明与 `build/dsh-desktop.patch.yml` 的 insert 行同步移除。**恢复前提**：上游重新暴露文件系统预设根，或有新 UI 消费方重建导入/导出 |

**三个包的语义重做（上游新结构 + 保留我们的增强）**：

- **`dsh-client-ui-chat`**：取上游新增的 `ACCOUNT_*` 错误码与「额度已用尽」文案，
  重放我们的 `FORBIDDEN` 分支（`code === "FORBIDDEN"` → zh/en 词条）——上游尚无此码。
- **`dsh-client-ui-deliverables`**：延续 alpha 线先例——取上游新路由
  （`owner.openFile` + `presented.previewButton`），**只保留本仓增强** `localPathReference`
  （Codex 风格本地路径解析；上游无等价物），并再次移除 `paths === null` 的提前返回
  （否则无产物回合里本地路径引用永不出现）。
- **`dsh-llm-deepseek`**：上游把 `httpErrorCode`（status if 链）重构为 type-based
  `providerError`，403 并入 AUTH。**在两处映射点**（`providerError` 主链 + FILES API
  上传链）重放「403 → FORBIDDEN」拆分——这是本补丁的全部意图，缺任一处的后果都是
  上传失败仍显示为鉴权错误。
- **`dsh-client-ui-settings-models`**：Provider 选择器/搜索**整体退役**（上游新增
  「目录 / 自定义」SegmentedControl 添加流，`addMode`/`addCatalog` + 候选搜索 `fetchSearch`，
  官方提供等价能力）；**每模型推理等级保留并重接**——上游源码两处明确注释
  「There is deliberately no reasoning-effort control… it is a per-MODEL capability」，
  而恰是我们的 `ModelReasoningEffortsField` 走的 per-model 层：经上游 `ModelRow` 的
  `advancedExtra` 插槽注入（alpha 线先例在新基线上的延续），locale 三键（en+zh）随之重放。

**顺带的正确性发现**：上游 `settings-models` 的 `providerError` 主链里 403 已并入
`AUTH`，但 FILES API 仍单列 403；两处不一致——我们的 FORBIDDEN 拆分**必须两边都改**，
只改主链会让上传类 403 走新码而消息报旧文案（这正是补丁预检「上下文对上 ≠ 语义成立」的实例）。

**退役后的净结果**：next 14 → 10 条、alpha 13 → 11 条。

**体积（清单 Step 6，如实记录）**：本轮推进的资源树实测 **464.1 MB**（`harness/` 377.8 MB +
内置 Node 85.5 MB，`npm run size:report` 口径三）。**开工时未采集 0.1.5-rc.3 的基线体积**
（本批次由用户指令在中途启动，Step 1 的基线四项只完成了 git 提交记录一项），因此无法给出
增量对比——0.2.0 线新增的文档预览依赖（libreoffice-kit 等）在 alpha.2 时期已引入过同类项，
但 next 线从 rc.3 到 0.2.0-rc.2 的具体增量未测。**后续升级仍应按 Step 1 先落体积基线。**

**组装期抓到的第五个退役（本批次唯一由门禁而非预检发现的）**：`dsh-desktop-preset-transfer`
插件无法在两条新线上解析导入——上游把它依赖的 `@deepseek-ai/dsh-agent-presets`
（preset roots / scanRoot 文件模型）**重命名并重铸**为 `@deepseek-ai/dsh-agent-preset`
+ `agentPresets` 服务（register/activate 注册模型，`acquireScope`/`mount`/`recompose` 一套
新方法），插件入口的四个符号整体消失。`check:patch-applicability` 只查补丁不查 vendor 插件，
因此它是**组装后的树健全性门禁（规则 2：桌面插件入口裸导入必须可解析）**抓到的——
这正是该门禁存在的理由（「装得上、起不来」）。裁定：整条预设传递链路退役
（UI 消费方已同轮退役，无第二个消费方；文件系统预设根模型在上游已不存在，
照旧 API「移植」= 在已消失的语义上造假）。三处联动移除 + vendor 源码删除。

### 桌面启动缺陷修复（B2，2026-10-10）：两线同批新增 2 个补丁

> 背景：用户报告 `0.2.0-rc.2.1` / `0.2.1-alpha.1.1` 上「启动报错进不去」「装完切不到其他模式」
> 「首次启动插件加载不了」。逐条取证后落到两处运行时契约缺陷，两线形态相同，故同批新增。

**新增补丁（按包名，两线各带自己的版本段）：**

- `@deepseek-ai/dsh-typert-loader`——把启动路径的 contributor 注册失败从 **fatal** 降级为
  **带 entry 名的 logged error**。上游在动态路径（`ctx.on("internal/plugin")` 的 microtask 分支）
  已经只 `logger.error` 不抛，启动路径却 `throw new AggregateError`；而 typert-loader 是 profile 的
  一个 loader entry ⇒ **一个插件的 typert 声明有问题，整棵插件树加载失败**。
- `@deepseek-ai/dsh-client-file-upload`——`registerAgentResolver` 从「已注册即抛」改为
  **接管 + warn**。Cordis `Fiber._reload()` 会**先重跑 apply、后处置上一轮 effects**，
  所以「已注册」在重放时序里是**正常**的，抛错会让 session-controller 整个 fiber 回滚，
  连带摘掉它注册的 `typert.lookups.configure("agent"/"session")`。

**两处与批次计划书不一致，在此记录（偏差必须可查）：**

| # | 计划书写的是 | 实际做的是 | 原因 |
|---|---|---|---|
| 1 | 改 `dsh-api-session-controller`（让**调用方**幂等） | 改 `dsh-client-file-upload`（让**服务**可重入） | 幂等性属**服务契约**。`registerAgentResolver` 全树只有一个调用点（`session-controller:2851`），但非幂等的根因在服务侧——「reload 先重跑后处置」是**运行时契约**，任何消费者都会踩，改调用方只能修一处；且调用方拿不到「别人的」disposer，先 dispose 会把另一个仍活着的 owner 打坏。服务侧改法（接管 + warn）由旧 disposer 的 `=== resolve` 比较保证不乱清 |
| 2 | ③（可选）`dsh-agent` resolver 兜底 | **不做** | 兜底要「冷会话也能解析出 Agent」＝接持久化层，本机**无法验证**（组装被 `koffi` 拦、无真实网关）。按「无法验证不得声称可用」放弃；真正缺的 lookup 已由补丁 2「不再丢失」覆盖 |

**验证（全部成对红→绿，本地可复跑）：**

| 判据 | 证据 |
|---|---|
| 补丁能否干净落盘 | 用**真实 `patch-package`**（不是本仓自写的匹配器）在仓库外临时 app 根上打：两线各 2 包全部 `✔`、退出码 0；LF 形态落盘**逐字节等于预期且零 CR** |
| 本机 CRLF 工作树的副作用 | 同补丁转 CRLF 后仍 applied 成功，差异**恰好**是新增行尾部 8 / 4 个 `\r`。显式断言而非忽略：`core.autocrlf=true` 只作用于**工作树**，blob 是 LF，所以 CI 无此差；本地组装产物与 CI 会有字节差，必须被看见 |
| typert 降级行为 | 桩 ctx 真跑 `apply()`：红=纯净模块抛 `AggregateError` 且指名坏 entry；绿=resolve、恰 1 次 `logger.error`、**好 entry 照常注册**（是「跳过坏的」而不是「整树放弃」） |
| file-upload 幂等行为 | 红=第二次注册抛 `already registered`；绿=接管 + 恰 1 条 warn；且**旧 disposer 在新注册之后才运行**（正是 `_reload()` 的顺序）不会清掉新 resolver |
| lockfile 是否需重生成 | 用本仓 `lockInputsMatch` 复算：两线 `ok=true`。原因：这两个包在快照 `overrides` 里**本就存在且同值**（`--update` 会把整个 `@deepseek-ai/dsh-*` 家族钉进快照），新增补丁只是把它们从「家族钉死」挪进「基础 override」，值不变 ⇒ 规则 2 仍满足。负控（值改错 / 注入快照外包名）均 `ok=false`，证明判据在工作 |
| 静态门禁 | `patches`、`harness-lockfile`、`harness-entry`、`harness-inject` 全绿 |

**未覆盖（诚实声明）**：组装态「12/12 applied」与「能启动」**本机验不了**（`prepare:harness --force`
被 `koffi` 拦，见 `docs/incidents/local-toolchain-limits.md`），须由 CI 的 build / portable job 在
`prepare:harness` 之后按名点名确认。

---

### typert lookup 守卫（T2，2026-10-14）：两线同批新增 1 个补丁

> 背景：与 B2 同源。B2 修的是 `dsh-client-file-upload::registerAgentResolver` 在**重放**时抛错；
> 复查同一条重放链时发现上游 `dsh-typert-registry` 的 lookup 族注册器有**同一形状**的守卫，
> 且上游把那个错误前提**写死成了注释断言**并配 `v8 ignore` 标为不可达——注释说
> 「duplicate configuration is rejected, so this effect remains the key's unique owner」，
> 但 `Fiber._reload()` 是**先重跑 apply、后处置旧 effects**，所以「键已在册」在重放时序里
> 恰恰是**正常**的。两线形态完全相同，故同批新增。

**新增补丁（按包名，两线各带自己的版本段）：**

- `@deepseek-ai/dsh-typert-registry`——lookup 族三处注册器由「已在册即抛错」改为**接管 + warn**，
  并把配套的错误注释与 `v8 ignore` 一并订正。抛点在 `ctx.effect(...)` **之前**（apply 期），
  故抛错会让 owner fiber 回滚。

**12 处改动 = 2 文件 × 2 线 × 3 方法（throw）+ 3 注释订正：**

| # | 位置（纯净底版行号，两镜像逐字节相同） | 方法 | 原行为 → 补丁后 |
|---|---|---|---|
| 1 | `lib/index.js:189`（throw @191） | `LookupStore.configure` | `throw new Error(…resolver is already configured)` → `ctx.logger?.warn(…taking over during replay)` |
| 2 | `lib/index.js:214`（throw @220） | `LookupStore.register` | `throw …is already registered` → 同上接管 + warn |
| 3 | `lib/index.js:286`（throw @288） | `ContextStore.configureHost` | `throw …resolver is already configured`（host-context）→ 同上 |
| 4-6 | `lib/index.js` 三处 disposer 注释 | `resolvers/providers/hostResolvers.get(key) !== entry` 之上 | `/* v8 ignore next -- duplicate … unique owner. */` → `/* 该分支**可达**：… */`（**去掉** `v8 ignore`） |
| 7-9 | `lib/client.js:981 / 1006 / 1078`（throw @983 / 1012 / 1080） | 同 1-3 | 同上（client bundle，缩进多一层） |
| 10-12 | `lib/client.js` 三处 disposer 注释 | 同 4-6 | 同上 |

补丁统计：**12 hunk / +30 / −12 行 / LF**，两线一致。

**范围界定（为什么只动这 3 个方法）：**

同文件另有 **6 处** `is already registered`（纯净 `lib/index.js` 的 `:75` / `:76` DescriptorStore 端点与 id、
`:143` Remote package、`:322` provider table、`:482` package face、`:497` schema）——这些是**真冲突检测器**，
接管会吞掉真错，**一律不动**。`LookupStore.register` 里那条「lookup wire 声明不得中途改变」
（`:229` `changed its wire declaration during this registry lifetime`）同样**保留**：它检测的是真冲突，
而接管只覆盖「同一 key 再注册」这一种情形。

**为何归 `ui-behavior` 而不是 `functional`（举证责任逻辑）：**

§4 规则 3 把 `functional` 的准入写成**「缺失即起不来」**——这是一个需要**举证**的强主张。
本机真机 Cordis 夹具**未能构造出该路径的可达形态**：同插件双挂载会先撞上 Cordis 自身的同名
服务守卫（`service "sessionController" has been registered at <…>`），而首次 apply 一旦抛错则
`resolvers` 归空、无残留键（抛点在 `resolvers.set` **之前**）。
⇒ 「未构造出」≠「不存在」，但**举证未成立**，按规则 3 宁可归 `ui-behavior`（缺失仅少一层纵深防御）。
真正可达的那条（apply 后段、无 Cordis 保护的 `registerAgentResolver`）由同批的
`@deepseek-ai/dsh-client-file-upload` 负责。

**验证（全部成对红→绿，本地可复跑）：**

| 判据 | 证据 |
|---|---|
| 补丁能否干净落盘 | 生成器 `.workbuddy/tmp/gen-t2-patches.mjs` 自检：用**真实 GNU `patch -p1`** 打在纯净副本上，产物与生成器输出**逐字节相同**（两线） |
| 改动命中数 | 12/12 处各命中 **恰好 1 次**（`expect: 1` 硬断言，未命中即失败） |
| 行为红→绿 | `.workbuddy/tmp/verify-t2-behaviour.mjs`：**通过 64 项 / 失败 0 项** = 2 线 × 2 镜像（host `lib/index.js` 走真 `import()`；client bundle 走桩 `__ModuleLoader__`）× 3 用例 + 负控。红=抛 `already configured`；绿=不抛 + 恰 1 条 warn + 可正常 resolve。**负控保留**：`provider('dsh.agent.CHANGED')` 仍须抛 `changed its wire declaration during this registry lifetime`（证明接管没有把真冲突检测器一起放倒） |
| 分级表覆盖 | `node scripts/patch-layers.mjs --self-test` 两线全绿，各 **13** 个补丁**全部**有分级（新补丁若漏登记则该项即红） |
| lockfile 是否需重生成 | `lockInputsMatch` **三态实测**（`.workbuddy/tmp/verify-lockfile-inputs.mjs`，10/10）：改前 `ok`、**改后 `ok`**、两项缺陷注入均 `ok=false`。原因同 B2 一行：该包在快照 `overrides` 里**本就存在且同值**（`next=0.2.0-rc.2` / `alpha=0.2.1-alpha.2`，`--update` 把整个 `@deepseek-ai/dsh-*` 家族钉进快照），新增补丁只是把它从「家族钉死」挪进「基础 override」。另核对提交式 `package-lock.json`：该包**实际解析版本 = 补丁目标版本**（逐线一致）⇒ `npm ci` 装出的树里 patch-package 打得上 |
| 静态门禁 | `npm run gate -- patches` 全绿 |

**已知副作用（记录，非缺陷）**：`stagingInputsMatch()` 用 `JSON.stringify(overrides)` 比对，**键序敏感**；
新增补丁使该签名改变 ⇒ 本机快速路径失效、走完整重组。补丁集本来就变了，重组是**正确**行为。

**未覆盖（诚实声明）**：组装态「13/13 applied」与「能启动」**本机验不了**
（`prepare:harness --force` 被 `koffi` 拦，见 `docs/incidents/local-toolchain-limits.md`），
须由 CI 的 build / portable job 在 `prepare:harness` 之后按名点名确认。

---

### market 热挂载入口 URL（B4，2026-10-10）：**扩展既有补丁，不新增文件**

> 背景：同一个用户报告里第 5 条是「装完首启点插件加载不了」。市场日志
> （`profiles/web/.dsh-market/log.ndjson`）原文给的失败是
> `failed to import loader entry mkt-furongjun1999-dsh-memory (file:///…/node_modules/@furongjun1999/dsh-memory/index.js): Cannot find module '…\@furongjun1999\dsh-memory\index.js' imported from …\.dsh-market\`。

**根因（实测，逐条可查）：**

1. **入口 specifier 是一条死路**：热挂载把裸包名解析成了**绝对 `file://` 入口 URL**，而该 URL 指向
   **不存在的文件**——`<pkgDir>/index.js`。该包的真实入口由 manifest 声明
   （`type: module`、`main: lib/index.js`、`exports["."].import: ./lib/index.js`），**没有** `index.js`。
2. **`~` 是日志产物，不是 specifier 的一部分**（报告原假设在此被**证伪**）：`…/dshmarket/lib/log.js`
   的 `sanitize()` 会把 `homedir()` 折叠成 `~`（隐私处理）。原始 message 里是
   `C:\Users\Administrator\AppData\…`，写成 `~\AppData\…` 只是落盘时的替换。按"畸形 specifier"去找
   构造点会找错方向。
3. **为什么 loader 救不了它**：`EntryTree.import()` 的兜底只处理**裸包名**（`require.resolve(name)`）。
   绝对 `file://` URL 既不是相对 specifier、`require.resolve` 也不接受 URL ⇒ 兜底整段失效。
4. **产者不在本仓可控面内**：`resolveProfileEntry()`（把裸名转成绝对入口 URL 的那个函数，失败时
   回退硬写 `join(packageDir,'index.js')`）只存在于 **`dshmarket@1.52.0`** 里；本仓 vendored
   `vendor/dshmarket` 是 **1.40.0**（`hot.js` 只写裸名，**不含**该函数），且 `origin/main` 同为
   1.40.0、`resolveProfileEntry` 在全仓**零命中**。即：缺陷的**产者**不在 `vendor/**` 里。

**方案级偏差（必须记）：施工面从 `vendor/dshmarket/**` 迁到 loader 补丁。**

| # | 计划书写的是 | 实际做的是 | 原因 |
|---|---|---|---|
| 1 | 改 `vendor/dshmarket/**` 的 hot-mount 路径构造 | 扩展 `@deepseek-ai/cordis-plugin-loader` 既有补丁 | 本仓 vendored 的 1.40.0 **根本没有那个构造点**（它写裸名）——照计划改会去修一个不存在的函数。把补丁加在 loader 这一侧，收益是**与市场版本无关**：任何版本的市场交来失效的绝对入口 URL，热挂载都不会再无声失败 |
| 2 | （报告未写）救援落在 import 的 `else` 分支 | 落在 `composeError` 异步体**顶部**（先修 specifier，再走原有三条路） | **行为夹具当场判红**：`this.ctx.loader.internal` 存在时第一路直接 `return`，`else` 分支在真机上**永不可达**——按原写法这条救援在发生缺陷的配置里等于没写（判据 C1） |

**验证（`.workbuddy/tmp/verify-b4-loader.mjs`，`node --expose-internals`，19/19 PASS）：**

| 判据 | 证据 |
|---|---|
| 缺陷本体（成对红→绿） | 同一夹具、同一 URL：未打补丁 ⇒ `ERR_MODULE_NOT_FOUND`；打补丁 ⇒ 解析成功且 token 命中（ESM-only 包，`exports` 只给 `import` 条件、**故意不放 index.js**） |
| 降级可见 | 替换触发时留下 warn，且 warn 里出现反解出的裸名（AGENTS §7.1 禁无声降级） |
| 负控 1：不得凭空造模块 | 包**本身**不存在时，修后仍必须失败 |
| 负控 2：不得误触发 | 裸名缺失仍按原样失败，且**零 warn**（证明救援没被走进） |
| 不回归 | 裸包名 / **存在**的绝对 `file://` URL / 缺失的相对 specifier —— 两种变体行为一致 |
| 反解正确性 | 作用域包 `@scope/pkg` 取两段；pnpm 虚拟 store `.pnpm/<n>@<v>/node_modules/<n>/…` 取**最内层**（夹具按 pnpm 真实形态补了顶层链接，否则测的是"没装"而不是"取错") |
| 已知边界（留档） | 宿主**无** `internal` 时，第二路（CJS `require.resolve`）救不了 ESM-only 包 ⇒ 仍失败。该配置不是缺陷发生的那种（真机 `internal` 必然可用，否则错误里的 base 不会是被 baseUrl 锚定的 `.dsh-market/`）；同一宿主下 CJS 包可成功，证明第二路本身有效 |
| 补丁能否干净落盘 | `git apply --check` 与 GNU `patch --dry-run` 均通过；真实 `patch -p1` 落盘结果与生成器产物**逐字节相同**；`node --check` 语法通过；LF 落盘零 CR（本机 `core.autocrlf=true` 只作用于工作树） |
| 对**真实发布包**的适用性 | `check-patch-applicability` 双线各 12/12 clean（`--target=0.2.0-rc.2` / `--target=0.2.1-alpha.1 --dsh-target=alpha`） |

**未覆盖（诚实声明）**：①组装态（`prepare:harness` 之后）与真机热挂载**本机验不了**——`koffi` 拦
`--force`、L1 让 `smoke:headless` 必红、捆绑 Node 24.9 在本机跑不了脚本（三条都先于 B4 存在）；
②夹具跑在托管 Node 22.22.2 上，**未**在捆绑的 24.9 上复跑（同上，本机跑不了）。

---

## 4. 维护规则

1. 新增补丁 → 在 `scripts/patch-layers.mjs` 的 `PATCH_LAYERS` 中登记（**包名** + layer + why +
   retireWhen + **regressionTest**），并在本文件对应小节补一行。未登记会被 `npm run gate -- patches` 报为问题。
   该表按包名索引，因此**加一条上游通道不需要动它**；只有新包才要补。
   `functional` 层的 `regressionTest` **必填**（`路径::符号` 或 `none: <理由 + 销账批次>`），
   格式与判据见下文 §5。
2. 删除补丁 → 同步删除分级表条目；`--self-test` 会检查「分级表引用了不存在的包」与
   「目录里有未登记的补丁」两侧。
3. 调整层 → 必须同时说明理由；`functional` 只收「缺失即起不来」的补丁。
4. 上游补齐某项能力后 → 按 `retireWhen` 退役该补丁，而不是让它继续漂移。
5. **移植补丁到另一条上游线**（新增目标、推进基线）→ 三步缺一不可：
   1. `npm run check:patch-applicability -- --dsh-target=<源> --target=<目标版本>`
      看哪些干净、哪些冲突（它现在也会报「内容匹配但行号漂移超窗」）；
   2. 冲突的按语义重做（见上文 alpha 线的做法），**改完必须重算行号**：
      `node scripts/recount-patches.mjs --dsh-target=<目标> --pristine=<未打补丁的包根>`；
   3. `npm run prepare:harness -- --dsh-target=<目标> --force` 真实组装并确认**本目标**全部 `applied`（条数以
     `node scripts/patch-layers.mjs --list --dsh-target=<目标>` 为准，不在此写死）
      ——**这一步不可省略**：预检与真实组装在行号口径上不同，只有它能证明补丁真的落盘。

---

## 5. 退役复核与回归测试指向（V6，2026-10-28）

> 背景：`docs/dev-plan-external-assessment-response.md` §3 V6。评估说「补丁层是长期维护
> 成本中心」，本仓复查后的真缺口只有两条：**①补丁改了运行时行为时没有「移除补丁即红」的
> 回归测试指向**（一个在解冲突时被改回上游写法的补丁仍能过组装 + 分级门禁，因为
> applicable ≠ 语义还在）；**②上游发布新版本时没有触发退役复核的机制**——
> `retireWhen` 写的是「官方做 X 时退役」，而没人盯着官方做没做 X。

> ⚠️ **同时纠正计划文档的一处错**：§3 V6 的「⚠️ 更正（2026-10-27 复审）」段称
> `retireWhen` 已由 `auditPatchLayers` **强制非空**——**不成立**。2026-10-28 逐行核对：
> 该函数此前只校验 `why`，`retireWhen` 全仓**零门禁**（`grep -rn retireWhen scripts/` 只命中
> 读它的 `report-patches.mjs`）。本批把这条补上（判据见 §5.3 的 V-1）。

### 5.1 `regressionTest` 的固定格式

写在 `scripts/patch-layers.mjs` 的 `PATCH_LAYERS` 条目里（**独立字段，不塞进 `why` 末尾**——
`why` 是给人读的散文，往里嵌机器格式会让「散文改一个标点 ⇒ 解析静默归零」重演 E5-空事故）：

| 形态 | 写法 | 判据 |
|---|---|---|
| 指向 | `scripts/<file>.mjs::<symbol>` | 路径必须存在；`symbol` 必须在该文件里**有声明**（`function`/`const`/`let`/`var`/`class`，可带 `export`）——只在注释里出现**不算** |
| 无载体 | `none: <理由>` | 理由 ≥ 10 字，且必须点名「为什么没有离线载体」+ 销账批次 |

`functional` 层**缺该字段直接判红**（那一层的定义就是「缺失即起不来」，连一条回归指向都没有
等于替一个没人验过的主张背书）；`ui-behavior` 层可以不填。

### 5.2 V6-0 盘点：5 个 `functional` 补丁的回归载体

盘点日期 2026-10-28，对象 = `next` / `alpha` 两线各 5 个 `functional` 补丁（两线同名同判据）。
分类口径：**A** = 仓内已有载体；**B** = 可新写离线测试（不联网、不需组装树）；**C** = 无诚实载体。

| # | 补丁（包名） | 行为落点 | 现有载体 | 分类 | 结论 |
|---|---|---|---|---|---|
| 1 | `@deepseek-ai/dsh` | `package.json` 里声明 3 个 `dsh-desktop-*` 依赖 | 无 | **B → 已落地** | 静态三面契约：补丁 `+` 依赖行 ↔ `build/dsh-desktop.patch.yml` 的 `insert: name` ↔ `vendor/<name>` 目录，三面必须相等。指向 `scripts/verify-patch-layers.mjs::checkDesktopDependencyDeclaration` |
| 2 | `@deepseek-ai/cordis-plugin-loader` | `EntryTree.import` 里修复失效的绝对 `file://` 入口 + 裸名 `createRequire` 回退 | 无（B4 的夹具在工作区外，未入仓） | **C** | 需真实上游模块 + stub ctx 才能构造「失效绝对入口」；本机只有 gitignored 的 `harness-deps/`，CI 无组装树 |
| 3 | `@deepseek-ai/dsh-client-modules` | `ClientModuleRegistry` 的 `${pkg}/package.json` 解析回退 | 无 | **C** | 解析发生在私有方法里，需真实上游类 + `node_modules` 布局；离线只能验「抄下来的副本」= 造假测试 |
| 4 | `@deepseek-ai/dsh-typert-loader` | 启动路径 contributor 失败降级为带 entry 名的 logged error | 无（B2 的桩 `apply()` 夹具未入仓） | **C** | 需真跑 `apply()`（依赖上游 loader/ctx 与 Cordis fiber 时序） |
| 5 | `@deepseek-ai/dsh-client-file-upload` | `registerAgentResolver` 由「已注册即抛」改为接管 + warn | 无（T2 的夹具未入仓） | **C** | 接管语义依赖 `Fiber._reload()` 的重放时序（先重跑 apply、后处置旧 effect），离线无诚实载体 |

**C 类缺口（显式记账，不造假测试）**：2~5 号四个补丁目前只有 `none: <理由>` 声明，
`verify-patch-layers.mjs` 每次运行都会把「显式无载体」计数打进摘要行。
销账批次：**V6-B**（= 把这四个夹具从工作区搬进仓，并解决「CI 无上游代码」这个前提——
大致形态是把 pristine 上游包按目标钉成 CI 可拉的小夹具，或在 `harness-deps/` 组装后按名点名，
与 `harness-tree`/`target` 两条 `needsAssembly` 门禁同路）。

> 为什么**不**先写「静态语义断言」顶上：那只能证明「我们的意图还写在补丁里」，证明不了
> 「补丁落盘后行为还对」。把它命名为回归测试就是造假——本仓宁可留一条可数清的空缺。

### 5.3 三条判据各在哪跑

| # | 判据 | 产地 | 谁跑 | 可证伪（实测 2026-10-28） |
|---|---|---|---|---|
| V-1 | `retireWhen` 非空 | `patch-layers.mjs::auditPatchLayers` | `gate -- patches` / `patch-layers-selftest`（fast/ci/release） | 把 `@deepseek-ai/dsh` 的 `retireWhen` 置空 ⇒ `gate -- patches` 红 |
| V-2 | `regressionTest` 可解（路径存在 + 符号有声明） | 同上 + `checkRegressionTest` | 同上 | 指成 `scripts/verify-nope.mjs::…` ⇒ 红；整条删掉 ⇒ 红（`functional` 缺字段）；符号改名 ⇒ 红 |
| V-3 | 三面契约（补丁 ↔ patch.yml ↔ `vendor/`） | `verify-patch-layers.mjs::checkDesktopDependencyDeclaration` | `gate -- patches`（fast/ci/release） | 删补丁里一行依赖 ⇒ 红；`patch.yml` 多一行 insert ⇒ 红；整个补丁文件不在 ⇒ 红 |
| V-4 | 上游前进时打印退役复核清单 | `verify-upstream-drift.mjs::retireReviewCandidates` | `gate -- drift`（sentinel，`echoOutput: true`） | 上游确实前进过一次（2026-10-28 实测 `next=0.2.1-rc.4` / `alpha=0.2.2-alpha.2`）：打印 12 条、**exit 0**（只打印不判红）；离线时明写「未核对」 |

**为什么 V-4 不判红**：退役与否是人工裁决（§4 规则 4）。上游前进一格时绝大多数补丁的
`retireWhen` 并**未**满足，判红会让哨兵长期常驻红灯（ADR-030 明确要避免的形态）——
而人一旦习惯忽略红灯，真正的漂移也会被忽略。
