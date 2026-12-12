# 轮换 / 恢复更新签名密钥

> 🔴 **这是不可逆、用户可见的操作。** 动手前先把本页读完。
>
> 本项目**只用一对 minisign 密钥**做更新完整性校验，**不接** OS 代码签名/公证
> （[ADR-046](../adr/046-no-code-signing.md)），也**不做**「双公钥同时验证」的过渡机制。
> 公钥被编译进**每一个已发布的二进制**；已安装的客户端只会用**它自带的那个公钥**验签。

## 先分清两种情况

| 情况 | 旧私钥还在吗 | 能否让老用户平滑升级 |
|------|---------------|------------------------|
| **密钥泄露 / 需要换新**（旧私钥仍在你手上） | 在 | **能**，走下面的「桥接发布」 |
| **私钥彻底丢失**（磁盘坏、误删、从未备份） | 不在 | **不能**。老用户只能手动重装新公钥的安装包 |

> README「Auto-update and the signing key」原文就写明：私钥丢失对现有用户是**不可恢复**的。
> 所以第一道防线不是轮换，而是备份；轮换前先跑 `node scripts/verify-signing-key-backup.mjs`。

## A. 情况一：有旧私钥，做桥接轮换

思路：**用旧密钥签一个「携带新公钥」的桥接版本**发给老用户；老用户装上桥接版后，其内置公钥
变成新的，之后的更新就能用新密钥签。整个过程仍然只有一对「当前有效」密钥，不违反 ADR-046。

1. **备份旧密钥**（别急着删）：

   ```bash
   cp ~/.tauri/dsh-desktop.key      ~/.tauri/backup/dsh-desktop.key.$(date +%Y%m%d%H%M%S)
   cp ~/.tauri/dsh-desktop.key.pub  ~/.tauri/backup/dsh-desktop.key.$(date +%Y%m%d%H%M%S).pub
   ```

2. **生成新密钥对**（无口令，与 CI secret 用法一致）：

   ```bash
   npm run tauri -- signer generate -w ~/.tauri/dsh-desktop-new.key
   # 记下打印出的 Public key（base64），或稍后用：base64 -w0 ~/.tauri/dsh-desktop-new.key.pub
   ```

3. **桥接版本**：把 `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` 改成**新公钥**，
   但**先用旧私钥签名**构建这一版并发布（这是唯一一次「配置里是新公钥、签名用旧私钥」的版本）。
   老客户端用旧公钥验签 → 通过 → 装上后内置公钥变成新的。

   > ⚠️ 这一版的签名必须用旧私钥，否则老客户端会拒绝安装，桥就断了。

4. **切换正式密钥**：桥接版发布并确认老用户可升级后，把 CI secret
   `TAURI_SIGNING_PRIVATE_KEY` 换成新私钥内容，之后所有版本都用新私钥签。

5. **回读验证**：按 [publish-patch-release.md](publish-patch-release.md) §5 核对桥接版与后续版本。

## B. 情况二：私钥已丢失（无桥可走）

1. 生成新密钥对（同上第 2 步），更新 `tauri.conf.json` 的 `pubkey` 与 CI secret。
2. 接受现实：**老用户无法通过自动更新拿到这一版**，因为他们的客户端只认旧公钥。
3. 发布一个**明显标注「需手动重装」**的版本：在 Release 正文写清原因、给各平台安装包直链、
   提醒用户卸载旧版后重装（或覆盖安装）。这是唯一能让他们回到更新通道的方式。
4. 事后复盘：把「为什么没有可用备份」写进 `docs/incidents/`，并确认备份流程已修复。

## 轮换后必须做的事

```bash
node scripts/verify-signing-key-backup.mjs     # 配置公钥 ↔ 新主 .pub ↔ 新备份 三方一致
npm run gate -- --tier=release                  # 静态门禁
```

并在下一次发布时确认 `latest.json` 的签名能被**新公钥**验证（桥接版则要确认能被**旧公钥**验证）。

## 不要做的事

- ❌ 不要为了「平滑」而在 updater 里同时信任两把公钥——ADR-046 已明确否决该机制。
- ❌ 不要把私钥或 `.key` 文件提交进仓库；`~/.tauri/` 永远在库外。
- ❌ 不要在未备份旧密钥的情况下先删旧密钥。
