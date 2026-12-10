# ADR-066 — ADR-051 后果句的实测更正：市场（generation）插件在安全模式下**确实不挂载**

| | |
|---|---|
| 状态 | 已接受 |
| 日期 | 2026-12-10 |
| 修订 | [ADR-051](051-archived-capability-known-gap.md) 的**后果推断部分**（其登记口径四条决策全部在役，不受影响）；`AGENTS.md` §7.2 的「↳ 已知缺口：安全模式不隔离插件」行的**现场级证据句**同步更正 |
| 关联 | [ADR-040](040-archive-plugin-isolation.md)（归档裁定不变）；`docs/dev-plan-0.2-hardening.md` B3 节（2026-12-07 实证重立项，对照实验在第 3 行）；`docs/adr/051` 决策 5（特例分支禁令——本 ADR **不解除**该禁令） |

## 背景

ADR-051（2026-09-22）登记「安全模式不隔离插件」缺口时写下的机制推断是：

> 插件挂载由 Harness 进程内官方 Cordis 体系按 `profiles/.generations/desired.json`
> 投影决定，**投影不读 profile**——坏插件在安全模式下照常加载，仍可带走 Harness。

前半句（投影函数不看当前启动 profile）**字面属实**；但由此推出的**后果句**——
「坏插件在安全模式下照常加载」——在 2026-12-07 的对照实验中被证伪：

| 实验（dev-plan B3 节第 3 行，可复现） | 结果 |
|---|---|
| 构造 dummy generation（`evil-plugin`，声明 `dsh.bundle.patch`）+ `desired.json` 启用 | `--profile web` 的组合树**含** `evil-row` |
| 同一 `desired.json`，`--profile desktop-safe-mode` 启动 | 组合树**不含** `evil-row`；投影只写 `profiles/web/package.json`（bundles 追加 evil-plugin），safe profile 的 bundles 保持 `[dsh-base, dsh-web-app]` 不变 |

机制：`projectGenerations(dshHome)` 默认 `profile='web'`（`MARKET_PROFILE='web'`），
投影把 generation 链接与 bundles **只写进 web profile**。安全模式启动读的是
`desktop-safe-mode` profile，其 bundles 不含 generation 插件 ⇒ **市场 generation
插件在安全模式下不挂载**。ADR-051 把「投影不读 profile」这个**实现细节**错当成了
「隔离失效」这个**用户可感知后果**——推理跳过了一层。

## 决策

1. **更正后的真实缺口范围**（仍由 ADR-040 的归档裁定承载，不是欠债、不是计划中）：
   ① 普通 `pnpm add` 装进 web profile 的依赖不影响 safe profile（同样被隔离）；
   ② **home 级用户 patch**（`$DSH_HOME/cordis.patch.yml`）对**每个** profile 生效——
   实测在 safe 模式下仍被组合（上游 `dsh-app-boot` 的 `readProfilePatches` 把 home 层
   叠在每个 profile 之上）。这是上游「home 层 = 机器级偏好，outranks profile 层」的
   设计，**不是本仓可单方修的缺口**，登记为隔离边界事实（dev-plan B3-3）。
2. **ADR-051 的登记口径（四字段、状态词、位置、特例分支禁令）全部维持**——本 ADR
   只修一个**事实句**，不重开裁定。原行改写后仍满足决策 3 的四字段要求。
3. **判定纪律**：写「某机制造成某后果」的登记句时，后果句必须有**当轮实测**背书，
   不得从实现细节推演——本仓对计划文档的 `verify-plan-facts` 与对宣称的
   `verify:claims` 都只能核「引用的文件/行存在」，核不了「推理链成立」。本次更正
   正是 2026-12-07 的 B3 对照实验把它抓住的（详见 dev-plan B3 节顶部警示框）。

## 备选方案与取舍

- **直接改写 ADR-051 原文**：否决。ADR 是决策记录，事后改写会让「2026-09-22 时
  为什么那样写」失去痕迹；修订走新 ADR + 旧文交叉引用是本库既有惯例
  （ADR-057 修订 ADR-056 同款）。
- **只改 `AGENTS.md` §7.2 那一行、不动 ADR**：否决。§7.2 的证据句与 ADR 的后果段
  是同一句话的两个产地（ADR-051 决策 1 自己规定的），只改一处即制造漂移——
  正是 ADR-055 式事故的形状。
- **把「安全模式确实隔离市场插件」升级为对外宣称**：否决。缺口 ②（home 级 patch）
  仍在，且隔离效果依赖上游投影实现（`MARKET_PROFILE='web'`）——上游改一行就可能
  失效。按 §7.1 宣称纪律，**残余缺口未清零前不得宣称能力**。

## 后果

- 好的一面：用户在安全模式下的实际保护比 ADR-051 描述的**更好**（market 插件被隔离，
  只有 home 级 patch 穿透）；错误页「疑似插件故障」的引导逻辑（进安全模式）因此
  对 market 插件场景是**真正有效**的，而不仅是安抚。
- 代价：多一份 ADR。接受——事实句的两个产地必须同时更正，而 ADR-051 原文不可改写。
- `AGENTS.md` §7.2 的缺口行已在本次提交同步改写（现场级证据句按对照实验重写）。

## 守卫与证据

- 对照实验记录：`docs/dev-plan-0.2-hardening.md` B3 节表格第 3 行（2026-12-07 实测）。
- `AGENTS.md` §7.2 改写后的行：仍为 🗄️ 状态、仍四字段齐全、仍登记在归档行 `↳` 子行
  （ADR-051 决策 1~4 的格式守卫继续适用，人工核对口径不变）。
- **无自动门禁**（诚实声明）：本 ADR 修的是自然语言事实句，脚本判不了；
  dev-plan B3 节的对照实验是可复现的判据，重立项时已留下复现步骤。
