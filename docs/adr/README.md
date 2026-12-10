# ADR 索引 — dsh-desktop 架构决策记录

> 本目录把散落在 `AGENTS.md`「已修复，勿回归」小节、`docs/dev-plan-*.md` 决策点、
> 批次执行记录里的**已做决策**汇总为可检索的 ADR（Architecture Decision Record）。
> 一句话定位：**代码说明「现在是什么样」，ADR 说明「为什么不是别的样」。**

## 读法与格式

每份 ADR 一节不落地包含五段：**背景**（什么事件迫使做决定）、**决策**（含唯一产地/文件）、
**备选方案与取舍**（认真考虑过并被否决的选项——没有这一段的记录只是日志，不是决策）、
**后果**（好的一面与代价）、**守卫与证据**（哪条门禁钉住它，或为什么没有门禁）。

状态词（本库只用一个小子集，勿与 `AGENTS.md` §7.3 的能力状态词混用）：

| 状态 | 含义 |
|------|------|
| 已接受 | 决定已做出并在执行（含执行收尾中的） |
| 已被 ADR-NNN 取代 | 原决定被后续决定推翻，保留原文供追溯 |
| 已归档 | 连同它裁决的代码一起删除，见对应归档文档 |

## ADR 清单

### A — 架构与契约（001–007、064）

| # | 决策 | 状态 |
|---|------|------|
| [001](001-headless-core-invariant.md) | 核心库保持无头，判定标准是「能否在没有窗口系统的机器上测试」（INV-6） | 已接受 |
| [002](002-contracts-and-constants.md) | 契约与常量集中于 `dsh-contracts`：`CX-` 编号、错误码族号↔类别、RPC 类型唯一源 | 已接受 |
| [003](003-ipc-envelope-always-ok.md) | 统一 IPC 封套 `IpcEnvelope<T>`，命令外层 `Result` 恒为 `Ok`，大 `Err` 用 `Box` | 已接受 |
| [004](004-snapshot-phase-flatten.md) | `HarnessSnapshot.phase` 必须 `#[serde(flatten)]` 平铺 | 已接受 |
| [005](005-ipc-command-surface-admission.md) | IPC 命令面准入纪律：只保留有真实调用方的命令 | 已接受 |
| [006](006-shell-upstream-boundary.md) | 壳与上游边界：UI 归上游，注入只做壳→页单向（INV-2） | 已接受 |
| [007](007-claim-discipline.md) | 宣称纪律：状态词表、禁止伪造成功、禁止无声降级 | 已接受 |
| [064](064-shell-adopts-l2-supervisor.md) | 桌面壳（L1）正式采用 `dsh_host::Supervisor`（L2）：**适配器而非替换**，`max_restarts=3`（最坏 3.5s 见错误页） | 已接受 |

### B — 进程与运行时（010–014）

| # | 决策 | 状态 |
|---|------|------|
| [010](010-orphan-process-protection.md) | 孤儿进程防护三平台策略（INV-3：JobObject / PDEATHSIG / 看门狗） | 已接受 |
| [011](011-parent-death-watchdog.md) | macOS 父死看门狗装在被替换后的入口上，定时器不许 `unref` | 已接受 |
| [012](012-entry-explicit-runcli.md) | 壳入口接住 import 返回值，显式调用 `runCli` | 已接受 |
| [013](013-directory-picker-host-seam.md) | 目录选择器走 Host seam，禁止为 remote origin 引入 renderer 全局桥 | 已接受 |
| [014](014-tray-close-to-hide.md) | 托盘关窗=隐藏到托盘，失败回退；`app.exit()` 不经 `CloseRequested` 故 `shutdown` 是必经点 | 已接受 |

### C — 构建与打包（020–028）

| # | 决策 | 状态 |
|---|------|------|
| [020](020-patch-package-apply-mode.md) | `patch-package` 必须「应用模式 + 相对 `--patch-dir`」+ 显式 `--error-on-fail` | 已接受 |
| [021](021-patch-recount-line-numbers.md) | 补丁移植后必须重算行号（±20 窗口判据） | 已接受 |
| [022](022-dual-upstream-channels.md) | 双上游通道 `next`/`alpha`，`dsh-targets.mjs` 唯一事实源 | 已被 ADR-048 取代；**后由 [ADR-052](052-dual-upstream-channels-restored.md) 恢复在役**（2026-09-30） |
| [023](023-tauri-hooks-check-only.md) | `beforeBuildCommand` / `beforeDevCommand` 只校验（`--check`）不组装 | 已接受 |
| [024](024-prune-by-content-not-name.md) | 依赖树瘦身判据是「内容」（含运行时模块）不是目录名 | 已接受 |
| [025](025-prune-platform-variants.md) | 剪枝外来平台原生变体，判据有界（linuxdeploy 杀手） | 已接受 |
| [026](026-accept-libreoffice-size.md) | 接受上游 `optionalDependencies` 带入的 LibreOffice 体积 | 已接受 |
| [027](027-workflow-vars-via-env.md) | 工作流变量走 `env:`，不插进 `run:` 字符串 | 已接受 |
| [028](028-version-and-changelog-discipline.md) | 版本号唯一真源 `package.json`；CHANGELOG 与 Release 正文同源 | 已接受 |

### D — 门禁与 CI（030–033）

| # | 决策 | 状态 |
|---|------|------|
| [030](030-zero-daily-automation.md) | 日常提交零自动化；每日定时 + drift 补偿；发布前手动 dispatch | 已接受 |
| [031](031-falsifiable-and-eol-agnostic-guards.md) | 门禁必须可证伪，且不得依赖检出配置（CRLF 无关） | 已接受 |
| [032](032-shell-pages-runtime-smoke.md) | 壳内页面运行时冒烟（DOM 桩真跑真点，含封套解包检查） | 已接受 |
| [033](033-workflow-separation.md) | CI / Smoke / Release 三工作流分工，互不重复 | 已接受 |

### E — 产品与战略（040–048）

| # | 决策 | 状态 |
|---|------|------|
| [040](040-archive-plugin-isolation.md) | 插件分级隔离「冻结并归档」（批次 F） | 已归档 |
| [041](041-archive-model-gateway.md) | 多模型工具网关「冻结并归档」（批次 F） | 已归档 |
| [042](042-recovery-non-destructive-actions.md) | 恢复页只接非破坏性动作；插件卸载/禁用记为计划中 | 已接受 |
| [043](043-delete-safe-mode-page.md) | 删除 `safe-mode.html`（接上只会交出读空气的页面） | 已归档 |
| [044](044-explicitly-out-of-scope.md) | 明确不做清单：遥测、公网隧道、oRPC/tRPC、重写 UI…… | 已接受 |
| [045](045-cli-distributable-artifact.md) | CLI 可引用产物 Phase 1；产物不含 runtime，Phase 2 计划中 | 已接受（**2026-09-24 部分取代**：发布通道退役，打包能力保留） |
| [046](046-no-code-signing.md) | 不买 OS 层代码签名证书；保留免费的 minisign 更新链校验 | 已接受 |
| [047](047-zero-budget-roadmap-recast.md) | 零预算路线图重裁：从「发布产品」到「能力证明资产」 | 已接受（删除清单第 2 项由 ADR-055 修订；双通道收敂由 ADR-052 推翻） |
| [048](048-single-upstream-channel.md) | 收敂为单一上游通道 | **已被 ADR-052 取代**（2026-09-30） |

### F — 打包资源一致性（049–）

| # | 决策 | 状态 |
|---|------|------|
| [049](049-bundle-resources-derived-guard.md) | 打包资源清单由推导校验（E5/E5d），不靠四处手抄保持一致 | 已接受 |
| [050](050-guard-windows-vs-cleanup-budget.md) | 门禁的等待窗口必须与异步清理的预算对账（E6）；断言「预算内干净」而非单次采样 | 已接受 |
| [051](051-archived-capability-known-gap.md) | 已归档能力的已知缺口登记口径：写进 §7.2 归档行，四字段齐全，不得用特例分支绕开 | 已接受 |

### G — 通道、更新链与工具准入（052–）

| # | 决策 | 状态 |
|---|------|------|
| [052](052-dual-upstream-channels-restored.md) | 双上游通道恢复在役（取代 ADR-048），按 0.8 计划 v1.1 修订 #1 | 已接受 |
| [053](053-channelized-updater-manifest.md) | 更新链通道化：每通道一个滚动 Release manifest + 构建期注入端点 | 已接受，执行中 |
| [054](054-ai-review-workflows-admission.md) | AI 评审工作流准入：接上而非删除，SHA 钉死 + 触发面收紧 | 已接受（决策 2 由 [ADR-058](058-retire-pullfrog-agent.md) 修订：pullfrog.yml 停用；**决策 1/4/5 由 [ADR-065](065-retire-pr-agent-local-cli-review.md) 修订：pr-agent.yml 退役，AI 评审改走本地 CLI（决策 3/6 的规则仍在役，只随标的退役）**） |
| [055](055-keep-daily-ci-and-drift.md) | 保留每日 CI 与 drift 哨兵（修订 ADR-047 的删除清单第 2 项） | 已接受 |
| [056](056-alpha-channel-dormant.md) | alpha 线休眠：不发布、不追漂移，补丁冻结保留（部分修订 ADR-052；**同日内被 ADR-057 修订**） | 已接受 |
| [057](057-alpha-channel-restored-and-dual-promotion.md) | alpha 复役 + 双通道同步推进至 0.2.0-rc.2 / 0.1.7-alpha.2（修订 ADR-056 决策 1） | 已接受 |
| [058](058-retire-pullfrog-agent.md) | 停用 Pullfrog：删除工作流文件，AI 评审收敛到 PR Agent（修订 ADR-054 决策 2） | 已接受（决策 1 的恢复路径由 [ADR-062](062-pullfrog-removal-irreversible.md) 关闭） |
| [059](059-pr-agent-image-floating-and-command-gate.md) | action SHA 钉不死 Docker 镜像：触发面增补「评论以命令开头」（ADR-054 决策 3 的边界） | 已接受（**全部决策由 [ADR-065](065-retire-pr-agent-local-cli-review.md) 修订**：pr-agent.yml 退役；技术判断仍成立） |
| [060](060-alpha-cross-minor-upgrade-and-shared-payload.md) | alpha 跨 minor 推进至 DSH `0.2.1-alpha.1`：退役判据、注入点迁移、共享载荷对齐 | 已接受 |
| [061](061-synthetic-version-model.md) | **合成版本号**：上游 `x.y.z-<预发布>` 原样保留 + 本仓 `.<n>` 追加（排序键在**预发布段**，不落 build）；声明 ADR-057 守卫继续有效、接管 ADR-028 决策 4 | 已接受 |
| [062](062-pullfrog-removal-irreversible.md) | Pullfrog **永久移除**：禁令写死为机器判据（`RETIRED_WORKFLOWS` + 规则 E），关闭 ADR-058 决策 1 的恢复路径 | 已接受 |
| [063](063-bridge-release-for-version-model-cutover.md) | **换代桥接版**：合成号排序低于旧模型号时，用一次性放宽（`plugins.updater.allowDowngrades`）把已装用户带过版本号换代处；豁免凭据写进台账 `bridges[]` | 已接受 |
| [065](065-retire-pr-agent-local-cli-review.md) | 退役 PR-Agent（自动评审 8 次运行 **0 成功**），AI 评审改走**本地 CLI**（Gito，不进 CI）；禁令写死为 `RETIRED_WORKFLOWS` + 规则 E；顺带修掉守卫里硬编码的条目专属暴露面文本 | 已接受 |
| [066](066-safe-mode-plugin-isolation-correction.md) | ADR-051 后果句实测更正：**市场插件在安全模式下确实不挂载**（对照实验）；残余缺口收窄为 home 级 patch 穿透（上游设计）；登记口径不变 | 已接受 |

## 新增一条 ADR 的规则

1. 编号顺序递增，不回收、不复用（删错的 ADR 改状态为「已归档」而不是删文件）。
2. 文件名用 ASCII kebab-case（与本目录既有文件一致）；标题写在文件内，可中文。
3. **先有决策，再写 ADR**——顺序与 `AGENTS.md` §7.3「先代码，后登记」同构：
   为还没做的决定写 ADR 是预设立场，不是记录。
4. 每条 ADR 至少点名一个「唯一产地」文件或一条守卫；两者都没有的决策不该出现。
5. 与 `AGENTS.md` §7.2 对照表的分工：**§7.2 管能力状态**（已接线/未接线/……），
   **本目录管决策理由**。能力状态变化时记得回看对应 ADR 的「后果」段是否仍然成立。

## 相关文档

- `AGENTS.md` §4「已修复，勿回归」——多数 ADR 的长版本出处（事故经过写在那里）。
- `docs/dev-plan-disconnected-points.md` §4、`docs/dev-plan-0.2-hardening.md` §决策点——
  战略类 ADR 的裁决原文。
- `docs/archive/`——ADR-040/041/043 归档代码对应的设计文档。
- 完成线（ADR-047）：「每个重大决策都有 ADR、每层都有陌生人可跑的验证、复盘存在」——
  本目录的完备度按这条线自查。
