# 运维 Runbook（bus-factor 手册）

> **目的**：把「只有当前维护者脑子里才有」的几个高风险运维动作写成**第二个人照着能做完**的步骤。
> 这不是把 `docs/release-runbook.md` 抄一遍——那是一本很长的参考书；这里只收**必须由人一步步执行**、
> 且做错会有用户可见后果的四件事。
>
> **权威顺序**：发布/版本细则以 [`docs/release-runbook.md`](../release-runbook.md) 与
> [`docs/version-policy.md`](../version-policy.md) 为准；本目录与之冲突时以那两份为准，并应尽快修正本目录。

| 场景 | 文档 |
|------|------|
| 发布一个 patch 版本（含派生版本号、打 tag、发布后回读） | [publish-patch-release.md](publish-patch-release.md) |
| 轮换 / 恢复更新签名密钥（**不可逆、慎用**） | [rotate-signing-key.md](rotate-signing-key.md) |
| 升级绑定的上游 DSH 版本（补丁重算、台账推进） | [upgrade-upstream.md](upgrade-upstream.md) |
| 更新源故障演练（`latest.json` 缺失 / 端点不可达） | [update-source-failure-drill.md](update-source-failure-drill.md) |

## 共用的前置

- **仓库权限**：能推 `main`、能 dispatch GitHub Actions、能读/写 GitHub Release。
- **签名私钥**：在发布机上，`~/.tauri/dsh-desktop.key` 存在且有离线备份。开工前先自检：

  ```bash
  node scripts/verify-signing-key-backup.mjs
  # 期望：✅ 配置公钥 ↔ 主私钥/.pub ↔ 备份私钥/.pub 全部一致（静态一致性）
  # （只备份 .pub 不够：K3/K5 会核对 .key 本体的 key id，私钥被删/换会直接判红）
  ```

  ⚠️ 该脚本**只做静态一致性检查**（key id 相同 ≠ 私钥一定可解密/可签名）。发布前还须按
  [rotate-signing-key.md](rotate-signing-key.md) §C 做一次**恢复演练**：用备份私钥签一个
  一次性文件、再用配置公钥验签。

- **CI secret**：`wang-yi-bit64/dsh-desktop` 仓库已配置 `TAURI_SIGNING_PRIVATE_KEY`（无口令）。
  缺它时 release workflow 会在**昂贵构建之前**以 `::error::` 早退。
- **工具链**：Rust（`>= 1.90`）、Node（`>= 24.23.0 <25`）。

## 一条不变的纪律

**「发布成功」的唯一判据是资产清单回读**，不是「Release 页面存在」——`tauri-action` 会在构建半途
就把 Release 建出来并公开。每次发布后都要跑：

```bash
node scripts/verify-release-assets.mjs --check-release "v<版本>"
```

> 不要用 `npm run gate -- release-assets -- --check-release …`：`scripts/gates.mjs` 会把不认识的
> `--` 参数当用法错误拒掉，`--check-release` 透不进去。直接调上面的 `node …`。
> 还要抓对应**滚动端点** `releases/download/updater-<rc|alpha>/latest.json`，确认 `version`
> 与安装包 URL 指向本版——已安装客户端读的是它，不是带版本号的 Release。

细节见 [publish-patch-release.md](publish-patch-release.md) 的「发布后回读」。

## 凭证续期日历（单人 bus factor 的第二道防线）

仓里有两类**会过期**的凭证，失效时不会编译报错，只会让某条自动化静默停摆或变红。给自己设日历提醒：

| 凭证 | 用途 | 失效表现 | 续期 |
|------|------|----------|------|
| GitHub secret `DSH_REPO_ADMIN_TOKEN`（fine-grained PAT，`Administration: Read`） | `drift.yml` 每日核对 Dependabot security updates 开关 | drift 的 `dependabot security updates switch` job 在 `Require PAT secret` 步或脚本 401 处变红（自 2026-11-08 起持续）| 在 GitHub 重新生成 PAT 并更新仓库 secret；步骤见 [`docs/commands.md`](../commands.md) §20j。**不得**改回 `GITHUB_TOKEN` 假绿——那会让检查悄悄停摆 |
| GitHub secret `TAURI_SIGNING_PRIVATE_KEY`（minisign 私钥，无口令） | 给更新产物签名 | release workflow 在构建前 `::error::` 早退 | 见 [rotate-signing-key.md](rotate-signing-key.md)；轮换前先跑 `node scripts/verify-signing-key-backup.mjs` |

> 建议：PAT 到期前 2 周设提醒。到期不是灾难，但「每日红成了常态」会让真漂移被淹没（破窗效应）。

