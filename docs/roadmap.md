# dsh-desktop 长期发展规划（Roadmap）

> **本文件是项目的顶层路线图**，负责**定位、边界与阶段序列**。它不重复设计内容——那是既有文档的职责；
> 它只回答三个问题：**这个项目是什么、长期往哪走、各阶段做什么与何时做。**
>
> **v2（2026-12-07 就地改写）**：按 [`AGENTS.md` §7.3](../AGENTS.md) 计划文档预算纪律，本次长期规划
> **不新增文档**，改写本文件。v1（2026-09-16）的战略骨架保留——§3 定位、§4 五层、§5 兼容治理、
> §6 阶段名（H0~H3 / P 轨）、§8 决策点编号、§10 不做清单的锚位不变（外部文档与脚本按这些锚位引用本文件）；
> **全部外部事实与批次状态按 2026-12-07 实测刷新**。
>
> 状态词表沿用 `AGENTS.md` §7.3：✅ 已接线 / ⚠️ 未接线 / ❌ 未实现 / 🕓 计划中 / 🗄️ 已归档。
> **版本号纪律**：本文不写任何具体 DSH 版本号——组装锚点唯一产地是 `scripts/dsh-targets.mjs`，
> 上游精确版本唯一产地是 `harness-locks/dsh-releases.json` 台账（`docs/version-policy.md` §4），
> 实测以 `npm run gate -- drift` 为准。
>
> ⚠️ 含**外部事实**（上游 / 官方桌面），已标注核实日期；这类事实会过期，执行前必须复核（见 §11）。

---

## 1. 文档定位与关系（先读这一节）

仓库的计划类文档已远多于 v1 立项时的四份。本文件**不新增一套并行计划**，而是给它们排序、划界并补上战略层。

| 文档 | 层级 | 覆盖范围 | 与本文件的关系 |
|------|------|----------|----------------|
| **本文件 `docs/roadmap.md`** | **顶层：定位 / 边界 / 阶段** | 长期 | **权威序列**：规定各阶段的先后与验收 |
| [`dsh-desktop-redesign-architecture-and-plan.md`](dsh-desktop-redesign-architecture-and-plan.md) | 目标架构 + 设计 | 五层模型、错误模型 | **设计权威**：本文件引用它，不重写；与归档决定的冲突已在 §8 裁决 |
| [`dev-plan-hardening-and-differentiation.md`](dev-plan-hardening-and-differentiation.md) | 近端施工 | 批次 H~N | H0 阶段主体；H/J/K/I/L/M ✅（L/M 2026-12-12），N 🕓 |
| [`dev-plan-defect-remediation.md`](dev-plan-defect-remediation.md) | 缺陷治理 | D1~D13、S0~S7、决策 C1~C8 | H1/H2 的施工账本（S6 大部 ✅；S4-3/S5/S6-4 余项 🕓）；**批次状态的单一账本主体**（`verify-plan-facts` C3 被测方） |
| [`dev-plan-claim-discipline-defects.md`](dev-plan-claim-discipline-defects.md) | 宣称纪律 + 工程治理 | CD01~CD23、阶段 0~6 | 阶段 0~2 ✅（PR #19）；阶段 3~6 🕓 |
| [`dev-plan-external-assessment-response.md`](dev-plan-external-assessment-response.md) | 可靠性验证 | V0~V6 | V0/V2/V3/V6 已落地、V1 部分落地（按 CD 计划 §1.4/CD13 口径，见下方对账注记）；V4 条件触发、V5 并入 CD §7.3 |
| [`dev-plan-0.2-hardening.md`](dev-plan-0.2-hardening.md) | 0.2 周期加固 | 0.2-A~D | A4/B1~B3/D1~D2 ✅；B4 核验完成、开发待裁决；A3/C1~C3/D3 ❌（逐项状态以该文件「进度快照」表为准） |
| [`dev-plan-0.8-convergence.md`](dev-plan-0.8-convergence.md) | 0.8 周期收敛 | Runtime 对齐 / 发布可靠性 | 与 S 批次重叠处**以 S 计划的可证伪判据为准**；DoD 收缩待裁决（§8 决策点 8） |
| [`dev-plan-upstream-alignment.md`](dev-plan-upstream-alignment.md) | 上游行为对齐提案 | 缺口 G1~G12、批次 A/B/C | H2 的子方案，🕓 未实施 |
| [`dev-plan-supervisor-shell-wiring.md`](dev-plan-supervisor-shell-wiring.md) | L1→L2 接线 | ADR-064 落地 | ✅ 已落地；残余风险 P1~P5 见该文件 §8 |
| [`dev-plan-cli-distribution.md`](dev-plan-cli-distribution.md) | CLI / 运行时载荷 | 发布通道 | CLI 发布线 🗄️ 已退役（2026-09-24）；Phase 2 独立载荷包条件触发 |
| [`harness-packaging-and-compatibility.md`](harness-packaging-and-compatibility.md) | 专项长期 | 产物瘦身与补丁脆弱性 A/B/C | H2/H3 的**打包侧子方案** |

> ✅ **台账对账注记（2026-12-07 核实，2026-12-12 已对账，H0-g4）**：原 V 批次状态在两份文档里
> 互相矛盾（`dev-plan-external-assessment-response.md` 头部曾写「V1~V6 待开工」，而上游台账已记
> V1/V2/V6 落地、V3 随 PR #19 落地）。现已统一：该档头部按 CD13「唯一账本」原则改为如实陈述
> （V1/V2/V6 已落地、V3 随 PR #19、V4 条件触发、V5 并入 CD §7.3）。另一处 CD 计划 §8.1 的
> 「官方已有 **Tauri 2** 桌面端」事实错误也已改正——官方桌面是 **Electron `^44`**（附录 A）。
> 唯一账本仍是本文件 §1 的计划文档表。

**阅读顺序**：本文件 §2~§4（战略）→ §6（阶段）→ §8（待裁决）→ 再进具体施工文档。

---

## 2. 战略判断：两条外部曲线（2026-12-30 刷新）

项目的一切长期决策都由两条曲线决定。它们相互独立，但指向同一个结论。

**曲线 A — 上游仍是快速迭代的预发布版。** 官方 DSH 仍标注 developer preview；上游仓库推进活跃
（最近一次 push 距核实日 1 天），rc / alpha 两线并行发版。本仓双通道锚点截至 2026-12-30
**仍处同一预发布阶段，但分别落后一个阶段内序号 / patch 位**（`gate -- drift` 仅提示；具体版本见唯一产地）。
**只要项目还靠 `patch-package` 改上游文件，
这条曲线就会持续收税**：`上游变更数 × 补丁数 × 运行时变体数`。2026-12-06 的双线推进再次实证了
税率形态：alpha 上游把浏览器产物改为 minified，5 个宿主文件补丁被迫逐锚点重建。

**曲线 B — 官方桌面版已高度成熟，但仍未真正公开发行。** 与 v1 快照（「完整实现但未发布」）相比，
2026-12-30 核实的上游 `apps/desktop` 已远不止「完整实现」：Electron ^44.11.5、私有 Desktop Provider、
签名 / 公证 / Windows 硬件令牌签名工具链、desktop-publisher 发布流水线、强制更新策略、
随包 primary runtime（Python/Node/pnpm + office 库）、成熟的更新 UX（隔离对话框、排水后安装、
失败回退）。**但它自己的 Known limitations 仍写明**：生产签名、公证、更新托管与安装产物资质
「需要生产发布环境」；上游最近三个 GitHub Release **全部零资产**；账号登录未接线。
**2026-12-30 复核更正：官方已有 `linux-x64` 打包目标与自托管 `linux-package.yml`（AppImage），
但尚无公开 Linux Release 资产**——「无公开 Linux 分发」仍成立，「官方不做 Linux」已不成立。

> **两条曲线的交点结论（v2 加强而非改变）**：**「再做一个更漂亮的 DSH Desktop」这条路已经
> 贬值到接近归零**——官方桌面在桌面产品维度全面领先。剩余可辩护空间收敛为三块：
> ① **Linux 的公开分发空档**（官方已有打包链路，窗口正在收窄）；② **可靠性的可验证证据**（无头 Supervisor、可证伪测试、诊断归因——
> 官方有实现但无第三方的可复用形态）；③ **兼容性工程**（双通道、补丁治理、升级税的度量与退役机制）。

**这与仓库自己的判断一致**：redesign 文档 §1.1 的「重新划定职责边界」、ADR-047 的「能力证明资产」
重裁、ADR-064 把 L2 接进壳层，都是同一方向。本路线图不引入新方向，只把这条已走的路排完剩余序列。

---

## 3. 定位声明

**从「另一个 DSH 桌面客户端」收敛为「DSH 的可靠运行时、兼容性与发行增强层」。**

一句话产品价值，五个词：**可靠、可诊断、可恢复、可兼容、可发行。**

> **与 ADR-047 的对账（v2 新增，必读）**：[ADR-047](adr/047-zero-budget-roadmap-recast.md) 已裁定
> 本项目是**单人、零分发预算**的「能力证明资产」，不是要运营的发行版；它并明确说定位三选一
> 「只对争用户成立」而自动溶解。因此上述五个词在 v2 里的含义是**工程能力目标与证据口径**，
> 不是获客口号：「可发行」指发布链路可靠且可复现（ADR-055/053/061/063 在役链路的维护），
> **不指**分发运营、装机量增长或渠道推广。完成线仍是 ADR-047 的三条：每个重大决策有 ADR、
> 每层有陌生人可跑的验证、诚实复盘存在（现状：前两条基本达成，**复盘尚不存在**，见 §6 H3）。

### 是 / 不是

| 是 | 不是 |
|----|------|
| 面向复杂 DSH 环境的**运行时治理层** | 与官方桌面 UI 正面竞争的**聊天客户端** |
| 无 GUI、可复用的 **Runtime Supervisor**（`dsh-host`） | 第二套 **Agent Runtime / Agent Loop** |
| 兼容性、诊断、恢复、打包的**工程能力提供方** | 皮肤 / 桌面宠物 / 重做官方 Web UI |
| 官方 DSH 之上的一层**增益** | 官方 DSH 的**替代品** |

---

## 4. 边界原则（把"谁负责什么"写死）

采用既有五层模型（redesign 文档 §3.1），**单向依赖**：

```
L1  Desktop Shell   —  Tauri / 窗口 / 菜单 / 托盘 / 更新 / 原生对话框 / 通知 / 桌面设置
        ↓
L2  Supervisor      —  dsh-host：spawn / ready / health / restart / orphan / logs / diagnostics / safe mode
        ↓
L3  DSH Runtime     —  官方 Node + DSH：Agent / Session / Tool / MCP / Cordis / Web UI
        ↓
L4  Extension       —  插件策略：官方同进程；社区插件可诊断可恢复；高风险按官方 loader 边界隔离
        ↓
L5  Compatibility   —  Provider / Tool-Calling 兼容层（**仅在满足复活判据时存在**，见 §8）
```

**禁止（违反即视为架构回归）**：
- DSH Runtime → Tauri UI 实现
- Plugin → 任意 Tauri IPC（本仓已是单向注入，见 INV-2）
- Provider 兼容逻辑 → 进 Tauri 窗口层
- Tauri Shell → Cordis 内部 registry

L1→L2 的接线已按 [ADR-064](adr/064-shell-adopts-l2-supervisor.md) 落地；L2 的零窗口层依赖已有
传递闭包守卫（`verify-dsh-host-headless`，S6-1）。**H0-f 边界契约文档已落地（2026-12-12）**：
[`docs/boundary-contract.md`](boundary-contract.md) 把「哪些问题归 DSH、哪些归 Desktop」逐条写死，
每条都回答「它能不能在没有窗口系统的机器上被测试」（INV-6），并对照官方 Electron 桌面的
状态归属声明（附录 A）列出差异，避免两边各说各话。

---

## 5. 兼容性治理：把"兼容"变成产品能力

### 5.1 兼容矩阵（Compatibility Matrix）

每个 release 记录并验证一组已证组合，而不是"能起来就算"。**落点已裁决**（CD 计划 §7.1）：
不新建文档，纳入在役的 [`docs/release-runbook.md`](release-runbook.md)；维度含 DSH 精确版本
（台账）、Node 支持范围（`engines.node`）、runtime target（`runtime-locks/primary-runtime.json`）、
补丁适用性（±20 窗口）、三平台启动/退出/更新/恢复、**rc / alpha 两通道各自独立验证**。
现状：✅ 矩阵节已写入 runbook（§8.0，2026-12-10）——维度表 + 发布人逐格核对纪律；
运行时行为的自动化采集仍属 H2-a 的施工项（矩阵行本身不新增门禁）。

### 5.2 运行时回归语料（Runtime Regression Corpus）

每个候选 release 自动跑同一条端到端脚本，作为"兼容性"的证据而非承诺：

```
clean startup → workspace open → session create → tool call → tool failure
→ plugin crash → recovery → update → restart → 三平台 smoke
```

现状：🟡 部分建成——三平台 Smoke（手动档）、POSIX fault-inject、supervisor 性质测试与
`recover` 黑盒测试已在役；缺的是把它们串成**单条可调度语料**并逐 release 留档。

> ⚠️ **诚实约束**：语料验证**运行时行为**（能否起、能否恢复），不承诺**模型语义正确**。
> 不要把"跑通了语料"表述为"模型调用正确"。

### 5.3 patch 退役机制（把 `retireWhen` 变成常规工序）

`patches/LAYERS.md` 为每个补丁登记了 `retireWhen`，且已部分执行（2026-09-30 净退役 6 个、
preset-transfer 整链退役；2026-10-07 再退役 1 个）。但 2026-10-29 与 2026-12-06 两次推进均
**0 退役**。本路线图把退役复核固定为每个上游升级周期的**强制一步**：

1. 升级前逐个补丁对照 `retireWhen`，能退役的**先退役再加新补丁**；
2. 补丁数现状：两线各 12（权威口径 `node scripts/patch-layers.mjs --list --dsh-target=<t>`），
   对 S 计划 D9 基线 27 降幅 −11.1%，**远未达 S5-1 的 ≥30% 判据**；
3. `report-patches.mjs` 已进 release/smoke 的 job summary，但只有**当次单点计数**，
   无跨发布历史——「连续两次发布不增」当前**无法判定**（S5-4 余项，H2-c 施工）。

---

## 6. 阶段路线图（v2 按实际进度重排）

时间以"投入"而非日历计，**每阶段独立可交付、可回滚**。v1 的月份估算作废——单人零预算下
唯一诚实的排序是依赖与风险，不是日历。

### H0 — 加固与边界固化 · 🟡 进行中（H/J/K/I ✅；L/M/H0-f ✅ 2026-12-12；**仅剩 H0-g**）

| 项 | 内容 | 状态 |
|----|------|------|
| H0-a~c | 风险哨兵 / 宣称纪律 / 门禁可信度（批次 H/K/J） | ✅（2026-09-13 随 v0.3.0 发布；该 tag 已随旧模型于 2026-11-15 清退，证据以提交 `f9a4ea2` / `6b16ac4` 与 release-runbook 清退记录为准） |
| **H0-g** | **运维急修与台账对账（v2 新增，最高优先）**，明细见下表 | 🕓（g2/g3/g4/g5 已闭环；仅 g1 待账号侧换发 PAT，2026-12-12） |
| H0-d | 构建卫生（批次 L）：区域镜像去隐式、Node 口径统一、一行 bootstrap、重复资产 | ✅ 2026-12-12（L2 此前已完成；L1/L3/L4 本次落地，见 `dev-plan-hardening-and-differentiation.md` 批次 L） |
| H0-e | 运维韧性（批次 M）：签名密钥 runbook（M1，与 0.2-A4 合并）、更新源故障演练（M2）、bus-factor runbook（M3） | ✅ 2026-12-12（`docs/runbook/` 三篇 + `gate -- signing-key-backup` + 更新失败分类测试） |
| H0-f | 边界契约文档（§4），对照官方桌面的状态归属声明写 | ✅ 2026-12-12（[`docs/boundary-contract.md`](boundary-contract.md)） |

**H0-g 明细（2026-12-07 调查结论，逐项有现场证据）**：

| 项 | 现场 | 处置 |
|----|------|------|
| g1 Drift 每日红 | 仅 `dependabot security updates switch` job 失败：`DSH_REPO_ADMIN_TOKEN` PAT 失效（HTTP 401），门禁按设计 fail-closed；其余三个 job 全绿。2026-12-07 复核运行记录：自 2026-11-08 起 **28 次定时运行全红**（最后一次绿 2026-11-07；12-02 无运行记录） | ✅ 已裁决（2026-12-12，决策点 7 选 A）：换发 fine-grained PAT（`Administration: Read`）并更新 secret `DSH_REPO_ADMIN_TOKEN`。**这是账号侧操作，只能维护者执行**；续期步骤见 `docs/commands.md` §20j，日历提醒已写入 `docs/runbook/README.md`。secret 更新后等下一次定时档验证转绿 |
| g2 定时 CI 连红 | 2026-12-07 复核：自 2026-11-21 起 **15 次定时运行全红**（最后一次绿 2026-11-20；12-02 无运行记录）。最近一次定时（2026-12-06，main@d49a639）三平台红：Linux cargo-deny 三条告警、Windows 打包自测归档读回失败、macOS 两个 mobile_bridge 网络测试偶发 | **两类确定性根因已实证修复**（2026-12-07 手动 dispatch run 47782184742，main@7fc00e7）：**Linux 腿全绿**（cargo-deny 过——url/cookie 已升到 Solution 要求线、pin-project-lite 脱离 yanked 版，随 PR #34 进 Cargo.lock）；**Windows 腿全绿**（两个打包自测过——根因是 runner 镜像上 `Expand-Archive` 对合法归档解出空目录，PR #34 实测取证后改用 `%SystemRoot%\System32\tar.exe`，#36 修硬）。**唯一残余红 = g3 flaky**（macOS 单测）。doc-tests 为 schedule-only（`ci.yml`），dispatch 不覆盖；本地 full 档（fast + doc-test，Linux 本机）2026-12-07 已 64 步全绿，**三平台定时档全绿仍待 cron 实证** |
| g3 macOS flaky | `mobile_bridge` 真实网络测试偶发 `Connection reset by peer`；2026-12-07 dispatch 再次复现（`v2_6_response_head_cap…` 单条，76/77 过）：期望 `InvalidData`（头部超限拒绝）实得 `ConnectionReset`——服务端先断连接的竞态，**是当前定时 CI 转绿的唯一测试侧障碍** | ✅ 2026-12-12 加固（未删测试）：① 测试桩 `Raw` 分支改为 `flush` + `shutdown()` 显式 FIN，减少「写大响应后 close」被判 RST 的握手竞态；② `v2_6_response_head_cap…` 改用 `forward_retrying_transport_reset`，**只**对 `ConnectionReset` 重试且最终仍要求 `InvalidData`（判据回归成稳定 reset 时仍会红）。待 macOS 定时档实证 |
| g4 台账矛盾 | V 批次状态两档打架；CD §8.1「官方已有 Tauri 2 桌面端」事实错误（官方是 Electron） | ✅ 2026-12-12 已对账：V 档头部改为如实状态（以 roadmap §1 为唯一账本）；CD §8.1 事实句改正为 Electron `^44`。`verify-plan-facts` 的账本侧机制（CD13 阶段 4）仍未自动化，后续靠该守卫继续收口 |
| g5 本地评审栈未入库 | `tools/local-review/`（ADR-065 的本地 CLI 评审栈）曾有整目录 untracked；含 `.env`（600 权限，**永不入库**） | ✅ 已核实（2026-12-12）：该目录**已在仓库中**（13 个文件入库，随 `c23777a` 2026-12-10 进入），`.env` 由子 `.gitignore` 排除、未被跟踪。决策点 9 采纳 A（入库），现状即目标 |

**退出判据**：定时 CI 与 Drift 在当前 main 上恢复全绿（或按裁决降级并留痕）；台账矛盾清零；
L/M/H0-f 已交付（2026-12-12）。**台账矛盾已清零**（g4）；g5 已核实为已入库；g2 两类确定性根因已于
2026-12-07 dispatch 实证修复；g3 已加固、待 macOS 定时档实证转绿。**当前唯一未闭环是 g1**：决策点 7 已选 A
（换发 PAT），但 secret 更新是账号侧操作，只能等维护者完成后由下一次定时档验证转绿。
**每日红哨兵是最大的「破窗」风险**——哨兵红成常态后，真漂移来了也没人看（§11）。

### H1 — 资产化 `dsh-host` · 🟢 大部完成（S6 批次兑现）

| 项 | 内容 | 状态 |
|----|------|------|
| H1-a | 零 Tauri 依赖成为对外承诺并加 gate | ✅ `verify-dsh-host-headless`（传递闭包，fast/ci/release 三档，可证伪已实证） |
| H1-b | CLI 面 `start/status/stop/tail/doctor` + `recover` | ✅（`recover` 一条命令完成启动→崩溃→恢复，`docs/recover-demo.md`） |
| H1-c | 发布为可复用 crate | 🗄️ **已裁决不发 crates.io**（S 计划 C4 / ADR-044 清单）：可复用性用仓内证据证明；恢复条件 = 出现真实外部消费者 |
| H1-d | 无 GUI 自证 + 性质测试 | ✅（proptest 9 项 + 集成 + 黑盒；proptest 首轮即证伪两条写错的不变式） |
| 余项 | S6-4：「绕过退避」之外的假故障夹具；外部消费者指标（当前 0） | 🕓 |

**战略意义不变**：这一层**不依赖官方桌面的存亡**。官方桌面越成熟，这块「第三方可验证的
可靠性证据」的相对价值越清晰。

### H2 — 兼容性工程 · 🕓 主体未开工（当前最大的增量空间）

| 项 | 内容 | 状态 |
|----|------|------|
| H2-a | §5.1 兼容矩阵写入 release-runbook + 校验 gate | 🕓 |
| H2-b | §5.2 回归语料串成单条可调度脚本，逐 release 留档 | 🟡 部件已在役 |
| H2-c | §5.3 退役复核常规化 + 跨发布补丁数趋势（S5-1/S5-4） | 🟡 单点报告已有，趋势未建 |
| H2-d | 上游推进 | ✅ 已常规化（双通道各自对齐 dist-tag，最近一次 2026-12-06；ADR-057/060 判例在案） |
| H2-e | 上游行为对齐（`dev-plan-upstream-alignment.md` 批次 A/B/C：6 处静默缺口优先） | 🕓 |
| H2-f | 上游化：C1 补丁面审计标记候选 + C2 首个正式上游 PR（已有事实上的反向采纳先例） | 🕓 |

**退出判据**：每个 release 带更新的兼容矩阵 + 语料结果；补丁数趋势可判定且不增；
上游对齐批次 A（P0 静默项）落地。

### H3 — 发布可靠性（能力证据口径）· 🟡 在役链路维护

> **与 ADR-047 的边界（v2 明确）**：ADR-047 删除的是「H3 发行工程」的**分发运营**含义
> （装机基盘、渠道推广、签名/公证）。在役发布链路的**可靠性维护**由 ADR-055（每日 CI/drift）、
> ADR-053（通道化更新）、ADR-061（合成版本）、ADR-063（桥接版）授权继续。本阶段只做后者；
> 若要恢复更宽的发行工程，**必须走 superseding ADR，本文件无权改写 ADR**。

| 项 | 内容 | 状态 |
|----|------|------|
| H3-a | 更新失败可恢复：journal + 失败分类码 + 通道化端点 | ✅ 在役（E2E 安装实测与密钥轮换预案并入 M1/A4） |
| H3-b | 发布证据闭环：CI/Smoke/tag/产物 SHA 四方核对为硬 preflight（CD §7.2） | 🟡 部分（F15 修复后自动归一 prerelease + L2 核对已接线） |
| H3-c | 三平台发布实验室（冒烟从手动档升级为可调度回归） | 🕓 与 H2-b 合并施工 |
| H3-d | 定位固化：README / 品牌与 §3 一致；明确与官方桌面的互补关系 | 🟡 README 已收敛宣称，品牌口径待 §8 决策点 1 确认后统一 |
| H3-e | **诚实复盘（ADR-047 完成线第三条）**：零采用项目的复盘文档 | ❌ **尚不存在**——完成线三条中唯一缺口 |
| H3-f | 用户预期基线余项：B3 Safe Mode 补全 ✅（2026-12-10，B3-0/1/2/3 全部落地；B3-3 由 ADR-066 更正）、B2 自启动 ✅（2026-12-10，默认关）、B4 插件禁用核验 ✅（2026-12-07 完成，开发与否待裁决） | 🟡 仅余 B4 开发裁决 |

### 贯穿轨道 — 定位与边界（P，全程）

| 项 | 内容 | 时点 |
|----|------|------|
| P1 | **Linux 作为发行战术**（不是独立战略）：官方桌面 2026-12-30 复核已有 `linux-x64` 打包目标与自托管 `linux-package.yml`，但**无公开 Linux Release 资产**；本仓 deb/AppImage 链路在役——Linux 出包保持一等公民（CI 必过、README 首屏标注），但不再假设官方长期不做 | 随 H0~H3 并行 |
| P2 | 与官方桌面的关系维护：跟随上游 `apps/desktop` 演进；它一旦真正公开发行（出现带资产的 Release），**立即复核附录 A 并重估 §8 决策点 1** | 全程 |

---

## 7. 定位 → 补丁收缩：一条已部分兑现的连锁

v1 预言的链条已兑现前半段：定位收缩 → 不再自造桌面插件包 → **preset-transfer 整链退役 +
2026-09-30 净退役 6 个补丁**（上游把 preset roots 重铸为注册模型）。剩余链条改为：

```
定位固化为"可靠层"
   → ui-behavior 补丁逐个对照 retireWhen（上游补齐即退役）
   → 可上游化的修复走 C1 标记 → C2 正式 PR（反向采纳已有先例）
   → 补丁维护税下降，上游升级成本下降
```

**判据（可证伪）**：每个升级周期 `patch-layers --list` 的条数与 `LAYERS.md` 裁定记录一致；
退役必须有 `retireWhen` 达成证据，**不得为凑数硬删**。functional 层当前两线各 5 个
（权威口径 `--list`），它们的退役条件是上游 loader / 依赖声明 / 模块解析补齐——与定位无关，
不要把它们算进"定位收缩"的收益里（v1 的「3 个 functional 补丁」表述已过时）。

---

## 8. 需要裁决的冲突与决策点

### 决策点 1 — 定位主轴（阻塞批次 N 与 H3-d）

- **A（推荐）— Reliability / Compatibility / Distribution-Evidence Layer**：采纳 §3 定位
  （ADR-047 能力证据口径）。官方桌面成熟后，B 案（Linux-first 完整产品）的正面竞争成本更高；
  A 案与已落地的 ADR-064/S6 投入同向。**代价**：接受不做炫酷桌面功能。
- **B — Linux-first 桌面产品**：靠 Linux 的公开分发空档立足。**代价**：与曲线 B 相撞，且官方已有 Linux 打包链路——窗口正在收窄，须先确认其公开发行节奏。
- **C — 维持自用**：只做 H0 加固。**代价**：放弃 H2 的兼容工程产出与完成线第三条（复盘）。

> ADR-047 已裁定此题「对争用户不成立」；仍需维护者确认的是**工程主轴**是否按 A 走完剩余序列。
> 加固计划 §3 决策点 1 的 A/B/C 选项与本表不同名同义冲突，**以本表为准**（该文件头部已声明裁决以本文件 §8 为准）。

### 决策点 2 — Model Gateway：复活为 `dsh-provider-compat`？

维持 v1 裁决方向：**A（推荐）— 暂不复活，仅登记"待消费者"**。复活必须过归档文档
（`docs/archive/model_gateway_design.md`）自己的门槛：接线点、消费者、失败降级、官方覆盖后的摘除回归。
上游 `dsh-llm-*` 适配器持续演进（本仓两线补丁正打在其上），复活窗口没有变大。

### 决策点 3 — 插件分级隔离：是否推进

维持 v1 裁决方向：**A（推荐）— 先做"插件可靠性契约"（诊断 + 归因 + 恢复），隔离后置且条件化**。
不得自造脱离官方 loader 的"假隔离"（ADR-040 归档判据继续有效）。官方桌面已有共享 Web Plugin Manager
与 plugin-market-generator，对齐成本更高了，B 案的前置确认更不可省。

### 决策点 4 — 上游推进目标版本 · ✅ 已溶解

双通道各自跟随 dist-tag 的推进已常规化（ADR-057/060 判例 + 2026-12-06 双线推进），
「稳妥 vs 激进」的一次性选题不复存在。

### 决策点 5 — 门禁强度与 CI 成本 · ✅ 已裁决（批次 J 落地）

GUI 冒烟与 fault-inject 的硬门禁化已按 J 批次落地；定时 CI + drift 保留由 ADR-055 裁定。
残余的 macOS flaky 处置是 H0-g3 施工项，不再是决策。

### 决策点 6 — 签名密钥策略 · ✅ 已裁决（ADR-046）

OS 层签名/公证**不做**；minisign 更新链**单密钥 + runbook**，不引入双公钥过渡。
备份/恢复演练 = M1 与 0.2-A4 合并执行。

### 决策点 7 — Drift 的 dependabot-setting job（v2 新增，H0-g1）· ✅ 已裁决 A（2026-12-12）

- **A（采纳）— 换发 fine-grained PAT**（Administration: Read，`docs/commands.md` §20j）：
  保住「每日自动核对安全更新开关」的哨兵价值；成本 = 周期性的密钥续期纪律（已写入
  `docs/runbook/README.md` 的「凭证续期日历」）。**待维护者在账号侧换发并更新 secret**。
- **B — 该 job 降为手动**（未采纳）：删除每日 fail-closed 红，代价是安全更新开关回到「人工记得才核对」。
  **不得**改回 `GITHUB_TOKEN` 假绿（工作流注释明令禁止）。

### 决策点 8 — 0.8 DoD 收缩（v2 新增，维护者裁决权在 0.8 计划 §26）

26 项 DoD 收缩至 ~12 项核心的建议已登记未裁决。**A（推荐）— 收缩**：余项降为跟踪项，
与 ADR-047 完成线口径一致；B — 维持全量。裁决前按全量执行（该文件现行约定）。

### 决策点 9 — `tools/local-review/` 评审栈的处置（v2 新增，H0-g5）· ✅ 已裁决 A（2026-12-12）

- **A（采纳，现状已如此）— 入库**：`tools/local-review/` 的 13 个文件已在仓库（`.env` 与
  `.local-review/` 由子 `.gitignore` 排除，未被跟踪）。ADR-065 的本地 CLI 评审因此可复现、可审计。
- **B — 留本地不入库**（未采纳）：接受「评审环境只有维护者本机能复现」的代价。

---

## 9. 推荐投入比例（v2，前提是决策点 1 选 A）

> 方向性配比，不是精确预算。口径 = ADR-047 能力证据，不是获客。

| 领域 | 建议占比 |
|------|---------|
| 运维卫生与台账对账（H0-g/L/M/H0-f） | 25% |
| Supervisor 可靠性证据（S6-4 余项、V1 竞态余项） | 25% |
| 兼容性工程（H2：矩阵/语料/趋势/上游对齐/上游化） | 25% |
| 发布链路维护与演练（H3-b、M1/M2/A4） | 15% |
| Desktop UX（仅保住体验不倒退 + B4 决策） | 10% |

**解读**：v1 给 Experimental 的 5% 取消——零预算下实验并入各领域，不单列。桌面 UX 的 10%
不是"不修 bug"，而是**不再把新增桌面功能当研发主线**。

---

## 10. 明确不做

- **不重做官方聊天 UI**（同步成本持续净负；官方桌面成熟后更是如此）。
- **不做自定义 Agent Runtime / Agent Loop**（一旦出现 `Tauri Agent Loop`，项目即脱离 DSH）。
- **不写第二套 Provider 适配逻辑**，除非过决策点 2 的门槛。
- **不把移动端功能作为核心竞争力**（可作为可选模块，不做主线；公网隧道明确不做，ADR-044）。
- **不为 Harness 远程 origin 开反向 IPC**（INV-2，不因任何产品需求破例）。
- **不做皮肤 / 桌面宠物 / SSH 面板**（非差异化，且与"可靠"定位相悖）。
- **不在 `push` 上恢复全量 CI**（ADR-030/055：定时 + 手动 dispatch 是替代路径）。
- **不做 OS 层代码签名 / 公证**（ADR-046/044；代价已显式接受并写进用户侧文档）。
- **不发布 `dsh-host` 到 crates.io**（ADR-044 清单；恢复条件 = 真实外部消费者出现）。
- **不做遥测 / 使用统计**（ADR-044；采用度用 GitHub 公开信号作代理）。

---

## 11. 风险与假设

| 风险 / 假设 | 说明 | 应对 |
|-------------|------|------|
| **哨兵红成常态（破窗）** | Drift 定时自 2026-11-08 起 28 连红（~4 周）；定时 CI 自 2026-11-21 起 15 连红（~2 周）。红色疲劳会让真漂移被淹没 | H0-g 最高优先；决策点 7 二选一，**不允许长期红着不管** |
| **外部事实会过期** | 附录 A 是 2026-12-30 快照；官方桌面随时可能真正公开发行 | 每阶段开工前复核；P2 触发器：上游出现**带资产的** Release 即重估决策点 1 |
| **官方桌面一旦公开发行** | 其更新 UX / 诊断 / 强制更新策略已成熟，H1 护城河被压缩到「第三方可验证证据 + Linux 公开分发空档」 | H1 资产不依赖官方存亡；Linux（P1）与兼容工程（H2）仍可做，但 Linux 窗口正在收窄 |
| **上游破坏性变更** | minified 产物迁移已实证会击穿补丁锚点（2026-12-06） | drift 哨兵 + 兼容矩阵 + §5.3 退役复核 + 迁移工具链在役 |
| **单人 bus factor** | 关键知识集中在一个人；PAT 续期这类运维纪律也在同一人身上 | M3 runbook（含密钥续期日历）；H0-f 边界契约降低理解成本 |
| **台账漂移** | 多份计划文档状态互相矛盾（V 批次、CD §8.1 事实错误） | ✅ H0-g4 已对账（2026-12-12）；`verify-plan-facts` C3 机制继续收口 |
| **flaky 侵蚀门禁可信度** | macOS 真实网络测试偶发 reset | H0-g3 归因加固，不删测试 |
| **兼容性语料被误读** | 跑通语料 ≠ 模型调用正确 | §5.2 诚实约束，对外不得夸大 |

---

## 附录 A — 外部事实（核实于 2026-12-30，会过期）

- **官方 DSH**：`github.com/deepseek-ai/deepseek-harness`（MIT，~29.2 万 stars），npm
  `@deepseek-ai/dsh`，基于 Cordis；developer preview。dist-tags `next` / `alpha` 与本仓
  双通道锚点**仍处同一预发布阶段，但 2026-12-30 实测分别落后一个阶段内序号 / patch 位**
  （`gate -- drift` 仅提示；版本号见唯一产地，不在此手写）。上游 monorepo 含
  cli / desktop / desktop-host / desktop-publisher / plugin-market-generator / web 六 app；
  最近三个 GitHub Release **全部零资产**（源码 tag，无安装包）。
- **官方桌面版**（上游 `apps/desktop`，npm 名 `@deepseek-ai/dsh-desktop`，private）：
  **Electron ^44.11.5**（不是 Tauri——CD 计划 §8.1 的「Tauri 2」表述是事实错误，已于 2026-12-12 由 H0-g4 修正），
  electron-builder / electron-updater；macOS / Windows / Linux x64 均有打包目标，
  Linux 已有自托管 AppImage 工作流 `linux-package.yml`，但**无公开 Linux Release 资产**。
  已具备：私有 Desktop Provider 认证、`ELECTRON_RUN_AS_NODE` 内置运行时（不依赖系统 Node）、
  `app.asar` 携带完整生产依赖树、独占 `$DSH_HOME/profiles/desktop`、与 CLI 共享产品数据但
  不共享可执行包、进程级单实例锁、隔离 shell-origin 的更新对话框（10 分钟轮询 + 抖动 + 指数退避）、
  排水后安装 / 失败回退、Stable/Development/Nightly 三通道设置、强制更新策略（test/production）、
  Windows 硬件令牌签名 + 全 PE 扫描 + 签名审计、macOS 公证工具链、随包 primary runtime
  （独立 Python/Node/pnpm + numpy/pandas/office 库，`runtime.json` digest 身份）。
  **自述 Known limitations**：账号登录未接线；生产签名 / 公证 / 更新托管 / 安装产物资质
  「需要生产发布环境」；win32-arm64 宿主载荷仍为 x64。**无公开下载端点、无 GA 日期。**
- **本仓**（`wang-yi-bit64/dsh-desktop`）：11 stars / 1 fork；全部 Release 为 prerelease；
  滚动更新端点 `updater-rc` / `updater-alpha` 在役。
- **竞品**：v1 引用的社区壳名单未再核实；引用具体仓库前自行核实，不把某一来源的仓库名与星数当既成事实。

---

## 12. 一句话总结与执行入口

**官方桌面已经赢得了「桌面产品」这场比赛；本项目的长期价值在于它尚未公开覆盖、或第三方形态仍可做的
三件事：Linux 的公开分发空档（窗口正在收窄）、可验证的可靠性证据、兼容性工程。长期规划的全部内容，就是把已投入的工程能力
按 ADR-047 的完成线收口——而不是再做一个会被官方收走的桌面壳。**

**执行入口（顺序即优先级）**：
1. **H0-g 运维急修**：决策点 7 裁决 → PAT 换发或 job 降级；确认定时 CI 在当前 main 全绿；
   g3 flaky 归因；g4 台账对账；决策点 9 裁决评审栈去向。
2. **裁决 §8 决策点 1**（工程主轴）与 **决策点 8**（0.8 DoD 收缩），解锁批次 N 与 H3-d。
3. H0 收尾（L/M/H0-f 已于 2026-12-12 交付；剩 H0-g）→ H2 兼容工程主体 → H3-e 诚实复盘（完成线最后一条）。