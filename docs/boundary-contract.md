# DSH Desktop 边界契约（H0-f）

> **状态**：✅ 已落地（2026-12-12）。本文是 [`docs/roadmap.md`](roadmap.md) §4「边界原则」
> 的第一个交付物：把「哪些问题归 DSH、哪些归 Desktop」逐条写死，作为后续所有裁剪与
> PR 准入的判据。
>
> **判据形式**：每一行都必须能回答 [INV-6](../AGENTS.md) 的问题——
> **它能不能在一台没有窗口系统的机器上被测试？** 能，就属于 L2 无头核心；不能，才属于 L1。
> 这个答案不是备注，是归属本身：它决定了代码该放在哪个 crate、由哪条门禁守着。
>
> **外部事实**：官方桌面版的现状取自 [`docs/roadmap.md`](roadmap.md) 附录 A
> （2026-12-07 核实，会过期）。官方一旦公开发行带资产的 Release，先复核附录 A，
> 再改本文的对照表。

---

## 0. 这份文档解决的两个真实失败模式

壳层项目只有两种死法，都与边界有关：

1. **壳慢慢长成第二套 DSH Runtime。** 为了「体验更好」，把会话、工具执行、插件注册
   搬进 Tauri 层。结果是每次上游升级都要重写一遍，且两套运行时对同一份 profile 各说各话。
2. **上游内部实现漏进壳层。** 为了修一个启动问题，让 `src-tauri` 直接读 Cordis registry，
   或把 Tauri 类型塞进 `dsh-host`。结果是「无头可测」这条唯一可靠的证据链断掉，
   而编译器不会报错。

本文的每一条归属，都是对这两种失败模式的提前裁决。**违反归属不是风格问题，是架构回归。**

---

## 1. 五层与所有权

沿用 [`dsh-desktop-redesign-architecture-and-plan.md`](dsh-desktop-redesign-architecture-and-plan.md) §3.1
的五层模型，**单向依赖**：

```text
L1  Desktop Shell   Tauri / 窗口 / 菜单 / 托盘 / 更新 / 原生对话框 / 通知 / 桌面设置
        ↓
L2  Supervisor      dsh-host：spawn / ready / health / restart / orphan / logs / diagnostics / safe mode
        ↓
L3  DSH Runtime     官方 Node + DSH：Agent / Session / Tool / MCP / Cordis / Web UI
        ↓
L4  Extension       插件策略：官方同进程 loader；本仓只有进程内归因与恢复入口
        ↓
L5  Compatibility   Provider / Tool-Calling 兼容层（仅在满足复活判据时存在，见 roadmap §8）
```

| 层 | **拥有** | **不拥有** | 代码落点 / 证据 |
|----|----------|------------|------------------|
| L1 Desktop Shell | 操作系统能力与用户可见的桌面交互 | 运行时生命周期、Agent 语义、插件注册 | `src-tauri/`；`docs/incidents/desktop-shell-and-tray.md` |
| L2 Supervisor | 一个 Harness 子进程的**完整生命周期**与可诊断性 | 窗口、托盘、更新 UI、Agent 行为 | `crates/dsh-host/`、`crates/dsh-host-cli/`；`verify-dsh-host-headless` |
| L3 DSH Runtime | Agent Loop / Session / Tool / MCP / Cordis / Web UI / 认证 | 窗口、托盘、更新客户端、进程监督 | 上游 `@deepseek-ai/dsh`；本仓只组装、不重写 |
| L4 Extension | 官方 loader 的插件挂载与策略 | 进程级隔离（已归档，ADR-040/051） | `build/plugin-safety-guard.mjs`（仅进程内归因） |
| L5 Compatibility | 仅在复活判据成立时存在的兼容层 | 进入窗口层或成为第二套 Provider 实现 | 当前**不存在**；`docs/archive/model_gateway_design.md` 记录恢复门槛 |

**依赖方向只有一个**：L1 → L2 → L3。反向依赖（L3 调 Tauri、插件调任意 IPC、L2 引窗口层）
一律视为架构回归。

---

## 2. 逐项归属（核心表）

> 读法：先看「归属」，再看「无窗口可测」——**不能无窗口测的项，就不许把判定逻辑放进 L2**；
> 能无窗口测的项，就不许把判定逻辑留在只有 GUI 才能跑的地方。

### 2.1 运行时生命周期（L2）

| 问题 | 归属 | 唯一产地 / 接口 | 无窗口可测？ | 违反形态 |
|------|------|------------------|--------------|----------|
| Harness 该怎么启动、用什么 argv / env / profile | **L2** | `crates/dsh-host/src/{launch,args,env}.rs` | ✅ `cargo test -p dsh-host` | 在 `src-tauri` 里另拼一份 argv |
| 什么时候算「就绪」、URL / token 从哪来 | **L2** | `readiness.rs`、`token.rs` | ✅ 纯函数 + mock 子进程 | 用固定 sleep / 端口猜测代替探测 |
| 崩溃后是否重启、退避多久、何时断路 | **L2** | `supervisor.rs`（`next_backoff` / `decide_restart`） | ✅ 单元 + 性质测试 + `recover` 黑盒 | 在 L1 里再写一套重启循环（第二生命周期权威） |
| 主程序死了子进程怎么办 | **L2** | `process.rs`（JobObject / PDEATHSIG / 进程组） | ✅ `fault-inject` 三平台 | 依赖 OS 默认行为、不接管进程组 |
| 日志怎么收、怎么截断、怎么脱敏 | **L2** | `logs.rs`、`diagnostics_export.rs` | ✅ 单测 + 端到端「产物内无原文」 | 页面自己读文件、自己拼诊断包 |
| 故障归因（启动失败 / 插件故障 / 退出检查） | **L2** | `diagnostics.rs`、`quit_probe.rs` | ✅ 单测 + 真 harness 黑盒 | 在页面里用英文错误文本做字符串匹配 |
| 安全模式选哪个 profile、加哪层 patch | **L2 / L1 seam** | `safe_mode.rs`、`args.rs::profile_patch` | profile 选择 ✅；横幅 UI ❌（需 GUI） | 在 L1 里另写 profile 规则 |
| 当前是安装版还是便携版 | **L2** | `install.rs::classify` | ✅ 单测 + `gate -- install-mode` | 用 `executable_dir` 路径猜测（已证伪） |

**硬规则**：L2 的任何模块**不得**依赖 Tauri / 窗口层。守卫：
`npm run gate -- dsh-host-headless`（传递闭包，已实证可证伪）。

### 2.2 桌面外壳（L1）

| 问题 | 归属 | 唯一产地 / 接口 | 无窗口可测？ | 违反形态 |
|------|------|------------------|--------------|----------|
| 窗口、托盘、菜单、快捷键 | **L1** | `window.rs`、`tray.rs`、`menu.rs` | ❌（除菜单 id ↔ 处理器静态比对） | 把菜单动作塞进 L2 |
| 原生对话框 / 通知 / 外部链接 | **L1** | `quit_guard.rs`、`notifications.rs`、`navigation.rs` | 部分（导航白名单可纯逻辑测） | 在 DSH 页面里直接调系统 API |
| 单实例、自启动、关窗驻留 | **L1** | `lib.rs`（single-instance）、`autostart.rs` | ❌ | 让第二个实例接管第一个的 Harness |
| 更新检查 / 下载 / 签名 / 安装交接 | **L1** | `update.rs` + `tauri-plugin-updater` | 分类逻辑 ✅（`update_failure.rs`）；E2E ❌ | 在 L2 里跑更新、或页面自己验签 |
| 更新失败怎么告诉用户 | **L1** | 稳定错误码 `E1005~E1008` + `updates.html` | ✅ 分类表；UI ❌ | 匹配英文 message、静默当成「无更新」 |
| 手机桥（配对 / 转发 / 鉴权） | **L1** | `mobile_bridge.rs` | ✅ 对抗性测试（V2） | 把桥做成公网隧道（ADR-044 不做） |
| 壳内本地页（错误 / 恢复 / 更新 / 日志 / 反馈） | **L1** | `src-tauri/frontend/` | ✅ `gate -- shell-pages`（DOM 桩） | 页面打包了却没有 `local_page` 可达路径 |
| 诊断包入口、日志查看器入口 | **L1**（能力在 L2） | `commands.rs`、`frontend/*.html` | 入口 ❌；页面脚本 ✅ | 页面自己实现脱敏 / 读文件 |
| 桌面设置（语言、主题、托盘行为） | **L1** | `i18n.rs`、`tray.rs` | ❌ | 把这些写进 DSH profile / Cordis |

### 2.3 DSH Runtime（L3）——**本仓不拥有**

| 问题 | 归属 | 证据 | 本仓的正确动作 |
|------|------|------|----------------|
| Agent Loop、会话状态、工具执行 | **DSH** | 上游 `@deepseek-ai/dsh` | 只负责把进程起来、把日志收好 |
| MCP / Cordis / 插件挂载 | **DSH** | 上游 loader，读 `profiles/.generations/desired.json` | **不得**读 Cordis registry、不得另立插件权威（ADR-007/040） |
| Web UI、账号登录、模型调用 | **DSH** | 上游 Web UI | 不重写聊天 UI（ADR-044） |
| Provider / Tool-Calling 语义 | **DSH**（L5 仅在复活判据成立时存在） | `docs/archive/model_gateway_design.md` | 不在壳层写第二套适配 |
| 用户设置、预设、会话数据 | **DSH** | 上游 profile | 不把桌面设置混进 profile；不读写 `desired.json` 做「禁用插件」 |

**判据**：如果一个问题在上游桌面版里由 `apps/desktop-host` 负责，本仓就必须在 L2 里
给出等价能力（或明确登记为缺口），**不能**把它塞进 L1 的窗口逻辑。

### 2.4 扩展与兼容（L4 / L5）

| 问题 | 归属 | 现状 | 边界 |
|------|------|------|------|
| 插件崩溃的归因（哪个插件、哪条错误） | L4（进程内 guard） | ✅ `formatFaultDetails` | 只能归因，**不能隔离**；同进程崩溃仍可带走 Harness |
| 插件进程级隔离（Tier 0/1/2） | 🗄️ 已归档 | 代码已删除 | 不得再自造脱离官方 loader 的「假隔离」（ADR-040） |
| 安全模式是否隔离插件 | 🗄️ 部分隔离（ADR-066 更正 ADR-051） | **web profile 的市场 generation 插件不加载**；**home 级 patch（`$DSH_HOME/cordis.patch.yml`）仍对每个 profile 生效** | 不得在 `projectGenerations()` 里加特例分支；不得另立插件策略权威 |
| Provider 兼容层 | 🕓 不存在 | 归档设计文档保留恢复判据 | 没有真实消费者就不复活（roadmap §8 决策点 2） |

### 2.5 构建与发布（跨层，但归属明确）

| 问题 | 归属 | 唯一产地 | 无窗口可测？ |
|------|------|----------|--------------|
| 上游版本锚点、双通道 | 构建层 | `scripts/dsh-targets.mjs` + 发布台账 | ✅ `gate -- plan-facts` / `version` |
| 补丁分级、适用性、退役条件 | 构建层 | `patches/LAYERS.md`、`patch-layers.mjs` | ✅ `gate -- patches` / `patch-applicability` |
| 资源组装与打包清单 | 构建层 | `prepare-harness.mjs` + `tauri.conf.json` | ✅ `gate -- harness-entry`（四份清单同源） |
| 安装包 / 便携版 / 更新清单 | 发布层 | `release.yml`、`updater-manifest.mjs` | 部分（资产清单静态可测） |

---

## 3. 与官方 Electron 桌面的状态归属对照

官方桌面版（上游 `apps/desktop`，Electron）已实现未公开发行；附录 A 是 2026-12-07 快照。
对照的目的不是「学它」，而是**避免两边对同一状态各说各话**：

| 状态 / 能力 | 官方 Electron 桌面 | 本仓（Tauri Shell） | 边界裁决 |
|-------------|--------------------|---------------------|----------|
| 内置运行时 | `ELECTRON_RUN_AS_NODE` + `app.asar` 全量依赖树 | 外部 Node 子进程 + 组装树；L2 监督 | 两边都**不把 Agent 逻辑放进壳**；本仓的差异在「进程可外部诊断」 |
| 账号认证 | 私有 Desktop Provider | DSH Web UI 自己的登录；壳只做 C5 握手探测 | 壳**永不实现登录**，也不保存凭据 |
| Profile | 独占 `$DSH_HOME/profiles/desktop`（含大小写变体） | 默认 DSH profile + `desktop-safe-mode` | 本仓**不得**使用保留名 `desktop`（`verify-profile-names`） |
| 单实例 | 进程级锁 | `tauri-plugin-single-instance` | 两边都只允许一个实例接管运行时 |
| 更新 | 隔离 shell-origin 对话框、三通道、排水安装 / 失败回退 | `updates.html` + tauri updater + 两运行时通道 | 更新属于 L1；**不得**让 DSH 页面直接操作安装器 |
| 更新签名 | Windows 硬件令牌 / macOS 公证 | 仅 minisign（OS 签名已裁定不做，ADR-046） | 完整性签名只有一条链；不得宣称 OS 级签名 |
| 插件策略 | 官方 loader | 官方 loader + 进程内归因 | **同一条挂载路径**；本仓不做第二套注册表 |
| 安全模式 | 官方实现 | profile + patch 层；**市场 generation 插件不加载、home 级 patch 仍生效**（ADR-066） | 部分隔离已登记（ADR-051/066），不得用特例补，也不得另立插件策略权威 |
| 日志 / 诊断 | 官方宿主内部 | L2 `LogRing` + 脱敏诊断包 | 归因结论必须能在无 GUI 下复现（`doctor` / `recover-demo`） |
| Linux | **不支持** | deb / AppImage 在役 | 这是发行战术差异，不是架构差异（roadmap P1） |
| 移动端 | 无 | LAN 手机桥（显式配对） | 桥属于 L1；不做公网隧道 |

**对照结论**：本仓与官方桌面共享 L3（DSH Runtime）与官方 loader；差异集中在
**L1 的实现形态**与**L2 的独立可验证性**。任何把差异扩大到 L3 的改动（自研 Agent、
自研插件注册、第二套 Provider）都越过了这条契约。

---

## 4. 接口与失败归属

| 接口 | 位置 | 谁能调用 | 失败时谁负责 |
|------|------|----------|--------------|
| Tauri IPC 封套 `IpcEnvelope<T>` | `crates/dsh-contracts/src/ipc.rs` | 壳内本地页 → L1 命令 | L1 返回稳定 `error.code`；**外层 `Result` 恒为 `Ok`** |
| C5 HTTP/RPC 握手 | `crates/dsh-host/src/quit_probe.rs`、`mobile_bridge.rs` | L1 / L2 → DSH | 问不出来按「有活」处理（退出检查）；桥鉴权失败返回 401 |
| Harness argv / env / profile | `crates/dsh-host/src/{args,env}.rs` | L1 → L2 → L3 | L2 解析；L1 不拼第二份 |
| 进程退出码 / 日志标记 | `launch.rs`、`logs.rs` | L2 → L1 错误页 | L2 归因；L1 只展示稳定码 |
| 诊断包 | `diagnostics_export.rs` | L1 入口 → L2 生成 | L2 负责脱敏与命中计数 |
| 更新 journal | `update_journal.rs` | L1 更新链路 | L1 只写事实；写盘失败降级为日志 |

**失败归属的三条判据**：

1. **能在无窗口环境复现的失败，归 L2。** 例：启动超时、孤儿残留、退避错乱、profile 选择。
2. **只能由用户看见的失败，归 L1。** 例：托盘不可用、通知失败、更新对话框、页面脚本崩溃。
3. **上游语义失败，归 L3，本仓只归因。** 例：工具调用失败、MCP 服务器拒绝、插件加载失败。
   壳层不得把「上游语义失败」改写成「桌面失败」，也不得伪造成功（AGENTS §7.1 规则 2）。

---

## 5. 变更准入清单（PR 前逐条回答）

1. 这段逻辑**能不能在没有窗口系统的机器上测试**？能 → 放 `dsh-host`；不能 → 才放 `src-tauri`。
2. 它是否创建了**第二个生命周期权威**（另一套 spawn / restart / ready 判定）？是 → 拒绝。
3. 它是否让 `dsh-host` 直接或间接依赖 Tauri / 窗口层？是 → 拒绝（`dsh-host-headless` 会红）。
4. 它是否读写 Cordis 内部 registry 或 `desired.json` 来「管理插件」？是 → 拒绝（ADR-007/040）。
5. 它是否在壳层新写 Provider / Tool-Calling 适配？是 → 先过 roadmap §8 决策点 2。
6. 它是否新增了一个「打包了但无运行时加载路径」的页面 / 资产？是 → 拒绝（E9 / ADR-049）。
7. 它是否把桌面设置写进 DSH profile，或把 DSH 设置写进桌面配置？是 → 拒绝。
8. 它是否把失败伪装成成功（`Ok` / `success: true` / 空数组 / 「无更新」）？是 → 拒绝（§7.1 规则 2）。
9. 它是否新增了未登记的死代码 / 未接线模块？是 → 先接线或删除，再登记（§7.3）。
10. 它是否越过了 [ADR-044](adr/044-explicitly-out-of-scope.md) 的「明确不做」清单？是 → 先改 ADR。

---

## 6. 守卫与证据

| 守卫 | 守的边界 |
|------|----------|
| `npm run gate -- dsh-host-headless` | L2 传递闭包不得含窗口层 crate（INV-6） |
| `npm run gate -- ipc-surface` | 命令 / 事件 / 页面三向一致；E9 守「打包页面必须可达」 |
| `npm run gate -- shell-pages` | 壳内页面的 DOM 桩冒烟（脚本加载后监听是否挂上） |
| `npm run gate -- harness-entry` | 入口与打包四清单同源；Rust 读取的资源路径必须在 `bundle.resources` |
| `npm run gate -- profile-names` | 不得使用官方保留 profile 名 `desktop` |
| `npm run gate -- unwrap-hygiene` | 生产路径不得用 `unwrap` 把可归因失败变成 panic |
| `npm run gate -- claims` | 对外宣称 ↔ 代码状态一致（§7.2） |
| `npm run gate -- plan-facts` | 计划文档的事实与台账一致 |

**本文自身不新增代码门禁**：它的判据已经由上述守卫覆盖；新增一条「只能靠人读文档」的
检查只会变成装饰。若将来出现新的边界违规形态，**先补守卫，再补本文**。

---

## 7. 维护

- 官方桌面版出现新的公开行为（尤其登录、更新通道、插件策略）→ 先复核 roadmap 附录 A，
  再更新 §3 对照表。
- 本仓新增一层能力（例如恢复 L5）→ 先过 roadmap §8 的复活判据，再改 §1 / §2。
- 每次 H0/H1/H2 阶段收尾时，检查本文是否有条目已过期；过期条目必须改，不得保留
  「当时如此」的现状声明而不加守卫（本仓反复出现的缺陷形态）。