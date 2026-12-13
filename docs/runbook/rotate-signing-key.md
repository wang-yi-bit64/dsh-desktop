# 轮换 / 恢复更新签名密钥

> 🔴 **这是不可逆、用户可见的操作。** 动手前先把本页读完。
>
> 本项目**只用一对 minisign 密钥**做更新完整性校验，**不接** OS 代码签名/公证
> （[ADR-046](../adr/046-no-code-signing.md)），也**不做**「双公钥同时验证」的过渡机制。
> 公钥被编译进**每一个已发布的二进制**；已安装的客户端只会用**它自带的那个公钥**验签。

## 先分清两种情况

| 情况 | 旧私钥还在吗 | 能否让老用户平滑升级 |
|------|---------------|------------------------|
| **密钥泄露 / 需要换新**（旧私钥仍在你手上） | 在 | **大多能**，走下面的「桥接发布」；但仅限在窗口内装上桥接版的客户端，长期离线的需手动安装桥接版/新版 |
| **私钥彻底丢失**（磁盘坏、误删、从未备份） | 不在 | **不能**。老用户只能手动重装新公钥的安装包 |

> README「Auto-update and the signing key」原文就写明：私钥丢失对现有用户是**不可恢复**的。
> 所以第一道防线不是轮换，而是备份；轮换前先跑 `node scripts/verify-signing-key-backup.mjs`。

## A. 情况一：有旧私钥，做桥接轮换

思路：**用旧密钥签一个「携带新公钥」的桥接版本**发给老用户；老用户装上桥接版后，其内置公钥
变成新的，之后的更新就能用新密钥签。整个过程仍然只有一对「当前有效」密钥，不违反 ADR-046。

> ⏳ **桥接是有窗口期的，且要覆盖所有通道。** 桥接版必须在 `next`（稳定线）**和** `alpha`
> 两条通道都发过、并各自保持在通道最新位置足够久（建议至少一个发版周期 / 观察期内无老客户端
> 报「签名失败」），才能认为**在线用户**已完成迁移——观察期无法证明长期离线的客户端也装上了
> 桥接版，它们同属下面的「错过窗口」情形。只发一条通道，另一条通道的老客户端会在你切到
> 新私钥后直接断更——它们没机会装上带新公钥的桥接版。
>
> 每通道的 `latest.json` 只指向**该通道最新版**：一旦发出第一个新私钥签名的版本，滚动清单就
> 不再提供旧私钥签名的桥接包。因此**错过窗口（长期离线/未启动）的客户端拿不到自动更新**，
> 只能手动安装桥接版或后续新版。Release 正文要给出各平台直链，并写明这条手动路径。
> 若本次是**密钥泄露**而非正常轮换，**不要**为了等老客户端而延长窗口或重发旧键签名包。

1. **备份旧密钥**（别急着删，切到新密钥前它仍要用来签桥接版）：

   ```bash
   TS=$(date +%Y%m%d%H%M%S)
   cp ~/.tauri/dsh-desktop.key      ~/.tauri/backup/dsh-desktop.key.$TS
   cp ~/.tauri/dsh-desktop.key.pub  ~/.tauri/backup/dsh-desktop.key.$TS.pub
   ```

2. **生成新密钥对**（无口令，与 CI secret 用法一致）：

   ```bash
   npm run tauri -- signer generate -w ~/.tauri/dsh-desktop-new.key
   # 公钥直接读生成的文件：cat ~/.tauri/dsh-desktop-new.key.pub
   # 该文件内容就是 tauri.conf 的 pubkey 值（Tauri 已存为 base64），不要再 base64 一次
   ```

3. **桥接版本（每通道各一个 tag）**：把 `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`
   改成**新公钥**，但**先用旧私钥签名**构建。
   > 一个 release tag 只能落一条通道，所以 `rc`（`DSH_TARGET=next`）与 `alpha` 要**各出一个
   > 桥接版本/tag**，按 [publish-patch-release.md](publish-patch-release.md) 的派生/打 tag 流程各走一遍。
   两个桥接版本都用旧私钥签、配置里都是新公钥。这是唯一「配置新公钥、签名旧私钥」的版本。
   老客户端用旧公钥验签 → 通过 → 装上后内置公钥变成新的。

   > ⚠️ 这一版的签名必须用旧私钥，否则老客户端会拒绝安装，桥就断了。
   > ⚠️ 此时若跑 `verify-signing-key-backup` 会（正确地）报 `private-mismatch`：配置是新公钥、
   > 主私钥还是旧的。这是桥接窗口的**预期状态**，不是配置坏了——按第 4–7 步收口。

4. **验证桥接（必须在换 CI secret 之前）**：两个桥接 tag 都发布后，逐个通道读**滚动端点**
   `releases/download/updater-<rc|alpha>/latest.json`，确认里面引用的安装包签名能被**旧公钥**
   验证；或在一个仍用旧公钥的客户端上各完成一次桥接安装。**任一通道验不过就停**，不要进入
   第 5 步——一旦换了 secret，错误签名的桥接版会被下一个版本覆盖，该通道老用户就再也装不上。

5. **切到新密钥并晋升到规范路径**：两条通道桥接验证通过、且过了观察窗口后：

   ```bash
   # 5a. 把新私钥晋升为规范路径（旧的已在第 1 步备份）
   mv ~/.tauri/dsh-desktop-new.key      ~/.tauri/dsh-desktop.key
   cp ~/.tauri/dsh-desktop-new.key.pub  ~/.tauri/dsh-desktop.key.pub

   # 5b. 给新私钥做离线备份（.key 与 .pub 都要，checker 的 K5 要求有 .key 副本）
   TS=$(date +%Y%m%d%H%M%S)
   cp ~/.tauri/dsh-desktop.key      ~/.tauri/backup/dsh-desktop.key.$TS
   cp ~/.tauri/dsh-desktop.key.pub  ~/.tauri/backup/dsh-desktop.key.$TS.pub
   ```

   然后把 CI secret `TAURI_SIGNING_PRIVATE_KEY` 换成**新私钥内容**，之后所有版本都用新私钥签。
   旧私钥不要立刻删，留到观察期确认无回滚需求后再处置。

6. **后续版本回读**：按 [publish-patch-release.md](publish-patch-release.md) §5 核对**切换后**的
   版本：其签名能被**新公钥**验证。桥接版本身仍应能被旧公钥验证（第 4 步已验）。两条通道各验一份。

7. **收口自检**：

   ```bash
   node scripts/verify-signing-key-backup.mjs
   # 切到新密钥后必须重新变绿：配置公钥 ↔ 新主私钥/.pub ↔ 新备份私钥/.pub 全一致
   # （静态一致性，不证明可签名；恢复演练见 §C）
   ```


## B. 情况二：私钥已丢失（无桥可走）

1. 生成新密钥对（同上第 2 步）。
2. **把新私钥晋升为规范路径并做离线备份**（两种轮换路径都不能省）：
   ```bash
   mv ~/.tauri/dsh-desktop-new.key      ~/.tauri/dsh-desktop.key
   cp ~/.tauri/dsh-desktop-new.key.pub  ~/.tauri/dsh-desktop.key.pub
   TS=$(date +%Y%m%d%H%M%S)
   cp ~/.tauri/dsh-desktop.key      ~/.tauri/backup/dsh-desktop.key.$TS
   cp ~/.tauri/dsh-desktop.key.pub  ~/.tauri/backup/dsh-desktop.key.$TS.pub
   ```
3. 更新 `tauri.conf.json` 的 `pubkey` 与 CI secret `TAURI_SIGNING_PRIVATE_KEY`，并跑
   `node scripts/verify-signing-key-backup.mjs` + §C 恢复演练确认可用。
4. 接受现实：**老用户无法通过自动更新拿到这一版**，因为他们的客户端只认旧公钥。
5. 发布一个**明显标注「需手动重装」**的版本：在 Release 正文写清原因、给各平台安装包直链、
   提醒用户卸载旧版后重装（或覆盖安装）。这是唯一能让他们回到更新通道的方式。
6. 事后复盘：把「为什么没有可用备份」写进 `docs/incidents/`，并确认备份流程已修复。

## C. 备份恢复演练（建议每季度 / 每次轮换前）

`verify-signing-key-backup.mjs` 只做**静态一致性**检查：key id 一致只说明静态上私钥与公钥
指向同一密钥，**但证明不了**备份私钥能解密、能签出被该公钥验证的签名。用一份**离线副本**在
临时目录签一个一次性文件，再用配置公钥验签——这才是「备份真能救场」的可证伪判据。

> ⚠️ **Tauri CLI 的磁盘格式是「外层再包一层 base64」**：`signer generate` 写出的 `.pub`/`.key`
> 都是 minisign 文档的 base64；`signer sign` 写出的 `.sig` 同样是 minisign 签名的 base64。
> 所以：私钥直接喂给 `signer sign -f`（它自己会解码），但**验签公钥与 `.sig` 必须先解码**，
> 否则 `awk 'NR==2'` 取不到公钥行、`minisign -Vm` 也解析不了 `.sig`。下面用 node 解码，跨平台一致。

```bash
# 1) 只读复制一份备份私钥（绝不改动备份本体）。备份 .key 是 base64 包装的 minisign 文档，
#    `signer sign -f` 会自行解码，可直接使用
BK=$(ls -t ~/.tauri/backup/dsh-desktop.key.* | grep -v '\.pub$' | head -1)
TMP=$(mktemp -d)
echo "restore-drill $(date -u +%FT%TZ)" > "$TMP/fixture.bin"

# 2) 用备份私钥签名（无口令密钥；若提示口令直接回车）
#    产出 $TMP/fixture.bin.sig，其内容为 base64 包装的 minisign 签名
npm run tauri -- signer sign -f "$BK" "$TMP/fixture.bin"

# 3) 验签公钥取自配置（唯一权威），解码一次取出 minisign 公钥材料行
PUBLINE=$(node -e 'const c=require("./src-tauri/tauri.conf.json");const d=Buffer.from(c.plugins.updater.pubkey,"base64").toString("utf8");const l=d.split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!s.startsWith("untrusted comment:")&&!s.startsWith("#"));process.stdout.write(l||"")')

# 4) .sig 也是 base64 包装：先解码成裸 minisign 签名，再交给 minisign 独立验签
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[2],Buffer.from(fs.readFileSync(process.argv[1],"utf8").trim(),"base64"))' "$TMP/fixture.bin.sig" "$TMP/fixture.bin.minisig"
minisign -Vm "$TMP/fixture.bin" -x "$TMP/fixture.bin.minisig" -P "$PUBLINE"

# 5) 清理
rm -rf "$TMP"
```

- 验签通过（`Signature and comment signature verified`）⇒ 恢复链可用。
- 失败 ⇒ **备份不可用**：立刻重新备份并排查。这正是演练要提前暴露的故障。
- 本机若没有 `minisign`，先安装它；`tauri signer sign` 负责签，`minisign` 负责独立验签，
  两者用的都是 minisign 格式。

## 轮换后必须做的事

```bash
node scripts/verify-signing-key-backup.mjs     # 静态一致性：配置公钥 ↔ 主私钥/.pub ↔ 备份私钥/.pub（K3/K5 核对 key id）
# 然后按 §C 做一次恢复演练（tauri signer sign + minisign 验签），确认备份真能签名
npm run gate -- --tier=release                  # 静态门禁
```

并在下一次发布时确认 `latest.json` 的签名能被**新公钥**验证（桥接版则要确认能被**旧公钥**验证）。

## 不要做的事

- ❌ 不要为了「平滑」而在 updater 里同时信任两把公钥——ADR-046 已明确否决该机制。
- ❌ 不要把私钥或 `.key` 文件提交进仓库；`~/.tauri/` 永远在库外。
- ❌ 不要在未备份旧密钥的情况下先删旧密钥。
