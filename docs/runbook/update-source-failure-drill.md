# 更新源故障演练

> 目标：证明当更新源**坏掉**时，客户端给出的是**可辨识的错误**，而不是静默地表现成
> 「已经是最新版本」。这两件事在界面上都可能只是「没变化」，用户无法区分——
> 但它们必须落在**不同的错误码**上（`AGENTS.md` §7 的两条纪律：不伪造成功、不把失败说成正常）。
>
> 归因逻辑的唯一产地是 [`crates/dsh-host/src/update_failure.rs`](../../crates/dsh-host/src/update_failure.rs)，
> 它可被 `cargo test -p dsh-host` 完整覆盖（INV-6：无窗口系统也能测）。

## 期望行为（判据先行）

| 场景 | 期望错误码 | 期望页面表现 |
|------|-----------|--------------|
| `latest.json` 缺失 / 404 / 内容不是合法 release JSON | `E1003`（UPDATER_UNAVAILABLE，Environment） | 通用兜底文案「检查更新失败。」／`The update check failed.`——`updates.html` **没有** E1003 专属文案，别去找；关键是**不得**说「已是最新」 |
| 端点不可达（拒绝连接 / DNS 失败 / 超时） | `E1005`（UPDATE_CHECK_NETWORK，Network） | 「连不上更新服务器。请检查网络或代理设置后重试。」，可重试 |
| 签名 / 校验和被拒 | `E1008` | 「已下载的更新未通过签名校验。可能已有更新的版本发布——请重新检查，而不是重试这一个。」，不可重试 |

关键区分：**`E1003` 是「端点给的东西不对」，`E1005` 是「连不上」**。两者都不是「没有新版本」。

## 第一层：单元判定（确定性，每次 CI 都跑）

```bash
cargo test -p dsh-host update_failure
```

其中两条专为本次演练而设：

- `missing_release_json_is_an_error_not_silent_no_update` —— 对
  `Could not fetch a valid release JSON from the remote` / `unexpected http status: 404 Not Found`
  等文本，断言**不得**判成网络可重试，且必须给出 `E1003`；
- `unreachable_update_endpoint_is_retryable_network_error` —— 对 `connection refused` /
  `dns error` / `request timed out` 等文本，断言必须给出 `E1005`。

这两条保证「判据本身」正确。它们**不**证明壳层把阶段推对了——那需要下面的端到端演练。

## 第二层：端到端手工演练（发布前，或每季度）

在一台可跑 Tauri 的机器上，用**构建期临时配置**制造故障，不污染 `tauri.conf.json`。
端点的唯一产地是 `scripts/updater-manifest.mjs`。**端点是在构建期烙进二进制的**——release 安装包和
普通 `tauri build` 都不会读工作目录里的 `.updater-config.json`（它们烙的是**生产端点**），
所以装它们去连本地站**根本不生效**，UI 演练做不成。因此：
- 只验 journal / 错误码：可用 `npm run dev`（debug 构建，HTTP 端点仅告警放行）。
- 验**页面 UI**：必须**构建并安装一个专用演练包**（下文的 `tauri build --config`），且**切换场景时
  要改配置重打重装**（端点已烙进旧包里，改文件不会自动生效）。

> ⚠️ **安装形态前提（否则 UI 会假阴性）**：`updates.html` 对 `install_mode=portable` 会隐藏
> 更新按钮、且不拉取状态快照；dev 运行可能被探测为 `portable`/`unknown`。所以
> **dev 只用来验 journal / 错误码**。要验页面 UI，请用下面的**专用演练包**安装，打开更新页
> 确认是 `installed`（没有 portable 提示）后再触发故障。
> 另外，环回响应很快：先等页面加载完、事件订阅建立，再点「检查更新」，否则可能错过推送。

1. 写一份临时覆盖配置（构建期 `--config` 会合并进 `plugins.updater`）：

   ```bash
   cat > .updater-config.json <<'JSON'
   {
     "plugins": {
       "updater": {
         "endpoints": ["http://127.0.0.1:8787/latest.json"],
         "dangerousInsecureTransportProtocol": true
       }
     }
   }
   JSON
   ```

   > ⚠️ **`dangerousInsecureTransportProtocol: true` 是演练专用放宽**：`tauri-plugin-updater`
   > 2.14.1 **只在 debug 构建**放行 HTTP（打警告），**release 构建遇到 HTTP 直接返回
   > `InsecureTransportProtocol`，根本不会请求本地服务器**。所以专用演练包（release 构建）必须靠它
   > 才连得上本地站。**它绝不能进入真实发布产物**——`src-tauri/tauri.conf.json` 里不得出现该项，
   > 真实产物只走 HTTPS 生产端点。若不想放宽，也可给本地服务器配可用的 HTTPS（自签证书需被信任）。

2. **场景 A —— `latest.json` 缺失**：起一个空目录的静态服务器（对 `/latest.json` 回 404）。
   服务器会一直占着前台，**必须放在单独的终端**（下面记为「终端 A」），不要和 `npm run dev`
   塞进同一个 shell 块：

   ```bash
   # 终端 A：只绑回环，别把试验端点暴露到局域网
   mkdir -p /tmp/empty-updater
   cd /tmp/empty-updater && python3 -m http.server 8787 --bind 127.0.0.1
   ```

   ```bash
   # 终端 B：先确认端点确实回 404（服务器见终端 A）
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/latest.json   # 期望 404

   # 构建**专用演练包**（端点 + dangerousInsecureTransportProtocol 在此烙进二进制）并安装
   npm run build -- --config .updater-config.json
   # 安装刚打出的包（macOS .dmg / Windows -setup.exe / Linux .deb|.AppImage）并启动
   # 应用打开后：确认更新页是 installed（无 portable 提示）→ 菜单「检查更新」
   #   → 页面显示通用「检查更新失败。」（E1003 无专属文案）
   # 若安装形态仍是 portable/没有更新按钮 ⇒ 跳过 UI 断言，改看 journal（见第 4 步）

   # 只验 journal / 错误码、不验 UI 时，可省一次打包安装，改用 debug 的 dev：
   #   npm run dev -- --config .updater-config.json
   ```

3. **场景 B —— 端点不可达**：先把终端 A 的静态服务器 `Ctrl-C` 停掉，再把端点改成没人监听的
   口（改 `.updater-config.json` 为 `http://127.0.0.1:9/latest.json`）。**端点烙在构建期**，
   所以必须**改完配置重新构建、重新安装**专用演练包，新端点才会生效：

   ```bash
   # 改完 .updater-config.json 的 endpoints 后，重打并重装演练包
   npm run build -- --config .updater-config.json
   # 安装新包并启动；期望页面显示网络类失败（E1005），且提示可重试
   # 不验 UI 时可用 debug：npm run dev -- --config .updater-config.json
   ```

4. **核对日志 / journal**：失败条目应落成 journal 的 `action="failed"` 且带对应 `code`（journal **没有** `stage` 字段），并且——

   - 场景 A（404 / 非法 release JSON）：`journal` 的 `action` 为 `"failed"`、`code` 为
     `"E1003"`、`summary` 以 `"check failed: "` 开头（来自 `format!("{stage} failed: {error}")`）；
   - 场景 B（连不上）：`code` 为 `"E1005"`；
   - 两种情况都**绝不出现**「无更新 / up to date」字样，也不得把 `check()` 的失败吞成
     `Ok(None)`（那会让页面显示「已是最新」）。

> ⚠️ 若页面把两种情况都显示成「已是最新」，说明归因链断在了壳层（阶段没推对或
> 错误码没透传），这是**必须修**的缺陷，不是演练通过。
> 演练完成后删除临时 `.updater-config.json`（已在 `.gitignore`）与静态服务器。

## 记录

在 `docs/incidents/` 或发布检查单里记一行：日期、场景、实际显示的错误码、是否与上表一致。
不一致就开缺陷，不要用「重试一下就好了」收尾。
