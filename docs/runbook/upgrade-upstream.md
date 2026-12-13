# 升级绑定的上游 DSH 版本

> 目标：把仓库绑定的上游 `@deepseek-ai/dsh` 精确版本推进一档，并让补丁层、锁文件、台账三者一致。
> 权威细则：[`docs/version-policy.md`](../version-policy.md) §5.1 第 1 步 ·
> 版本号与通道模型见 [ADR-061](../adr/061-synthetic-version-model.md)。
>
> ⚠️ 这是比 patch 发布**危险得多**的操作：上游前进会同时牵动 `inputs.json`、补丁重算、
> `harness-locks/dsh-releases.json` 台账键、以及 `dshVersion` 锚点。**不要**在没读 §5.1 的情况下硬推。

## 0. 前置

```bash
git checkout main && git pull --ff-only
git status --porcelain            # 干净工作树
node scripts/verify-signing-key-backup.mjs

# 目标通道选择器（下文命令共用；换终端请重新 export）
export DSH_TARGET=next            # next 或 alpha
export DSH_W=                     # 若核算行给出 w 标签则填，否则留空
```

## 1. 先看补丁在目标版本上还适不适用（不组装 300MB）

```bash
UPSTREAM_VERSION=<目标上游精确版本>

# 必须同时给「上游版本」和「本仓通道」两个目标，否则脚本不知道该按谁的台账算
node scripts/check-patch-applicability.mjs --target="$UPSTREAM_VERSION" --dsh-target="$DSH_TARGET"
# 国内网络可加 DSH_REGISTRY=https://registry.npmmirror.com
```

> `check-patch-applicability.mjs` **没有** `--pristine` 参数（它自己按 `DSH_REGISTRY`/默认
> registry 取包）；`--pristine` 只属于 `recount-patches.mjs`，别在这里照抄。

- 输出 **clean、无 conflict、无 skip** 才能继续。⚠️ **退出码 0 不等于零冲突**：
  只有 functional 层冲突会让脚本 `exit 1`；**非 functional 层冲突与 skip 只告警、退出码仍是 0**，
  必须逐条读清单。
- 有断裂的 hunk 要分清两种情况：
  - **只是行号漂移**（hunk 的上下文内容在目标版本里仍原样存在，只是位置挪了）：用
    `node scripts/recount-patches.mjs --dsh-target="$DSH_TARGET" --pristine=<纯净包根>`
    重新生成行号正确的补丁，再复跑 applicability 即可。
  - **真正的上下文冲突**（上游改动了 hunk 的上下文，`recount-patches.mjs` 在目标文件里
    找不到原上下文，在 `scripts/recount-patches.mjs` 里报「上下文在目标文件里找不到」并失败）：
    自动重算救不了这种，按 [`docs/dsh-upgrade-checklist.md`](../dsh-upgrade-checklist.md)
    Step 2「先跑适用性预检，再重生成补丁」里的三路合并移植（`git merge-file` + 逐条语义裁定）
    手工合并后重新出补丁。

## 2. 只读核算版本推进

```bash
if [ -n "${DSH_W:-}" ]; then W_ARGS=(--w "$DSH_W"); else W_ARGS=(); fi
node scripts/sync-upstream-release.mjs --plan --upstream "$UPSTREAM_VERSION" --target "$DSH_TARGET" "${W_ARGS[@]}"
```

- 看它打印的九步核算：上游是否可核、`n` 怎么变、`w` 是什么、通道对不对。
- **若目标通道的锚点键还不存在**：锚点未更新前 `--plan` 可能直接报 missing-key 并停下，
  更新后输出里的命令也可能只是 `<目标>` 占位符，**不能**当成可直接复制执行。通道名一律用
  已选的 `$DSH_TARGET`；锚点更新见 §2.5、建键见 §3。**先建好新键再重跑 `--plan`**，才能得到
  完整的版本核算。发布前检查单以 [`docs/release-runbook.md`](../release-runbook.md) §8.5 与
  [`docs/dsh-upgrade-checklist.md`](../dsh-upgrade-checklist.md) 为准。
- **上游锚点前进**时，`--apply` 默认会被**显式拒绝**——这是刻意的：锚点前进必须先审
  `inputs.json` 与补丁重铸，属人与工具的活，不是一条命令能安全代劳的。

## 2.5 推进锚点（先做，否则建键读的还是旧锚点）

`--plan` 是只读的，不会改锚点。真正把上游推进一档，要先人工审并更新**目标通道的锚点**：

- `scripts/dsh-targets.mjs` 的 `DSH_TARGETS["$DSH_TARGET"].dshVersion` 改成 `$UPSTREAM_VERSION`；
- 与之关联的补丁基线 / `inputs.json` 按 [`docs/dsh-upgrade-checklist.md`](../dsh-upgrade-checklist.md) 逐项核对。

改完重跑 §2 的 `--plan`，按结果分两种情况处理：

- **新版本的台账键还不存在**时，`--plan` 会报缺键（missing-key）并停下，**不会**打印完整的台账
  核算——这是预期，不是失败。此时先核对缺键诊断点名的版本是 `$UPSTREAM_VERSION`，再看
  §3 `--advance-key` 的**只读**输出确认要落的新键/版本，然后进 §3 建键；**建好键后再重跑 `--plan`**
  才能得到完整核算。
- 键已存在时，`--plan` 应直接打印完整核算并**点名新版本**（而不是旧锚点），确认后再进 §3。

无论哪种，都必须先完成上面的锚点更新；否则 `--advance-key` 会从旧锚点取版本，后续锁文件仍对着旧版本。

## 3. 落台账 / 建键（按 `--plan` 的提示）

按需使用（每一种都先不带 `--apply` 看只读输出，确认后再加 `--apply`）：

```bash
# 推进期建键：旧键置 dormant、新锚点键 active（builds 留空，首个发布时 n=1）
node scripts/sync-upstream-release.mjs --advance-key --target "$DSH_TARGET"          # 只读
node scripts/sync-upstream-release.mjs --advance-key --apply --target "$DSH_TARGET"  # 真写
```

`--apply` 带「快照 → 改 → 跑守卫 → 失败自动回滚」，但仍要在执行后手动核对台账 diff。

## 4. 重锁依赖树

```bash
npm run harness:lockfile -- --dsh-target="$DSH_TARGET"   # = prepare-harness.mjs --update-lockfile --dsh-target=…
```

把新的上游精确版本钉进 lockfile；确认 `harness-locks/dsh-releases.json` 里**对应通道键**
（`$DSH_TARGET`）的版本一致，而不是改到了另一条通道。

## 5. 跑门禁 + 冒烟，然后按 patch 发布流程走

```bash
npm run gate -- --tier=release

# smoke 必须跑在「含本次升级修改的提交」上：先提交并推送候选分支，再以它为 ref dispatch。
# 直接 --ref main 只会测远端旧代码，绿了也证明不了新上游能启动。
UPGRADE_BRANCH="upgrade/$UPSTREAM_VERSION"
git add -A && git commit -m "chore(upstream): bump to $UPSTREAM_VERSION"
git push origin "HEAD:refs/heads/$UPGRADE_BRANCH"

# 无论升级哪条通道，都要在**同一候选分支**上把 next 与 alpha 各跑一次完整 smoke，
# 且记录两个不同的 run id；把第二条硬写成 next 会在 DSH_TARGET=next 时重复测同一通道。
OTHER_TARGET=$([ "$DSH_TARGET" = next ] && echo alpha || echo next)
gh workflow run smoke.yml --ref "$UPGRADE_BRANCH" -f scope=full -f dsh_target="$DSH_TARGET"
gh workflow run smoke.yml --ref "$UPGRADE_BRANCH" -f scope=full -f dsh_target="$OTHER_TARGET"
RELEASE_SHA=$(git rev-parse HEAD)
gh run list --branch "$UPGRADE_BRANCH" --json databaseId,headSha,workflowName,conclusion
# 每个 run 的 headSha 必须 == $RELEASE_SHA，且两条 dsh_target 各不相同
```

全绿、`headSha` 一致、两条通道各一个 run，才把 `$UPGRADE_BRANCH` 合入 `main`（PR 或 fast-forward）。

> ⚠️ 每条 smoke 都要点开 **Linux GUI smoke** 步骤单独确认：它是 `continue-on-error`，
> Linux 启动失败时 run 整体仍可能是绿的。

上游升级通常含 `feat`/`!`，最终仍要经过 [publish-patch-release.md](publish-patch-release.md)
的「派生版本号 → 原子提交 → 打 tag → 发布后回读」。区别只是第 2 步之前多了上面这些工作。

## 回滚

- 台账/版本写错了：`sync-upstream-release.mjs --apply` 失败会**自动回滚**；若已提交，
  用 `git revert` 而不是 `reset`（保持历史可追溯）。
- 补丁在新版本上确实无法收敛：**停发**，把结论写进补丁台账，回到上一个可发版本；
  不要「先发出去再说」——带错补丁的包会让 Harness 启动期直接失败。
