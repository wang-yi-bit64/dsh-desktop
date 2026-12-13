# 发布一个 patch 版本

> 目标：一个**没参与过本仓开发**的人，按本页从干净的 `main` 走到「Release 已发布且回读通过」。
> 权威细则：[`docs/release-runbook.md`](../release-runbook.md) §8.5 · [`docs/version-policy.md`](../version-policy.md) §5。
> 本页只覆盖 patch（`fix`/`perf`）路径；跨上游版本的升级另见 [upgrade-upstream.md](upgrade-upstream.md)。

## 0. 前置自检（缺一项就停）

```bash
git checkout main && git pull --ff-only
git status --porcelain          # 必须为空（干净工作树）
node scripts/verify-signing-key-backup.mjs   # 必须「配置公钥 ↔ 主私钥/.pub ↔ 备份私钥/.pub」全一致（静态一致性，不证明可签名；恢复演练见 rotate-signing-key.md §C）
```

确认 GitHub secret `TAURI_SIGNING_PRIVATE_KEY` 仍在（仓库 Settings → Secrets）。没有它，
release workflow 会在构建前报 `::error::` 退出，但你会在白等一轮之后才发现，所以先看一眼。

**本次发布的通道选择器**（下面所有命令共用；换终端请重新 `export`）：

```bash
export DSH_TARGET=next      # next（稳定线）或 alpha（预发布线）
# 先从已批准的 release-manifest.json 对应通道行读出 w（如 zh-cn；没有就留空），再填这里
export DSH_W=
```

`DSH_TARGET` 决定合成版本里的通道段、`smoke` 的目标、以及 Release 是否 `prerelease`；
`DSH_W` 决定 `+<w>` 段。两者都不该在命令里手写死，避免「跑的是 next、发的是 alpha」。

> ⚠️ **`DSH_W` 要先用已批准计划的 `w` 填好，再跑 `--plan`**：从 `release-manifest.json` 里
> 目标通道行的 `w` 取值填进 `DSH_W`。若计划里 `w` 是 `zh-cn` 而 `DSH_W` 留空，`--plan` 会因
> 「计划 w 与本次 w 不一致」判红、**在打印核算行之前就退出**——所以不能反过来「先跑 `--plan`、
> 再从核算行里读 `w`」。`--plan` 通过后核算行回显的 `w=` 只供复核，不是取值来源。

## 1. 派生版本号（不手填）

桌面版本号是**合成号**（ADR-061）：`<上游精确版本>.<n>[+<w>]`，`n` 由台账
`harness-locks/dsh-releases.json` 推出，**不允许手填**。先只读核算：

```bash
if [ -n "${DSH_W:-}" ]; then W_ARGS=(--w "$DSH_W"); else W_ARGS=(); fi

node scripts/sync-upstream-release.mjs --plan --target "$DSH_TARGET" "${W_ARGS[@]}"
# 默认只读，不落盘；核对要写出的 n / w / 通道
```

若 `release-manifest.json` 缺失或 `releaseType`/`breaking`/`n`/`w` 与核算不符，按提示补齐后重跑。
`--plan` 全绿后再真写：

```bash
node scripts/sync-upstream-release.mjs --apply --target "$DSH_TARGET" "${W_ARGS[@]}"
# 快照 → 改 → 跑守卫 → 失败自动回滚
```

> `--apply` 在**上游锚点前进**时会显式拒绝——那属于上游升级，先走 [upgrade-upstream.md](upgrade-upstream.md)。

## 2. 原子发布提交（先不推 tag）

一个提交里同时落：`package.json` + `Cargo.toml` + `Cargo.lock` + `CHANGELOG.md`，**以及**
`--apply` 写过的 `harness-locks/dsh-releases.json` 与 `release-manifest.json`。
少提交台账/清单会让远端校验回读到旧 `n`/旧版本；分两个提交会让 tag 指向「有版本号、没变更日志」
的那个提交，CHANGELOG 从此永久滞后一版。

```bash
npm run changelog:write -- --version "<版本>"   # 必须给 --version：段落标题不猜版本号
git add package.json Cargo.toml Cargo.lock CHANGELOG.md \
        harness-locks/dsh-releases.json release-manifest.json
git status --porcelain             # 复核：只应含以上文件；多出来的先弄清是什么
git commit -m "chore(release): v<版本>"
```

> 如果某文件本次确实没变（`git add` 报 pathspec 不存在），从上面列表去掉它即可；
> **但不允许**把变过的台账/清单漏在提交外。

## 3. 在「发布提交」上跑门禁 + 两轮人工验证

关键点：CI / smoke **必须跑在即将打 tag 的那个提交上**。所以先把发布提交推到一条临时分支
（不推 tag、不动 `main`），以此分支为 `ref` dispatch；全绿后再落到 `main`。

```bash
npm run gate -- --tier=release     # 静态门禁（秒级）

RELEASE_BRANCH="release/v<版本>"
git push origin "HEAD:refs/heads/$RELEASE_BRANCH"
RELEASE_SHA=$(git rev-parse HEAD)  # 要打 tag 的那个提交
echo "release candidate: $RELEASE_SHA"

# 三平台静态门禁 + clippy + 单测（跑在发布提交上）
gh workflow run ci.yml --ref "$RELEASE_BRANCH"

# 真实组装 + 打包 + 冒烟：两条通道都要跑（默认只跑 next，别只跑一次就以为验完）
gh workflow run smoke.yml --ref "$RELEASE_BRANCH" -f scope=full -f dsh_target=next
gh workflow run smoke.yml --ref "$RELEASE_BRANCH" -f scope=full -f dsh_target=alpha

# 记录三个 run 的 id，并逐个核对 headSha 必须等于 $RELEASE_SHA
gh run list --branch "$RELEASE_BRANCH" --json databaseId,headSha,workflowName,conclusion
gh run view <run-id> --json headSha --jq .headSha
```

三个都绿、**每个 run 的 `headSha` 都等于 `$RELEASE_SHA`**，才继续（只按分支名看绿不够：
rebase 后复用同名分支会留下旧提交的绿灯）。

> ⚠️ **必须点开每次 smoke 的 Linux GUI smoke 步骤单独确认结果**：该步骤是
> `continue-on-error`，Linux 启动失败时整个 run 仍可能显示绿色。按
> [`docs/release-runbook.md`](../release-runbook.md) 的发布检查单记录实际结论；失败即停。

## 4. 打 tag 并推送（禁 `--follow-tags`）

确认 `main` 自你拉取后没有前进；把发布提交快进到 `main`，再推 tag：

```bash
set -euo pipefail                    # 任何一步失败立即停：main push 失败不得继续打 tag

git fetch origin main
git merge-base --is-ancestor origin/main HEAD \
  || { echo "main 已前进，先 rebase 发布提交再重跑第 3 步"; exit 1; }

git push origin "HEAD:refs/heads/main"   # 失败则整块中止（含分支保护拒绝）
git tag "v<版本>" "HEAD"                 # 只打本地 tag，且固定到已核验的提交
git push origin "v<版本>"                # tag 必须加引号；tag 推送即触发 release.yml
```

> 若 `git push origin main` 被拒（分支保护/非快进），**立刻停**：不要继续执行 tag 命令。
> 改走下面的 PR 路径，或 rebase 后从第 3 步重跑（旧 `$RELEASE_SHA` 作废）。

> 若分支保护禁止直推 `main`：把 `$RELEASE_BRANCH` 开成 PR，合并后**必须先把本地 HEAD 切到合并提交**
> 再重跑第 3 步（否则 dispatch 的 ref 仍是旧提交，验证的不是要发的那一版），最后对同一合并提交打 tag：
>
> ```bash
> set -euo pipefail
> git fetch origin main
> git checkout main && git pull --ff-only          # HEAD 现在 = 合并提交
> RELEASE_SHA=$(git rev-parse HEAD)
> # 以 main 为 ref 重跑 ci + 两条 smoke；每次 run 都要核对 headSha 等于 $RELEASE_SHA
> gh run view <run-id> --json headSha --jq .headSha
> git tag "v<版本>" "$RELEASE_SHA"                 # tag 指向同一个提交
> git push origin "v<版本>"
> ```
>
> 验收：三次运行的 `headSha`、tag 指向的提交、本地 `HEAD` 三者必须是同一个 SHA。

⛔ **不要用 `git push --follow-tags`**（D5 定案）：它会把本机所有「远端没有的」注释 tag 一起推上去，
可能凭空再造旧版本 Release。若历史上删过远端 tag，先本机 `git tag -d <tag>` 再推。
发布后用 `git push origin --delete "$RELEASE_BRANCH"` 清掉临时分支。

## 5. 发布后回读（唯一可信的成功判据）

```bash
TAG="v<版本>"
node scripts/verify-release-assets.mjs --check-release "$TAG"
# 期望：✅ Release <tag> 的资产清单完整（13 项）；13 = 9 安装包 + latest.json + 3 便携版
```

> 不要写成 `npm run gate -- release-assets -- --check-release "$TAG"`：`scripts/gates.mjs`
> 会把任何不认识的 `--` 参数当用法错误拒掉（不会把 `--check-release` 透传给脚本），
> 直接调上面这条 `node ...`。

**这一步不可省：客户端更新读的是滚动端点，不是带版本号的 Release。** 资产齐全但
`updater-channel` job 失败时，版本 Release 仍可能通过上面检查，而所有已安装客户端继续看到旧版：

```bash
CHANNEL=$([ "$DSH_TARGET" = alpha ] && echo alpha || echo rc)   # next → rc，alpha → alpha
EXPECTED="<版本>"
curl -fsSL "https://github.com/wang-yi-bit64/dsh-desktop/releases/download/updater-$CHANNEL/latest.json" \
  | EXPECTED="$EXPECTED" CHANNEL="$CHANNEL" node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s), want=process.env.EXPECTED;
  if(j.version!==want){console.error(`滚动端点 version=${j.version} != ${want}`);process.exit(1)}
  // 逐平台核对：每个平台的 url 都必须指向本版本 tag（/download/v<version>/），
  // 避免「一个平台指新版、另一个仍指旧版」被 s.includes 的一次命中蒙混过关。
  const plats=j.platforms||{}, keys=Object.keys(plats);
  if(keys.length===0){console.error("滚动端点 platforms 为空");process.exit(1)}
  // 不仅要「列出的平台都对」，还要「必需平台都在」——否则只剩单个平台的清单也会蒙混过关。
  const REQUIRED=["darwin-aarch64","windows-x86_64","linux-x86_64"];
  const missing=REQUIRED.filter((k)=>!keys.includes(k));
  if(missing.length){console.error(`滚动端点缺少必需平台：${missing.join(", ")}（实际：${keys.join(", ")}）`);process.exit(1)}
  const bad=[];
  for(const k of keys){
    const url=(plats[k]&&plats[k].url)||"";
    if(!url.includes("/download/v"+want+"/")) bad.push(`${k} -> ${url||"(无 url)"}`);
  }
  if(bad.length){console.error(`以下平台的 URL 未指向本版本 v${want}：\n${bad.join("\n")}`);process.exit(1)}
  console.log(`✅ 滚动端点 updater-${process.env.CHANNEL} = ${j.version}，必需平台齐全，全部 ${keys.length} 个平台 URL 均指向 v${want}`)
})'
```

再按 [`docs/version-policy.md`](../version-policy.md) §5.3 逐条核：

- 资产数 = 13，且**无 0 字节**文件（`.sha256` 约 100 B 正常）；
- `latest.json` 的 `version == 新版本` 且 `url` 里的 `tag == 新 tag`；
- **`latest.json` 里的 `url` 回读 HTTP 200**（合成本仓段含 `+`，编码错会 404）；
- `prerelease` 与通道一致（带预发布段 ⇔ `prerelease=true`），`draft` 恒为 `false`。

> ⚠️ 合成本仓段含 `+` 且安装包文件名本身也含 `+`；下游若按表单编码处理会把 `+` 变空格 ⇒ 404。
> 这不是理论：见 version-policy §5.3 的 URL 断言。

## 常见失败

| 现象 | 原因 | 处理 |
|------|------|------|
| release job 构建前报 `TAURI_SIGNING_PRIVATE_KEY is not set` | secret 缺失 | 补 secret 后重跑 |
| `verify-signing-key-backup` 报 `private-missing` | 只有 `.pub`，私钥本体没了 | 从离线 `.key` 备份恢复到 `~/.tauri/dsh-desktop.key` 并重跑 |
| 资产缺 `latest.json` | 手工上传时漏了 | 重新用 workflow 出包，或补传 `latest.json` |
| 资产数少了便携版 3 项 | `portable` job（Windows 独占）失败且**静默** | 打开该 job 日志修 Windows 构建后重跑 |
| `url` 回读 404 | `+` 编码问题 | 按 version-policy §5.3 修 `updater-manifest` 的 URL 生成 |
