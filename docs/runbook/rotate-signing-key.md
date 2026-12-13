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

   > ⚠️ **`src-tauri/tauri.conf.json` 的新公钥改动必须进两个桥接 tag 的提交**：
   > [publish-patch-release.md](publish-patch-release.md) §2 的原子提交只 `git add` 版本/台账/清单
   > （`package.json`/`Cargo.toml`/`Cargo.lock`/`CHANGELOG.md`/`harness-locks/…`/`release-manifest.json`），
   > **不含 `src-tauri/tauri.conf.json`**。照着做会把新公钥漏在提交外，桥接 tag 里的二进制仍是**旧公钥**——
   > 老客户端升级后内置公钥没变，切到新私钥的下一个版本就会被它拒绝。所以每个桥接版本都要显式
   > `git add src-tauri/tauri.conf.json` 一并提交，并在打 tag 后逐个 tag 核验：
   > `git show v<桥接版本>:src-tauri/tauri.conf.json | grep -A2 '"pubkey"'` 必须已是新公钥。

   > ⚠️ 这一版的签名必须用旧私钥，否则老客户端会拒绝安装，桥就断了。
   > ⚠️ **桥接窗口的受控例外**：此时 `src-tauri/tauri.conf.json` 是新公钥、主私钥/备份私钥仍是旧的，
   > 所以 `verify-signing-key-backup.mjs` 会（正确地）在 **`*-mismatch` 这类「配置公钥 ↔ 旧密钥」比对**
   > 上判红——这正是 [publish-patch-release.md](publish-patch-release.md) §0 前置自检会拦下的那类。这是桥接
   > 窗口的**预期状态**（不是配置坏了）：**仅此一类 mismatch 允许在桥接期放行**，绝不可为了让它变绿而把
   > 公钥回退成旧值。但**仍必须**验证旧私钥本身可用：旧私钥本体在场（不报 `private-missing`）、旧私钥的
   > 离线 `.key` 备份在场（不报 `no-backup-private`），并按 §C 用**旧公钥**做一次签名/验签，确认还能签
   > 出老客户端认的桥接签名。

4. **验证桥接（必须在换 CI secret 之前）**：两个桥接 tag 都发布后，逐个通道读**滚动端点**
   `releases/download/updater-<rc|alpha>/latest.json`，确认里面引用的安装包签名能被**旧公钥**
   验证；或在一个仍用旧公钥的客户端上各完成一次桥接安装。**任一通道验不过就停**，不要进入
   第 5 步——一旦换了 secret，错误签名的桥接版会被下一个版本覆盖，该通道老用户就再也装不上。

5. **切到新密钥并晋升到规范路径**：两条通道桥接验证通过、且过了观察窗口后：

   ```bash
   # 5a. 把新私钥晋升为规范路径（旧的已在第 1 步备份）
   mv ~/.tauri/dsh-desktop-new.key      ~/.tauri/dsh-desktop.key
   cp ~/.tauri/dsh-desktop-new.key.pub  ~/.tauri/dsh-desktop.key.pub

   # 5b. 给新私钥做本机备份（.key 与 .pub 都要，checker 的 K5 要求有 .key 副本）
   TS=$(date +%Y%m%d%H%M%S)
   cp ~/.tauri/dsh-desktop.key      ~/.tauri/backup/dsh-desktop.key.$TS
   cp ~/.tauri/dsh-desktop.key.pub  ~/.tauri/backup/dsh-desktop.key.$TS.pub

   # 5c. 复制到**独立介质**（离线/可移动 U 盘，或密码管理器里另存一份）
   #     `~/.tauri/backup/` 仍在同一块盘上：整盘丢失时主私钥与 backup 会一起没。
   OFFLINE=<挂载到独立介质的路径；或先导出到密码管理器>
   cp ~/.tauri/dsh-desktop.key      "$OFFLINE/dsh-desktop.key.$TS"
   cp ~/.tauri/dsh-desktop.key.pub  "$OFFLINE/dsh-desktop.key.$TS.pub"
   # 然后**从该独立副本**按 §C 做一次恢复演练（拷进临时目录签名、用新公钥即 $PRIMARY.pub 验签），
   # 证明这份离线副本真能救场——只落在同一块盘上的 backup/ 不算「有独立备份」。
   ```

   然后把 CI secret `TAURI_SIGNING_PRIVATE_KEY` 换成**新私钥内容**，之后所有版本都用新私钥签。
   旧私钥不要立刻删，留到观察期确认无回滚需求后再处置。

6. **后续版本回读**：按 [publish-patch-release.md](publish-patch-release.md) §5 核对**切换后**的
   版本（资产/版本号/URL 齐全）。但 §5 **不检查产物究竟由哪把私钥签的**——若 CI secret 仍是旧私钥，
   §5 照样全绿，而桥接后的客户端会拒绝更新。所以还要**逐通道**下载当前版本产物及其 `.sig`，用
   **新公钥**验签（rc 与 alpha 各跑一遍）：

   ```bash
   # 用新公钥做逐通道验签（先 CHANNEL=rc，再改 alpha 各跑一遍）
   CHANNEL=rc
   VER=$(curl -fsSL "https://github.com/wang-yi-bit64/dsh-desktop/releases/download/updater-$CHANNEL/latest.json" \
     | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).version))')
   TAG="v$VER"; DIR=$(mktemp -d)
   gh release download "$TAG" --repo wang-yi-bit64/dsh-desktop --dir "$DIR" --pattern 'DSH.Desktop_*'
   # 新公钥材料行：从配置公钥解码取出 minisign 公钥行（同 §C 第 3 步）
   PUBLINE=$(node -e 'const c=require("./src-tauri/tauri.conf.json");const d=Buffer.from(c.plugins.updater.pubkey,"base64").toString("utf8");const l=d.split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!s.startsWith("untrusted comment:")&&!s.startsWith("#"));process.stdout.write(l||"")')
   for sig in "$DIR"/*.sig; do
     art="${sig%.sig}"
     # .sig 是 base64 包装：先解成裸 minisign 签名再验（同 §C 第 4 步）
     node -e 'const fs=require("fs");fs.writeFileSync(process.argv[2],Buffer.from(fs.readFileSync(process.argv[1],"utf8").trim(),"base64"))' "$sig" "$sig.minisig"
     minisign -Vm "$art" -x "$sig.minisig" -P "$PUBLINE" \
       || { echo "❌ $CHANNEL ($TAG) 的 $(basename "$art") 未通过**新公钥**验签——CI secret 可能仍是旧私钥"; exit 1; }
   done
   echo "✅ $CHANNEL ($TAG)：全部 .sig 均被新公钥验证"
   rm -rf "$DIR"
   ```

   桥接版本身仍应能被旧公钥验证（第 4 步已验）。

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
   # 再存一份到**独立介质**（离线/可移动 U 盘或密码管理器），并**从该副本**按 §C 演练恢复；
   # 同一块盘上的 backup/ 会随磁盘一起丢，正是「情况二」发生的根因
   OFFLINE=<独立介质路径>
   cp ~/.tauri/dsh-desktop.key      "$OFFLINE/dsh-desktop.key.$TS"
   cp ~/.tauri/dsh-desktop.key.pub  "$OFFLINE/dsh-desktop.key.$TS.pub"
   ```
3. 更新 `tauri.conf.json` 的 `pubkey` 与 CI secret `TAURI_SIGNING_PRIVATE_KEY`，并跑
   `node scripts/verify-signing-key-backup.mjs` + §C 恢复演练确认可用。
4. 接受现实：**老用户无法通过自动更新拿到这一版**，因为他们的客户端只认旧公钥。
5. 发布一个**明显标注「需手动重装」**的版本：在 Release 正文写清原因、给各平台安装包直链、
   提醒用户卸载旧版后重装（或覆盖安装）。这是唯一能让他们回到更新通道的方式。
6. 事后复盘：把「为什么没有可用备份」写进 `docs/incidents/`，并确认备份流程已修复。

## C. 备份恢复演练（建议每季度 / 每次轮换前）

`verify-signing-key-backup.mjs` 只做**静态一致性**检查：key id 一致只说明静态上私钥与公钥
指向同一密钥，**但证明不了**备份私钥能解密、能签出被该公钥验证的签名。用一份**独立介质上的
离线副本**在临时目录签一个一次性文件，再用**与该私钥配对、且来源可信**的公钥验签——这才是
「备份真能救场」的可证伪判据。

> ⚠️ **验签公钥要取「与受测私钥配对」的那把，别默认读当前 `tauri.conf.json`**：正常轮换后配
> 置里是新公钥、与受测私钥一致，可以；但**桥接期**配置里已是**新公钥**，而要验证的是**旧私钥**，
> 必须从**旧来源**取旧公钥（**本次轮换前、仍含旧公钥的 tag**——例如上一个已发布的稳定版 tag——
> 的 `git show v<旧tag>:src-tauri/tauri.conf.json`，或可信的旧 `.pub` 备份）。注意**桥接 tag 本身
> 已含新公钥**，绝不能拿它来取旧公钥。否则旧私钥签名必然验不过。公私钥是否配对，以这把可信公钥为准。

> ⚠️ **主私钥和备份私钥都要练**：`verify-signing-key-backup` 报 `private-mismatch` 也可能意味着
> **主私钥本体损坏**。只拿备份签一次，证明不了主私钥还能签。下面对 `~/.tauri/dsh-desktop.key`
> 本体和独立介质上的备份各签一次、都用同一把可信公钥验，任一失败即视为恢复链不可用。

> ⚠️ **Tauri CLI 的磁盘格式是「外层再包一层 base64」**：`signer generate` 写出的 `.pub`/`.key`
> 都是 minisign 文档的 base64；`signer sign` 写出的 `.sig` 同样是 minisign 签名的 base64。
> 所以：私钥直接喂给 `signer sign -f`（它自己会解码），但**验签公钥与 `.sig` 必须先解码**，
> 否则 `awk 'NR==2'` 取不到公钥行、`minisign -Vm` 也解析不了 `.sig`。下面用 node 解码，跨平台一致。

```bash
# 1) 受测私钥：主私钥本体 + 独立介质上的备份副本（两者都要证明能签）
PRIMARY=~/.tauri/dsh-desktop.key
# 备份取「独立介质」上的副本——不要用同一块盘的 ~/.tauri/backup/，整盘丢失时它会一起没
OFFLINE=<独立介质挂载路径；或先从密码管理器导出到临时目录>
BK=$(ls -t "$OFFLINE"/dsh-desktop.key.* 2>/dev/null | grep -v '\.pub$' | head -1)

# 2) 可信公钥：取与受测私钥配对的那把（正常轮换后=新公钥，即 $PRIMARY.pub；
#    桥接期验旧私钥时改成旧公钥来源——用本次轮换前、仍含旧公钥的 tag 导出的 .pub，
#    不要用桥接 tag，它已含新公钥）
PUBFILE="$PRIMARY.pub"            # 轮换后（新公钥）；桥接期验旧私钥则改为旧 .pub 来源
PUBLINE=$(node -e 'const fs=require("fs");const d=Buffer.from(fs.readFileSync(process.argv[1],"utf8").trim(),"base64").toString("utf8");const l=d.split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!s.startsWith("untrusted comment:")&&!s.startsWith("#"));process.stdout.write(l||"")' "$PUBFILE")

# 3) 对指定私钥签一个一次性文件，再用可信公钥独立验签（.sig 也是 base64 包装，先解码）
TMP=$(mktemp -d); FAIL=0
drill() { # $1=私钥路径  $2=标签
  echo "restore-drill $2 $(date -u +%FT%TZ)" > "$TMP/fixture.$2.bin"
  npm run tauri -- signer sign -f "$1" "$TMP/fixture.$2.bin"      # 无口令直接回车；有口令输入口令
  node -e 'const fs=require("fs");fs.writeFileSync(process.argv[2],Buffer.from(fs.readFileSync(process.argv[1],"utf8").trim(),"base64"))' "$TMP/fixture.$2.bin.sig" "$TMP/fixture.$2.minisig"
  if minisign -Vm "$TMP/fixture.$2.bin" -x "$TMP/fixture.$2.minisig" -P "$PUBLINE"; then
    echo "✅ $2 私钥可签名且能被可信公钥验证"
  else
    echo "❌ $2 私钥不可用（损坏/口令错/与公钥不配对）"; FAIL=1
  fi
}
drill "$PRIMARY" primary   # 主私钥本体（private-mismatch 可能只是主私钥损坏，必须单独证明可签）
drill "$BK"      backup    # 独立介质上的备份
[ "$FAIL" = 0 ] || exit 1
rm -rf "$TMP"
```

- **primary 与 backup 都**验签通过（`Signature and comment signature verified`）⇒ 恢复链可用。
- 任一失败 ⇒ 对应私钥不可用（主私钥损坏 ⇒ 从独立介质备份恢复；备份损坏 ⇒ 立刻重新备份并排查）。
  这正是演练要提前暴露的故障。
- 本机若没有 `minisign`，先安装它；`tauri signer sign` 负责签，`minisign` 负责独立验签，
  两者用的都是 minisign 格式。

## 轮换后必须做的事

```bash
node scripts/verify-signing-key-backup.mjs     # 静态一致性：配置公钥 ↔ 主私钥/.pub ↔ 备份私钥/.pub（K3/K5 核对 key id）
# 然后按 §C 做一次恢复演练（tauri signer sign + minisign 验签），确认主私钥与备份都能签
npm run gate -- --tier=release                  # 静态门禁
```

并在下一次发布时确认 `latest.json` 的签名能被**新公钥**验证（桥接版则要确认能被**旧公钥**验证）。

## 不要做的事

- ❌ 不要为了「平滑」而在 updater 里同时信任两把公钥——ADR-046 已明确否决该机制。
- ❌ 不要把私钥或 `.key` 文件提交进仓库；`~/.tauri/` 永远在库外。
- ❌ 不要在未备份旧密钥的情况下先删旧密钥。
