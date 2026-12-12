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
| `latest.json` 缺失 / 404 / 内容不是合法 release JSON | `E1003`（UPDATER_UNAVAILABLE，Environment） | 「检查更新失败」，**不得**说「已是最新」 |
| 端点不可达（拒绝连接 / DNS 失败 / 超时） | `E1005`（UPDATE_CHECK_NETWORK，Network） | 「检查更新失败（网络）」，可重试 |
| 签名 / 校验和被拒 | `E1008` | 「更新包校验失败」，不可重试 |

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

在一台可跑 Tauri dev 的机器上，用**临时端点覆盖**制造故障，不污染 `tauri.conf.json`。
端点的唯一产地是 `scripts/updater-manifest.mjs`；一次 dev 运行可以这样指到本地：

1. 写一份临时覆盖配置（构建期 `--config` 会合并进 `plugins.updater`）：

   ```bash
   cat > .updater-config.json <<'JSON'
   { "plugins": { "updater": { "endpoints": ["http://127.0.0.1:8787/latest.json"] } } }
   JSON
   ```

2. **场景 A —— `latest.json` 缺失**：起一个空目录的静态服务器（对 `/latest.json` 回 404）：

   ```bash
   mkdir -p /tmp/empty-updater && (cd /tmp/empty-updater && python3 -m http.server 8787)
   npm run dev -- --config .updater-config.json
   # 应用打开后：菜单「检查更新」→ 期望页面显示「检查更新失败」并带 E1003
   ```

3. **场景 B —— 端点不可达**：把端点改成没人监听的口（改 `.updater-config.json` 为
   `http://127.0.0.1:9/latest.json`），重跑 dev：

   ```bash
   npm run dev -- --config .updater-config.json
   # 期望页面显示网络类失败（E1005），且提示可重试
   ```

4. **核对日志 / journal**：失败应记录 `stage=check` 与对应错误码；**绝不出现**
   「无更新 / up to date」字样。

> ⚠️ 若页面把两种情况都显示成「已是最新」，说明归因链断在了壳层（阶段没推对或
> 错误码没透传），这是**必须修**的缺陷，不是演练通过。
> 演练完成后删除临时 `.updater-config.json`（已在 `.gitignore`）与静态服务器。

## 记录

在 `docs/incidents/` 或发布检查单里记一行：日期、场景、实际显示的错误码、是否与上表一致。
不一致就开缺陷，不要用「重试一下就好了」收尾。
