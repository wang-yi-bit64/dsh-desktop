# tools/local-review — 本地可部署的代码审核栈

两套独立栈，按 Compose profile 分时启动（Docker Compose 或 Podman Compose 均可）：

| Profile | 内容 | 作用 | 产物 / 入口 |
|---|---|---|---|
| `scan` | Semgrep CE 1.188 | Rust / TS / secrets 的模式化 SAST | `.local-review/semgrep.sarif` |
| `sonar` | SonarQube Community + Postgres | 多语言质量门禁 / 看板（Rust 有官方分析器，深度 SAST 仍偏向 JVM/JS/Python） | http://127.0.0.1:9000 |
| `ai` | PR-Agent polling → **Magpie 中转** | 用宿主机已有的 Magpie 模型服务评审 open PR，不启动本地模型 | `docker compose --profile ai logs -f pr-agent` |
| `ai-local` | PR-Agent polling → Ollama | 无 Magpie 时的本地模型兜底（CPU 3B，慢且质量有限） | `docker compose --profile ai-local logs -f pr-agent-local` |

**不要同时启动 `sonar` 与 `ai-local`**：本机 11 GB 内存、无 GPU，空闲约 3 GB。
Magpie 版 `ai` 本身很轻（不加载本地模型），但整体仍建议错峰启动。
建议顺序：Semgrep → Sonar → 停 Sonar → AI。Clippy 的 `cargo clippy` / `cargo-deny` 仍是 Rust 侧不可替代的一层。

## 0. 前置条件

- 需要一个 Compose 运行时。脚本会依次探测 `docker compose` → `podman-compose` → `podman compose`，不用改脚本。
- **本机推荐 rootless Podman**（无需 Docker daemon，Deepin 源里有包）：

  ```bash
  sudo apt install -y uidmap podman podman-compose
  newuidmap -v
  podman info --format '{{.Host.Security.Rootless}}'
  podman-compose version
  ```

  ⚠️ `docker-compose-v2` 是 Ubuntu 的包名，**Deepin/Debian 源里没有**；不要把它和 Podman 一起装。
  `uidmap` 提供 `newuidmap/newgidmap`，缺了它 Podman rootless 会报
  `command required for rootless mode with multiple IDs`。
- 若坚持 Docker：按 Docker 官方 apt 源安装 `docker-ce docker-ce-cli containerd.io docker-compose-plugin`；
  Deepin 源里的 `docker-compose` 是旧的 v1 Python 实现，不适用本栈。
- SonarQube（内嵌 Elasticsearch）要求 `vm.max_map_count >= 262144`：

  ```bash
  sysctl vm.max_map_count
  sudo sysctl -w vm.max_map_count=262144
  # 持久化：/etc/sysctl.d/99-sonarqube.conf 写 vm.max_map_count=262144
  ```

- 内存：Sonar profile 建议 ≥4 GB 可用；AI profile 建议 ≥6 GB（3B 模型）或 GPU。**本机当前约 3 GB 可用**，Sonar 可能很慢，AI 只适合试用。

## 1. Semgrep（不需要常驻服务）

```bash
cd tools/local-review
cp .env.example .env          # 只有 Sonar / AI 需要填值，Semgrep 不需要
./scan-semgrep.sh
```

- 规则来自显式规则包 `p/rust`、`p/typescript`、`p/secrets`，**首次运行需要联网**下载社区规则；`--metrics=off` 保证不上传代码/指标。
  （`--config auto` 与 `--metrics=off` 互斥：Semgrep 会报 “Cannot create auto config when metrics are off”。）
- 输出为 SARIF：`tools/local-review/.local-review/semgrep.sarif`。可交给 IDE / SARIF viewer，或后续用 reviewdog 发回 PR。
- 扫描范围刻意排除 `target/`、`node_modules/`、`harness-deps/`、`src-tauri/resources/`、`patches/`（生成物与上游 diff）。

## 2. SonarQube Community（本地看板 + 质量门禁）

```bash
./up-sonar.sh
```

脚本会：

1. 启动 Postgres 与 SonarQube（仅监听 `127.0.0.1:9000`）；
2. 等 `/api/system/status` 变为 `UP`（首次 2–4 分钟）；
3. 用 `.env` 里的 `SONAR_ADMIN_PASSWORD` 改掉初始 `admin/admin`，并生成本地 `SONAR_TOKEN` 写回 `.env`；
4. 用 `sonarsource/sonar-scanner-cli` 扫仓库，项目键 `dsh-desktop-local`。

停止（**启动 AI 前必须停**）：

```bash
./down.sh
```

说明：

- Rust 由 Sonar 官方分析器做质量 / code smell；更深的 taint SAST 仍集中在 Java/C#/C++/Python/JS-TS。**不要用它替代 Clippy**。
- 想接入 Clippy 报告，先 `cargo clippy --message-format=json > target/clippy.json`，再取消 `sonar-project.properties` 里 `sonar.rust.clippy.reportPaths` 的注释。
- SonarQube 的 GitHub PR 装饰需要 GitHub App / 公网回调；本地栈只做本地看板，不往 PR 发评论。

## 3. AI 评审（默认走 Magpie 中转，不启动本地模型）

本机 ZCode 自带一个 **Magpie 本地中转**：`http://127.0.0.1:3425`，Anthropic Messages 协议，
模型如 `auto/deepseek-v4.1-flash-1017`。PR-Agent 通过 LiteLLM 的 `anthropic/` 前缀直接调用它。

```bash
cp .env.example .env
# 填 GITHUB_TOKEN（classic PAT，repo scope）与 PR_AGENT_REPOS
./use-magpie.sh                 # 从 ~/.zcode/v2/provider_config.json 同步 key，并 probe 一次
PR_AGENT_I_UNDERSTAND=1 ./up-ai.sh
```

- `use-magpie.sh` **不会打印 key**，只把它写进 gitignored 的 `.env`；probe 请求只发往
  `127.0.0.1:3425`，不经过公网。
- `docker-compose.yml` 里 `pr-agent` 用 `network_mode: host`：Magpie 只监听 `127.0.0.1`，
  普通 bridge 网络进不去。**仅 Linux 上的 Docker/Podman 可用**；Docker Desktop 的
  macOS/Windows 版本请用下面的本地兜底。
- 镜像是 `github_polling` 服务器，但认证模式必须写 **`GITHUB__DEPLOYMENT_TYPE=user`**；
  写成 `polling` 会在 `_get_github_client()` 里直接 `Could not authenticate to GitHub`。
- 它轮询的是 **GitHub 通知 / PR 评论里的命令**（如 `/review`），**不是**自动评审每个 open
  PR；仓库白名单键是 `GITHUB__POLLING_REPOSITORIES`。命令响应可能要等一个轮询周期
  （`PR_AGENT_POLL_SECONDS`，默认 600 秒）。
- 评论以 `GITHUB_TOKEN` 所属账号发出；要固定 bot 身份就换一个专用 PAT。
- 脚本要求显式 `PR_AGENT_I_UNDERSTAND=1`，因为它会在 PR 上留下公开评论。
- 模型配置：`ANTHROPIC_API_BASE=http://127.0.0.1:3425`、
  `CONFIG__MODEL=anthropic/auto/deepseek-v4.1-flash-1017`。换模型只改 `.env` 的 `MAGPIE_MODEL`。
- ⚠️ 这个 key 来自 ZCode 的个人 provider 配置，请确认你的订阅允许在 ZCode 之外这样调用；
  用量会记在同一账号下。
- 不要把 `GITHUB_TOKEN` / `MAGPIE_API_KEY` 写进 compose 文件或提交 `.env`。

### 手动对某个 PR 跑一次（不用等轮询）

```bash
podman exec -i local-review_pr-agent_1 sh -c \
  'cd /app && python -m pr_agent.cli \
     --pr_url=https://github.com/<owner>/<repo>/pull/<n> review'
```

- **这条命令默认会往 PR 上发评论**（review 摘要 + inline findings）。想只看不发，必须用
  `--config.publish_output=false`：代码里所有发布点读的是 `config.publish_output`，
  写成 `--pr_reviewer.publish_output=false` **不会生效**（只会改到 `pr_reviewer` 段）。
- 预算要按 diff 大小给：`CONFIG__MAX_MODEL_TOKENS` / `CONFIG__CUSTOM_MODEL_MAX_TOKENS`
  是**输入预算**，不是输出上限。16000 连 PR-Agent 的固定 prompt 都装不下，会以
  `The required prompt leaves no input capacity` 失败（看起来像模型坏了）。当前 compose
  给 200000；整包 diff 超过它时 PR-Agent 会按文件修剪，并在评论里列出 `Review coverage`
  里**没被分析**的文件——那份评审是 partial，关键文件可能恰好被剪掉。需要全覆盖时临时
  提高，例如 `--config.max_model_tokens=600000 --config.custom_model_max_tokens=600000`
  （Magpie 该模型上下文 ~1M）。
- 大 prompt 还要把单次调用超时抬起来：`CONFIG__AI_TIMEOUT=600`（默认 120s，prefill
  未完成就会 `litellm.Timeout: Read timed out`）。这个键**不能**写成 CLI 参数
  （`--config.ai_timeout` 会被拒绝），只能在容器环境变量 / 配置文件里给。

### 本地兜底（没有 Magpie 时）

```bash
PR_AGENT_I_UNDERSTAND=1 ./up-ai-local.sh   # profile ai-local，Ollama + 3B 模型
```

本机无 GPU、空闲约 3 GB，`qwen2.5-coder:3b` 只适合当第一轮提示；首次 `ollama pull` 会下载
数 GB。有 GPU 时把 `OLLAMA_MODEL` 换成 `qwen2.5-coder:7b` / `qwen3-coder:30b` 并调大
`CONFIG__CUSTOM_MODEL_MAX_TOKENS`。

## 4. Podman 常见问题（Deepin / rootless）

0. **数据盘不够（`/home`、`/persistent` 同一块盘）**
   本机 sda5 只剩几 GB，而 Sonar 镜像 + scanner + 卷要 5–6 GB。把 rootless storage 迁到根盘
   `/srv`（sda3，几十 GB）：
   ```bash
   sudo mkdir -p /srv/podman-$USER
   sudo chown -R "$USER:$USER" /srv/podman-$USER
   mkdir -p ~/.config/containers
   cat > ~/.config/containers/storage.conf <<EOF
   [storage]
   driver = "overlay"
   graphroot = "/srv/podman-$USER/storage"
   runroot = "/run/user/$(id -u)/containers"
   EOF
   podman info --format '{{.Store.GraphRoot}} {{.Store.GraphDriverName}}'
   ```
   已有镜像可先 `podman save -o /srv/.../x.tar <image>`，迁完再 `podman load -i`。
   ⚠️ **命名卷不随 save/load 走**（CodeRabbit #39 追评）：本栈的 Sonar 数据库在
   默认命名卷（`~/.local/share/containers/storage/volumes/`），`podman save/load`
   只搬镜像。若卷里有要保留的数据，先 `podman volume ls` 确认、`podman volume export`
   备份、迁完验证可读，再执行删除——**新 storage 里没有旧数据就跳过删除**。
   旧 storage 里的文件属于 subuid，普通 `rm -rf` 删不掉，用：
   ```bash
   podman unshare rm -rf ~/.local/share/containers/storage
   ```

1. **`database graph driver "" does not match our graph driver "overlay"`**
   旧的 rootless storage DB 与当前驱动不一致（常见于先试过静态 Podman）。`podman system reset`
   也会被坏 DB 卡住，直接移除并重建：
   ```bash
   ls -la ~/.local/share/containers/storage   # 确认只有 db.sql / 空目录
   mv ~/.local/share/containers/storage ~/.local/share/containers/storage.bak-$(date +%s)
   podman info --format 'rootless={{.Host.Security.Rootless}} driver={{.Store.GraphDriverName}}'
   ```
   确认新目录可用且备份里没有需要的镜像后再删备份。
2. **`short-name "semgrep/semgrep:…" did not resolve`**
   Podman 要求全限定镜像名；本栈的 compose 已统一写成 `docker.io/...`。
3. **`pod name "pod_local-review" is in use`**
   上次失败留下的空 pod。清掉再跑：
   ```bash
   podman pod rm -f pod_local-review
   ```
4. **`network_mode: host` 在 rootless Podman 上报错**
   Magpie 只监听 `127.0.0.1:3425`，rootless 的 host 网络不一定可用。此时不必强求容器化
   PR-Agent：
   ```bash
   pip3 install --user pr-agent
   # 在宿主机设置 ANTHROPIC_API_BASE / ANTHROPIC_API_KEY 后直接跑
   ```
   Sonar / Semgrep 继续用 Podman 即可。
5. **`aardvark-dns binary not found, container dns will not be enabled`**
   Deepin 源里可能没有 `aardvark-dns` 包。可从 podman-static 发行包取静态二进制：
   ```bash
   mkdir -p ~/.local/libexec/podman
   cp /path/to/podman-linux-amd64/usr/local/lib/podman/aardvark-dns ~/.local/libexec/podman/
   chmod 755 ~/.local/libexec/podman/aardvark-dns
   cat > ~/.config/containers/containers.conf <<EOF
   [engine]
   helper_binaries_dir = ["/usr/libexec/podman", "/usr/lib/podman", "/usr/local/libexec/podman", "$HOME/.local/libexec/podman"]
   EOF
   ```
   验证：`podman run --rm docker.io/library/alpine:3.20 getent hosts github.com`。

## 5. 与本仓现有门禁的关系

这套栈是**补充**，不替代：

```bash
npm run gate -- --tier=fast       # 本仓 47 条门禁的唯一编排入口
cargo fmt/clippy/test             # Rust 侧
npm run smoke:headless            # L1
```

AI / Sonar / Semgrep 的结论不应直接作为合并门禁；合并判据仍是三平台 CI + 评审机器人双通道（`AGENTS.md §7.3`）。
Windows / macOS 专属行为（例如 `Expand-Archive` 回归）**无法**由这套 Linux Docker 栈复现，仍需真 runner 或 VM。