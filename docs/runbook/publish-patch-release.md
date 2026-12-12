# 发布一个 patch 版本

> 目标：一个**没参与过本仓开发**的人，按本页从干净的 `main` 走到「Release 已发布且回读通过」。
> 权威细则：[`docs/release-runbook.md`](../release-runbook.md) §8.5 · [`docs/version-policy.md`](../version-policy.md) §5。
> 本页只覆盖 patch（`fix`/`perf`）路径；跨上游版本的升级另见 [upgrade-upstream.md](upgrade-upstream.md)。

## 0. 前置自检（缺一项就停）

```bash
git checkout main && git pull --ff-only
git status --porcelain          # 必须为空（干净工作树）
node scripts/verify-signing-key-backup.mjs   # 必须「三方一致」（仅公钥比对，见下）
```

> ⚠️ 上面的脚本**只比对公钥材料**，不证明私钥存在、可读或能签名。发布机还必须另做一次
> 私钥「签名 → 验签」恢复测试：用主私钥与备份私钥各签一个一次性测试文件，并都用配置里的公钥验过，
> 且不得把私钥内容打印到日志里。两份都通过才算备份可用。

确认 GitHub secret `TAURI_SIGNING_PRIVATE_KEY` 仍在（仓库 Settings → Secrets）。没有它，
release workflow 会在构建前报 `::error::` 退出，但你会在白等一轮之后才发现，所以先看一眼。

## 1. 发布前门禁 + 两轮人工验证

日常提交不触发 CI，Release 的 preflight 只跑静态门禁、看不见运行时行为。所以打 tag 前必须手动补齐：

```bash
npm run gate -- --tier=release     # 静态门禁（秒级）

# 三平台静态门禁 + clippy + 单测
gh workflow run ci.yml --ref main

# 真实组装 + 打包 + 冒烟：两条通道都要跑（默认只跑 next，别只跑一次就以为验完）
gh workflow run smoke.yml --ref main -f scope=full -f dsh_target=next
gh workflow run smoke.yml --ref main -f scope=full -f dsh_target=alpha

gh run watch    # 三个都绿，且都跑在「将要打 tag 的那个提交」上，才继续
```

## 2. 派生版本号（不手填）

桌面版本号是**合成号**（ADR-061）：`<上游精确版本>.<n>[+<w>]`，`n` 由台账
`harness-locks/dsh-releases.json` 推出，**不允许手填**。先只读核算：

```bash
node scripts/sync-upstream-release.mjs --plan      # 默认只读，不落盘；核对要写出的 n / w
```

若 `release-manifest.json` 缺失或 `releaseType`/`breaking`/`n`/`w` 与核算不符，按提示补齐后重跑。
`--plan` 全绿后再真写：

```bash
node scripts/sync-upstream-release.mjs --apply     # 快照 → 改 → 跑守卫 → 失败自动回滚
```

> `--apply` 在**上游锚点前进**时会显式拒绝——那属于上游升级，先走 [upgrade-upstream.md](upgrade-upstream.md)。

## 3. 原子发布提交 + 本地 tag

一个提交里同时落：`package.json` + `Cargo.toml` + `Cargo.lock` + `CHANGELOG.md`，
以及 `harness-locks/dsh-releases.json` 台账（本次分配的 `n`/`w` 记在这里）；若 §2 改过 `release-manifest.json` 也一并加入。
分两个提交会让 tag 指向「有版本号、没变更日志」的那个提交，CHANGELOG 从此永久滞后一版；
漏掉台账则远端没有这次分配记录，下一次发布会算出同一个序号。

```bash
npm run changelog:write            # 重新生成 CHANGELOG 对应段落
git add package.json Cargo.toml Cargo.lock CHANGELOG.md harness-locks/dsh-releases.json
# 若 release-manifest.json 有改动，再加：git add release-manifest.json
git diff --cached --stat           # 核对：必须包含台账 harness-locks/dsh-releases.json 中本次版本的条目
git commit -m "chore(release): v<版本>"
git tag "v<版本>"                   # 只打本地 tag；推送与否是人按下发布键的动作
```

## 4. 两步推送（禁 `--follow-tags`）

```bash
git push origin main:main
git push origin "v<版本>"           # tag 必须加引号；tag 推送即触发 release.yml
```

⛔ **不要用 `git push --follow-tags`**（D5 定案）：它会把本机所有「远端没有的」注释 tag 一起推上去，
可能凭空再造旧版本 Release。若历史上删过远端 tag，先本机 `git tag -d <tag>` 再推。

## 5. 发布后回读（唯一可信的成功判据）

```bash
TAG="v<版本>"
npm run gate -- release-assets -- --check-release "$TAG"
# 期望：✅ Release 资产清单完整（13 项 = 9 安装包 + latest.json + 3 便携版）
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
| 资产缺 `latest.json` | 手工上传时漏了 | 重新用 workflow 出包，或补传 `latest.json` |
| 资产数少了便携版 3 项 | `portable` job（Windows 独占）失败且**静默** | 打开该 job 日志修 Windows 构建后重跑 |
| `url` 回读 404 | `+` 编码问题 | 按 version-policy §5.3 修 `updater-manifest` 的 URL 生成 |
