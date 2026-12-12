# DSH Desktop (Tauri)

> [中文文档 (Chinese)](README.zh-CN.md)

A desktop window shell for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) rebuilt with **Rust + Tauri 2.0**.

This project is a from-scratch Rust/Tauri port of the Electron-based `dataelement/dsh-desktop` wrapper. It mimics the original's behavior so the desktop app and the Harness web UI stay feature-identical, while replacing the heavy Electron runtime with a much slimmer, faster Tauri shell.

## Features

> **Status legend**: ✅ wired (on the runtime path) · ⚠️ not wired (implemented and tested, but no runtime caller) · 🟡 partial · ❌ not implemented · 🗄️ archived (was implemented, now deleted and formally dropped) · 🕓 planned (no code, and deliberately not now).
> Code evidence and call sites for every row live in [`AGENTS.md` §7 Claim Discipline](AGENTS.md#7-宣称纪律claim-discipline). This file and AGENTS.md must agree; changing one means changing the other.
>
> As of the 2026-09-10 batch A~G close-out there are **no "not wired" rows left**: everything wireable was wired, and everything else was formally archived and deleted. The remaining "planned" items — the Safe Mode in-app indicator, plugin uninstall/disable, and the stand-alone runtime bundle (Phase 2) — are decisions with stated reasons, not debts.

### Wired capabilities

- **Bundled Runtime** ✅ — Ships its own Node.js (v24) and the full `@deepseek-ai/dsh` dependency tree, so no Node.js is required on the host system.
- **Dedicated Contracts & Protocol Types (`dsh-contracts`)** ✅ — Clean separation of universal constants, the **standard error-code table (`E1xxx`~`E7xxx`)**, IPC Envelopes (`IpcEnvelope<T>`, whose `error` payload is a typed `AppError`), and JSON-RPC 2.0 protocol specifications (single source of truth; downstream crates such as `dsh-host` re-export instead of redefining) without GUI or platform bloat.
- **Typed IPC Envelope Across the Whole Command Surface** ✅ — 20 of the 21 Tauri commands return `IpcEnvelope<T>` (success flag + typed data + machine-readable `error.code` / `error.category`), and every shell page unwraps that envelope; the one deliberate exception is `install_mode`, which answers the install-shape question (`installed` / `portable` / `unknown`) with a bare string. Failures are **not** modelled as rejected promises, so a page can dispatch on the error *category* ("port in use" → retry vs "plugin fault" → Safe Mode) rather than pattern-matching on English prose.
- **Harness Subprocess Lifecycle** ✅ — Spawns Harness on a reserved loopback port, extracts per-process launch tokens, and polls HTTP readiness.
- **Watchdog & Crash Self-Healing (Supervisor)** ✅ — Embedded supervisor state machine with heartbeat checks, automatic restarts, and circuit breaking.
- **Orphan Process Protection (INV-3)** ✅ — Win32 JobObject (`KILL_ON_JOB_CLOSE`) on Windows, `PR_SET_PDEATHSIG` + process groups on Linux, process groups + exit sweeping on macOS. No child survives a hard crash or exit of the shell.
- **In-Process Plugin Fault Guard** ✅ — `plugin-safety-guard.mjs` intercepts uncaught exceptions and unhandled rejections and emits `[dsh-plugin-fault]` attribution, so a plugin fault is **attributable and diagnosable** instead of silent. It runs **inside the Harness process**, so it does **not** isolate a crashing plugin: a hard crash in that process can still take Harness down (see the archived plugin-isolation item below — this repository must not claim otherwise).
- **Safe Mode & Recovery** ✅ — Detects the startup failure cause and writes an isolated profile, then **actually boots Harness with it** (`--profile desktop-safe-mode` plus `dsh-desktop-safe.patch.yml`, which drops the product plugins that the normal patch layer mounts) so basic functionality stays available. Note: the shell does **not yet** show anything in the UI while safe mode is active — that indicator is a **deliberately deferred feature**, see [Planned](#planned-not-started).
- **Multi-Profile & Session Management** ✅ — Built-in Session and Profile managers for managing persistent configuration, environment variables, and metadata.
- **Structured Shell Logging** ✅ — `tauri-plugin-log` writes to `app_data_dir/desktop.log` (5 MB × 2 rotations, local timezone), kept separate from Harness-side `harness.log` / `app.log` so you can tell "shell problem" from "Harness problem".
- **Mobile Bridge** ✅ — LAN HTTP server with a pairing page (QR code + pairing token) forwarding RPC to Harness. It does **not** listen by default: you must start it explicitly from the application menu ("Phone Pairing (LAN)"). Access is constrained by the Harness `dsh-auth-*` cookie handshake plus a session token, both revoked on stop. The menu's `Phone` submenu shows live bridge state (off / listening / paired) — also mirrored in the tray menu — and the Harness sidebar carries a matching **in-page status indicator**.
  - The indicator is injected into the Harness page by the shell (see [Harness page injection](#harness-page-injection) below). It is **status-only and deliberately not clickable**: pairing and stopping live in the native `Phone` menu, and the shell does not open an IPC entry point to the Harness remote origin just to duplicate one menu item. Its label follows the connection state ("Phone not connected" / "Phone connected") and it stays hidden in the collapsed sidebar while nothing is paired.
- **Desktop Customization** ✅ — Desktop brand assets and UI behaviors applied through `patch-package` patches and `patch.yml` passed to `web --patch`. Patches are tiered as `functional` / `ui-behavior` / `brand` (see [`patches/LAYERS.md`](patches/LAYERS.md)); failures degrade by default and are recorded per-patch in `MANIFEST.json` → `patches[]`, while `--strict` restores full fail-fast behaviour.
- **Single Instance** ✅ — Second launches focus the existing window instead of duplicating processes (and un-hide it when it was parked in the tray).
- **DevTools in Packaged Builds** ✅ — `Harness → Toggle Developer Tools` (`CmdOrCtrl+Alt+I`) opens the main window's DevTools in release builds too, gated on Tauri's `devtools` feature. Useful when the shell fails to start and the log viewer itself is unreachable.
- **Visible "Update Ready" Receipt** ✅ — closing the window parks it in the tray, so the update page may be off-screen; when a download finishes, the tray gains a status row and the OS shows a one-line notification (version number only). A failed notification is a `debug` log, never an update failure — the authoritative receipt stays the `updates://status` state machine.
- **Update Failure Classification** ✅ — update failures carry a stable code (`E1005`~`E1008`: check/download/install × network, signature rejected, other) that the update page dispatches on instead of matching the upstream updater's English prose.
- **Update Journal** ✅ — `app_data_dir/update-journal/updates.jsonl` records the observable facts of every update attempt (phase transitions, version, stable error code, one-line summary), rotating at 512 KiB. Version numbers and codes only — never URLs, tokens, or paths. A write failure degrades to a warning; it never fails the update.
- **Stable Harness Origin Across Restarts** ✅ — the first launch attempt reuses the last *ready* port (`<launch_root>/harness.port`), falling back to a fresh ephemeral port only when it is taken. This fixes a real defect: WebView `localStorage` is origin-scoped (port included), so a new random port used to wipe every page preference — remappable shortcuts (`dsh.keybindings.v1`), dshmarket's WebDAV/Gist settings — on every restart.
- **"Is Anything Running?" Check Before Quit** ✅ — quitting asks the Harness over the already-authenticated HTTP/RPC channel (`POST /api/session/list` → `items[].running`, the Harness's own verdict) and, when a session is running, shows a **native modal confirmation** (Quit / Cancel); Cancel keeps you where you are. An unreadable answer (2 s timeout, unreachable endpoint, changed shape) also asks — never silently interrupting.
- **Bundled Primary Runtime Payload (Office skills)** ✅ **wired** — `npm run dev` / `npm run build` now go through `npm run prepare:runtime`, which fetches the payload inputs, assembles them into `src-tauri/resources/runtime/`, and verifies they landed. The bundle glob `resources/runtime/**/*` then ships the whole payload in the installer. All three inputs have pinned sources (URL + version + sha256 in `runtime-locks/primary-runtime.json`): the CPython interpreter from python-build-standalone (per-artifact sha256 published in the Release), the office skills from upstream's `@deepseek-ai/dsh-skill-office` npm package (`assets/` ships all three `SKILL.md` files plus `check_office.py`), and pnpm from `pnpm@11.7.0`. Escape hatch: `DSH_SKIP_PRIMARY_RUNTIME=1` skips the payload entirely. The payload is fail-closed — any missing entry means the env var is not injected, so Harness's two gated rows stay disabled rather than crashing at startup. Note: the model can create/edit docx/pptx/xlsx with the stdlib-only `check_office.py`, but the eight authoring libraries (numpy/pandas/python-docx/…) are **not** shipped; their only reader is upstream's tool description, which this repo's code never references.
- **Bilingual Shell UI (Chinese / English)** ✅ — The native menus, tray, quit-confirmation dialog, update notification and status rows render in Chinese or English according to the **OS locale** (a `zh` prefix selects Chinese, everything else English; changing the system language takes effect on restart). Menu item ids and event handling do not change with language, and the tray and application menu share one label source. Verified on real Linux hardware; Windows/macOS pending CI. Text inside the Harness web page still belongs to upstream and is not touched by the shell.
- **System Tray** ✅ — The app lives in the tray, and **closing the window parks it there instead of quitting**: Harness and the LAN phone bridge keep running, which is the point of pairing your phone with a desktop that stays awake. Tray menu items reuse the application menu's **ids and handling**, so the same action cannot behave differently depending on where you clicked it, and the menu carries two live status rows (Harness phase, phone bridge state). On Windows a left click toggles the window; Linux has **no tray click events at all** (the `libappindicator` backend does not emit them), so there the menu's "Show Window" item is the way back; macOS gets a monochrome template icon so it stays legible in a dark menu bar. Quitting — from the tray, the menu or the error page — stops Harness first rather than letting the OS kill it.
  - If the tray itself cannot be created (e.g. no AppIndicator support on Linux), the shell **keeps the old behaviour** and closing the window quits: a window that hides itself with no tray to bring it back would leave the process unreachable.
- **In-App Feedback Entry** ✅ — **DSH Desktop → Send Feedback…** (also in the tray, and on the error page) opens a local feedback page that answers "what should I attach?" *before* the user leaves for GitHub: it reads the app version, the **runtime channel** (`next` / `alpha`), the bundled DSH version and the patch tally out of `MANIFEST.json`, offers the one-click redacted diagnostics export, and hands off to four whitelisted destinations (bug report form, feature request form, Discussions, upstream Harness) through the system browser. The app itself uploads nothing — you decide what to paste or attach. **Before sharing logs, use the in-app "Export diagnostics": only `harness.log` is scrubbed, and only for recognised credential *shapes* on the way in — `app.log` and `desktop.log` get no scrubbing at all, path user names / UNC hosts are kept on purpose, and an unrecognised shape survives — so no raw log file is a redacted artifact; the diagnostics bundle applies the full rule set on the way out.** The channel matters because the two upstream lines ship the same desktop version numbers, so the version alone does not identify the runtime.
- **Automatic Updates** ✅ — `tauri-plugin-updater` is registered and the whole check → download → restart-to-install path is wired, including the in-app update page (`frontend/updates.html`, opened from the application menu's "Check for Updates"). Releases are read from **this** repository (`wang-yi-bit64/dsh-desktop`) and signed with **this project's own** minisign key. Read [Auto-update and the signing key](#auto-update-and-the-signing-key) before shipping a release.
- **Plugin Recovery Flow** ✅ — A real recovery page (`frontend/plugin-recovery.html`) reached from the error page whenever a plugin fault is suspected. It calls `recovery_status` (attribution verdict + suspected plugin list, straight out of `dsh_host::diagnostics`) and `recovery_action` (`safe-mode` / `restart` / `show-log` / `quit`), reports failures visibly, and follows `harness://status` so the restart is actually observable. It offers **non-destructive actions only** — see the archived item below for why "uninstall plugin" is deliberately absent.
- **Redacted Diagnostics Export** ✅ — One click produces `app_data_dir/exports/diagnostics-<timestamp>.zip` containing the three log files, the attribution verdict, an environment snapshot and `MANIFEST.json`. Every text entry is passed through the redaction rule table owned by `crates/dsh-host/src/diagnostics_export.rs` (launch token, `dsh-auth-*` cookies, user-name path segments, API-key shapes, proxy credentials — that table, not this sentence, is the authority on how many rules there are) and each rule's hit count is written into the bundle, so "was it redacted?" is a checkable fact rather than a promise. Available from the error page, the logs page and the application menu.
- **In-App Log Viewer** ✅ — `frontend/logs.html` reads the tail of `harness.log` / `desktop.log` / `app.log` (via `logs_read`), shows the file size, explicitly flags when it is only showing the tail, and links to the diagnostics export and the log folder.
- **Headless CLI (`dsh-host-cli`) — in-repo, not a published artifact** ✅ — The same lifecycle logic the shell drives, as a standalone binary that needs no GUI and no Tauri: `start` / `stop` / `status` / `tail` / `probe` / `doctor`. It is the deliverable of **INV-6** ("the main path must be reproducible from a command line"), and it is what `scripts/smoke-launch.mjs` (L1/L2 smoke) and `scripts/fault-inject.mjs` (three-platform orphan-cleanup gate) drive, both from `target/debug/`. **It is not published as a release asset.** A publish lane existed from v0.4.0 and was retired on 2026-09-24: it had zero consumers outside this repository, and the archive was never self-sufficient anyway (it bundles no runtime, so `start` exits `3` without an assembled resource tree — point it at one with `--resource <RES>`). Retiring the lane did **not** touch the crate, the packaging script, or its falsifiable packaging assertions; only the upload step and its dry-run rehearsal were archived. Rationale and the revival trigger are in [`docs/dev-plan-cli-distribution.md`](docs/dev-plan-cli-distribution.md) §5.

### Archived (was implemented, now deleted — do not claim as usable)

- **Tier 0/1/2 Plugin Process Isolation 2.0** 🗄️ **archived (2026-09-10)** — The tiered sandbox host (`plugin-worker-host.mjs`), its JSON-RPC 2.0 transport and the circuit breaker (`plugin_worker.rs`) existed and were unit-tested, but **nothing ever called them**: the Node-side `PluginWorkerClient` had no consumer and the Rust side returned an identifiable `ISOLATION_NOT_WIRED` error rather than forging success. It was also **not on the plugin-mount path at all** (real mounting happens inside the Harness process, in the official Cordis system). It has now been deleted rather than kept: a module that is neither compiled, tested, nor capable of reaching the loader it claims to guard will silently rot. **The only plugin protection actually in effect is the in-process guard listed above** — a crash inside that process can still take Harness down, and this repository must not claim otherwise. Design document archived at [`docs/archive/plugin_isolation_architecture.md`](docs/archive/plugin_isolation_architecture.md).
- **Multi-Model Tool Gateway 2.0 (`dsh-model-gateway`)** 🗄️ **archived (2026-09-10)** — Schema validation, `anyOf`/`oneOf` sanitization, and multi-provider (OpenAI/DeepSeek/Gemini/Claude) dialect adaptation were implemented and tested, with no runtime consumer. The crate has been **removed from the workspace** (directory + members + `[workspace.dependencies]`) and its design document archived at [`docs/archive/model_gateway_design.md`](docs/archive/model_gateway_design.md), which still states the criteria for reviving it.
- **Plugin uninstall / disable** 🕓 **planned, deliberately not built** — The recovery page used to lead with an "uninstall plugin" button. It is **not implemented, and not by oversight**: uninstalling is destructive and irreversible, and the obvious "reversible" substitute (renaming the directory to `<name>.disabled`) was verified to be **not reversible at all** — market-installed plugins are described solely by `profiles/.generations/desired.json`, which the cold-start projector replays, so a manual rename is silently undone; removing the entry from that file instead makes `sweepRegistry()` delete the generation directory outright. With only "pretends to be off" and "really deletes" available, the shell offers neither. Full evidence chain in [`docs/dev-plan-disconnected-points.md`](docs/dev-plan-disconnected-points.md) (batch C).

## Prerequisites

- [Rust toolchain](https://rustup.rs/) (stable, `>= 1.90` — the single source of truth is `Cargo.toml` → `rust-version`)
- [Node.js](https://nodejs.org/) (v24 — see [`.nvmrc`](.nvmrc); used for build scripts and packaging tooling)
- Platform build prerequisites for [Tauri v2](https://v2.tauri.app/start/prerequisites/) (WebView2 / WebKit / WebKitGTK as appropriate).

## Getting Started

```sh
npm install
npm run dev
```

`npm run dev` first assembles the Harness runtime into `src-tauri/resources/` (see [`scripts/prepare-harness.mjs`](scripts/prepare-harness.mjs)), then starts the desktop application.

To compile-check the whole Rust workspace on a fresh checkout **without** assembling the ~300 MB runtime (the same thing CI does before `cargo test`), run:

```sh
npm run bootstrap    # = stub-tauri-resources + cargo check --workspace
```

`bootstrap` only writes dummy compile-time resources; it refuses to overwrite anything non-empty in `src-tauri/resources/` that isn't its own stub (forcing it would delete a real runtime — normally you just want `cargo check` directly). `npm run bootstrap -- --force` does **not** work: npm appends `--force` to the trailing `cargo check --workspace` instead of passing it to the stub. To discard a real tree deliberately, run the two steps yourself: `node scripts/stub-tauri-resources.mjs --force && cargo check --workspace`. On a network where crates.io is slow, copy the optional mirror template to **the repo root** first: `mkdir -p .cargo && cp src-tauri/.cargo/config.toml.example .cargo/config.toml`. `npm run bootstrap` runs `cargo check --workspace` from the repo root, and cargo only reads the root `.cargo/config.toml` there — a member-local `src-tauri/.cargo/config.toml` is ignored. If you also run `cargo`/`tauri` inside `src-tauri/`, copy it there too. Both target files are gitignored; the mirror is a local speedup, never a committed dependency.

To build an installer or production release:

```sh
npm run build
# or invoke directly:
npm run tauri build
```

## npm Scripts

Everything is driven through `npm run`. The table below is the **entry-point map**, not an exhaustive list; the authoritative per-script list, with the reasoning behind each gate, is [`docs/commands.md`](docs/commands.md).

| Command | What it does | When to run it |
|---|---|---|
| `npm run dev` / `npm run build` | Assemble the Harness runtime into `src-tauri/resources/`, then start the app in dev mode / produce an installer | Daily development · producing a release artifact |
| `npm run tauri` | Raw Tauri CLI passthrough (`npm run tauri -- build --bundles nsis`) | When you need a flag that `build` does not expose |
| `npm run verify:fast` / `npm run verify:full` | The local gate orchestrator: every gate whose manifest entry is tagged `fast`, plus the headless `cargo test` run. `full` adds doc-tests | Before every commit; `verify:full` before tagging |
| `npm run verify:sentinels` | The two **live network** checks (`npm run gate -- drift`, `npm run gate -- update-channel`), grouped because they go red on *external* state rather than on your code — which is exactly why they are kept out of `verify:fast` | Weekly, or while planning an upstream bump |
| `npm run verify:all` | `verify:full` + `verify:sentinels`: everything this repository can verify locally | Immediately before a release |
| `npm run gate -- version` | Version consistency across `package.json` / `tauri.conf.json` / `Cargo.toml` (plus tag ↔ version on a tag build) | Before tagging — a mismatch ships a wrong version to every installed user |
| `npm run smoke:headless` / `npm run smoke` | Layered smoke: L1 headless (spawn → ready → serving → clean exit, no orphans) and L1 + L2 (L2 launches the GUI and skips itself when no built binary exists) | `smoke:headless` on any machine; `smoke` after `npm run build` |
| `npm run fault-inject` | Orphan-process cleanup and exit-code attribution against a real `dsh-host-cli` binary | After touching process / lifecycle code |
| `npm run size:report` | Shell binary, installer and resource-tree size — three distinct measurements | After a build, whenever size numbers are quoted |
| `npm run prepare:harness` | Assembles the bundled runtime only (`-- --dsh-target=alpha` picks a channel, `-- --check` merely validates the tree) | Before `cargo build` / `cargo test` when you need the real resource tree |
| `npm run harness:lockfile` | Regenerates the committed lockfile + inputs pair for a target (`-- --dsh-target=next`) | After changing the pinned DSH version, the patch set or the vendored packages |
| `npm run check:patch-applicability` / `npm run report:patches` | Upstream-bump pre-flight (which patches still apply; ~4 MB download) and the patch health report | During an upstream upgrade; after a build that produced `MANIFEST.json` |
| `npm run package:cli` / `npm run gate -- cli-package` | CLI packaging lane: artifact naming, `.sha256` sidecar, read-back verification, one real execution | When you need a local `dsh-host-cli` archive (it is **not** a published release asset) |
| `npm run version:show` / `version:bump` / `changelog:notes` / `changelog:write` | Version inspection and bumping (Conventional-Commits driven) plus changelog generation | During a release |

> **Since 2026-10-03 the gate list has a single home: `scripts/gate-manifest.mjs`.** Every gate is declared there once (script, args, tiers, and *why it exists*), and `ci.yml` / `release.yml` / the local fast tier all derive from it instead of hand-copying a list. Run gates with `npm run gate -- <name>`; the old `npm run verify:<name>` spelling still resolves through the gate CLI (`npm run gate -- verify:<name>`), so historical documents and ADRs keep working unchanged.
>
> **Entry-point script names are an external contract — add new ones, do not repurpose existing ones.** `.github/workflows/*`, `src-tauri/tauri.conf.json` (`beforeDevCommand` / `beforeBuildCommand`), `AGENTS.md` and `docs/` reference them **by name**. Renaming one is never a local change: it either breaks a workflow or drops a gate silently. New capabilities get a new name — and a new gate entry goes into the manifest, *not* into a hand-copied list in a workflow.

## Repository & Workspace Layout

```text
crates/
  dsh-contracts/        # Pure Rust universal contracts (constants, error-code table E1xxx~E7xxx, IPC envelope, JSON-RPC)
  dsh-host/             # Headless core host library (process management, supervisor, crash diagnostics, log ring buffer, redacted diagnostics export, log tail reader)
  dsh-host-cli/         # Command-line interface for dsh-host (start / status / stop / tail / probe / doctor / recover)
src-tauri/
  frontend/             # Shell web pages (splash, error attribution, plugin recovery, updates, logs, feedback)
  resources/            # Assembled Harness runtime + brand assets (gitignored, generated by build scripts)
  src/                  # Tauri desktop layer (window management, application menu, IPC commands, Safe Mode, LAN mobile bridge, shell logging, updates)
    commands.rs             # The whole IPC surface: 21 commands (20 return IpcEnvelope<T>; install_mode returns a bare string)
    logging.rs              # Shell structured logging (desktop.log, 5 MB x 2 rotations)
    mobile_bridge.rs        # LAN mobile bridge (pairing page + dsh-auth-* cookie handshake + RPC forwarding)
    tray.rs                 # System tray: icon, menu (shares menu ids/handling with the app menu), close-to-tray
    feedback.rs             # Feedback page backing: runtime identity + whitelisted channel opener
build/                  # Runtime injection and guard scripts
  harness-node-entry.mjs    # Node entry adapter (also the cold-start projection and fault-attribution wiring point)
  plugin-safety-guard.mjs   # Global unhandled exception / promise rejection guard — formatFaultDetails is the ONLY plugin protection in effect (in-process)
patches/                # patch-package patches applied to the Harness tree + LAYERS.md tier manifest
vendor/                 # Local desktop customization packages (dshmarket, etc.)
packages/               # Vendored tgz overrides for patched packages (per-channel, currently empty on both lines)
.github/                # Workflows (ci / smoke / drift / release) + issue forms & Discussions entry point
  ISSUE_TEMPLATE/         # Issue forms: bug_report.yml (embeds the redacted-diagnostics two-step guide), feature_request.yml, config.yml
scripts/                # Build and testing helpers (prepare-harness, stub-tauri-resources, etc.)
  prepare-harness.mjs       # Assembles the bundled runtime into src-tauri/resources/ (tiered patch degradation; --strict restores fail-fast)
  stub-tauri-resources.mjs  # Compile-only stub resources for fresh checkouts / CI
  mock-harness.mjs          # Fault-injectable fake Harness used by integration tests
  fault-inject.mjs          # Orphan-process and failure-attribution verification
  patch-layers.mjs          # Single source of truth for patch tiers (--self-test / --list)
  smoke-launch.mjs          # Layered CI smoke (L1 headless gate / L2 GUI under xvfb)
  report-bundle-size.mjs    # Collects shell / installer / resource-tree sizes into the CI job summary
docs/                   # Architecture designs, contract definitions, and specifications
  roadmap.md                        # TOP-LEVEL ROADMAP: positioning, boundaries, stage sequence (H0~H3)
  dev-plan-hardening-and-differentiation.md  # Near-term plan (roadmap H0 stage): risks R1~R9, batches H~N
  dev-plan-0.2-hardening.md         # Product & distribution supplement (batches 0.2-A~D): release channels, desktop baseline, feedback loop (OS code signing: NOT done — ADR-046)
  dev-plan-disconnected-points.md   # Previous main plan (closed): disconnected-point inventory (D1~D11) + batch A~G execution log
  dev-plan-external-assessment-response.md  # External-assessment response plan (batches V0~V6, 2026-10-27): per-finding triage against the repo, only real gaps get batches
  version-policy.md                 # SOLE authority for the version-number policy: naming rules, per-change-type increment conditions, who owns the version, release flow & guards
  dsh-desktop-redesign-architecture-and-plan.md  # Comprehensive redesign architecture & execution plan
  system_design.md                  # Core system design & invariant specifications
  archive/                          # ARCHIVED designs — dropped on purpose, code deleted, kept only for traceability
    model_gateway_design.md           # Model gateway (archived 2026-09-10; still lists revival criteria)
    plugin_isolation_architecture.md  # Plugin isolation sandbox (archived 2026-09-10)
  dsh-upgrade-checklist.md          # DSH upstream upgrade checklist (patch regeneration -> gates -> 3-platform smoke)
  harness-packaging-and-compatibility.md  # Long-term plan for artifact slimming and patch fragility governance
```

## Architecture & Roadmap

The left column is the **design scope**; the right column is **whether it is currently on the runtime path**. The two are not interchangeable (see [`AGENTS.md` §7](AGENTS.md#7-宣称纪律claim-discipline)).

| Phase | Designed scope | Current status |
|-------|---------------|----------------|
| P0 | Contracts crate (`dsh-contracts`), error taxonomies, orphan process protection (Win32 Job Objects / POSIX process groups), headless core crates (`dsh-host`, `dsh-host-cli`) | ✅ wired |
| P1 | Supervisor state machine and self-healing, ring-buffer log persistence, crash attribution analysis, Safe Mode recovery profiles | ✅ wired |
| P2 | Decoupled worker/subprocess sandbox host (`plugin-worker-host.mjs`), JSON-RPC 2.0 transport, error trip-wires, circuit breaker (`plugin_worker.rs`) | 🗄️ **archived (2026-09-10)** — never had a runtime caller, and was not on the plugin-mount path at all; deleted rather than left rotting. In-process fault attribution is all that remains |
| P3 | Multi-provider schema sanitization, complex union normalization (`anyOf`/`oneOf`), payload adaptation (`dsh-model-gateway`), microsecond benchmarks | 🗄️ **archived (2026-09-10)** — removed from the workspace entirely; the archived design doc keeps the revival criteria |
| P4 | Unified `IpcEnvelope<T>` responses in Tauri commands; one-click redacted diagnostic exports (`diagnostics.zip`); in-app log viewer | ✅ **wired** — 20 of 21 commands return `IpcEnvelope<T>` (`install_mode` deliberately returns a bare string); redacted export (rule table owned by `diagnostics_export.rs`, `app_data_dir/exports/`); `frontend/logs.html` |

### Planned (not started)

- **Safe Mode in-app indicator** 🕓 **deferred on purpose** — when safe mode is active the shell currently gives the user **no visible sign** of it. Upstream solves this by injecting a banner into the Harness page (with "Remove plugins" / "Exit Safe Mode" actions). The capability is not missing by accident: it is deliberately postponed until the rest of the shell is stable, so that the injection mechanism is built once, on settled foundations, rather than retrofitted. Safe mode itself works correctly today (see "Wired capabilities") — only its visibility is pending.
- **Plugin uninstall / disable** 🕓 **deferred on purpose** — see the planned note in "Features" above. This waits on an upstream *disable* semantic rather than on shell work: today the only two available behaviours are "silently reverted on next cold start" and "irreversibly deleted".
- **Stand-alone runtime bundle (Phase 2)** 🕓 **deferred with a trigger** — no code. The threshold and the prerequisite refactor are written down in [`docs/dev-plan-cli-distribution.md`](docs/dev-plan-cli-distribution.md) §4: it starts only once a first consumer outside this repository appears, or when the H3-a runtime-update transaction / H2-a compatibility matrix is opened.

## Testing

The headless gate runs without a display and without the 300 MB assembled runtime (INV-6):

```sh
cargo test -p dsh-contracts -p dsh-host -p dsh-host-cli
```

Integration tests spawn a real Node process running `scripts/mock-harness.mjs`, so they need a Node.js binary on `PATH` (override with `DSH_TEST_NODE`) and skip themselves cleanly when none is found. Failure modes — startup failure, missing URL, port-in-use retry, post-ready crash — are injected through `mock-harness.mjs` argv and environment variables rather than mocked in Rust. `scripts/fault-inject.mjs` additionally verifies orphan-process cleanup and exit-code attribution against `dsh-host-cli`.

### Verification gates

Some of the claims in this file cannot be checked by the compiler, because the thing being checked straddles a language boundary or is a property of the shipped files rather than of a function. Each of those claims has a gate:

| Command | What it actually protects |
|---------|---------------------------|
| `npm run gate -- ipc-surface` | Command definitions ↔ `generate_handler!` registration ↔ page `invoke`/`listen` ↔ `local_page` targets ↔ `#[allow(dead_code)]` registrations. `src-tauri` is an rlib, so `dead_code` never fires for a `pub` command nobody calls — this is the only thing that catches "written but never wired". |
| `npm run gate -- shell-pages` | Every shell page's inline script is executed in a DOM shim and **every button is clicked**. Catches `getElementById` returning `null` (which aborts the rest of the script and silently kills *every* listener on that page) and buttons left in the HTML with no listener attached. |
| `npm run gate -- harness-inject` | The Harness-page injection script's DOM behaviour, including a **falsifiability check**: the script is reverted to upstream's behaviour and the assertions are required to go red. |
| `npm run gate -- patches` | `patches/<target>/` and the tier manifest in `scripts/patch-layers.mjs` agree — checked **for every channel** (`next` and `alpha`), because a single-target check would let the other line's patches go unregistered or keep a stale version segment. Every patch filename must still yield a derivable package name; the manifest is indexed by package name, so adding a channel does not touch it. |
| `npm run gate -- targets` | The DSH build-target table itself (`scripts/dsh-targets.mjs` — not to be confused with the `target` gate): channel ↔ target ↔ pinned upstream version, version → target derivation, and the hard rule that an **unknown pre-release channel must not fall back** to the default target (a silent fallback would ship a package whose version names one line and whose runtime is the other). Pure logic, no network. |
| `npm run gate -- prune` / `npm run gate -- variants` | The two prune rules that shape the shipped `node_modules` tree: which dev-artifact directories are safe to delete (content, not name — `yaml/dist/doc` is a runtime path), and which foreign-platform native variants must go before linuxdeploy scans the AppDir. Both carry a falsifiability check against the previous rule. |
| `npm run gate -- version` | The version is identical in `package.json` (single source of truth), `tauri.conf.json` (inherits it), and `Cargo.toml` (synced by script); on a tag build it additionally checks **the tag matches the version**. A mismatch makes the installer claim a different version, and the updater's version comparison decides whether to offer an update based on it — one mistake affects every installed user. |
| `npm run gate -- commits` / `npm run gate -- changelog` | Self-tests for the changelog generator and its commit parser. A generator that breaks and **silently emits an empty changelog** is worse than no generator: the release page would read "nothing changed". |
| `npm run gate -- target` | The build host and the packaging target are the same platform/arch — checked before 300 MB of runtime gets assembled into the bundle. |
| `npm run gate -- release-workflow` | The release workflow's own silent failure modes: `tauri-action` inserts its own `build` and `--` (so `tauriScript` must not carry either), and shell variables must be `${braced}` when followed by non-ASCII punctuation (macOS bash 3.2 otherwise swallows it into the variable name). Both turned the first `v0.1.0` release fully red while every local gate stayed green. Since 2026-09-24 the CLI checks are **direction-reversed** for the retired publish lane: the `cli` / `cli-publish` jobs must be **absent**, and `gh release upload` is judged **by its object** — uploading `dist/portable/*` is allowed (the three portable assets are part of the expected 13), uploading `dist/cli/*` is red. Meanwhile the `dsh-host-cli` crate, the packaging guard, and the `target/debug/` consumers must all still be present — "cancel the publish" and "delete the crate" are different decisions, and the guard's fixtures prove both directions. |
| `npm run gate -- release-assets` | **The expected release asset manifest (13 items).** Enumerates each asset **by name pattern** rather than counting: 10 from `tauri-action` (installers, `.sig` sidecars, the macOS updater bundle, `latest.json`) plus 3 portable ones. Added because the count 13 lived only in prose — a promise, not an assertion — and F13 slipped through every green gate by producing 10. Run `node scripts/verify-release-assets.mjs --check-release <tag>` after a publish to diff a real Release against the expected list. ⚠️ The patterns are taken from **measured** Release output, not inferred from `tauri.conf.json`: the bundler renders `DSH Desktop` as `DSH.Desktop_<ver>_x64-setup.exe` (dot-separated product, underscore-separated version) and the macOS updater bundle carries **no version segment**. A fixture feeding the hyphenated spelling must fail. |
| `npm run gate -- cli-package` | The CLI packaging lane (`scripts/package-cli.mjs`): artifact names derive from `package.json` + the target triple (never hand-written), the `.sha256` sidecar is in the format `sha256sum -c` actually reads, and the archive reads back byte-identical with its executable bit intact. Also renders the release-notes table idempotently, and carries falsifiability fixtures — a tampered extraction, a missing executable bit, a mismatched sidecar and a missing archive must all go red. |
| `npm run gate -- portable-package` | The portable packaging lane (`scripts/package-portable.mjs`): artifact naming, `.sha256` sidecar shape, and "extract a zip with the right command for the platform" — the publishing job runs on ubuntu while the archive under verification is a Windows-produced `.zip`, so an unconditional `spawn powershell` made that verification fail every time. The real-packaging fixtures (a missing `WebView2Loader.dll`, an undersized runtime tree) need PowerShell and therefore run on Windows only; the extraction-command rule is pure logic with the platform as a parameter, so one run covers both branches. |
| `npm run gate -- harness-entry` | The shell entry's call-convention compatibility with upstream's `dsh` CLI: upstream 0.1.5-rc.1 turned the CLI into `if (import.meta.main) runCli()`, so a wrapper that **imports** it must call the exported `runCli()` or the process exits 0 silently. Also pins the macOS parent-death watchdog — installed by the entry **and** by `mock-harness.mjs`, because fault injection's mock mode replaces the entry entirely. Carries a falsifiability check. |
| `npm run gate -- profile-names` | No profile literal equals the official reserved name `desktop` (case-insensitive) — the official desktop app claims that profile for itself. Also pins the two contract anchors (`SAFE_MODE_PROFILE` stays `desktop-safe-mode`, `HARNESS_CLI` stays the bare `web`). Carries a falsifiability check. |
| `npm run gate -- claims` | README ↔ `AGENTS.md` claim discipline: phrases that `AGENTS.md` §7 forbids must not appear in either README, the five status words must be present in all three files, and every debt row in the §7.2 table must be registered. Carries a falsifiability check built from the pre-fix wording. |
| `npm run gate -- drift` / `npm run gate -- drift --self-test` | Whether either channel has fallen behind **its own** npm dist-tag — `next` against the `next` tag, `alpha` against the `alpha` tag. Fails on a minor-version or pre-release-stage gap, merely warns within the same stage, and prints `SKIP` (not "verified") when the registry is unreachable. The live check runs on a nightly schedule; CI runs only its self-test. |
| `npm run report:patches` | Patch health report merging the layer/retire-condition table with the actual per-patch `applied/skipped/failed` recorded in `MANIFEST.json`. Reports — never fakes "applied" when the manifest is absent. |
| `npm run check:patch-applicability` / `--target=<v>` | Pre-flight for an upstream bump: which tracked patches still apply to a target version, and at which hunk they break. ~4 MB download, no 300 MB assembly. Zero external binaries (Node `fetch` + `zlib` + bundled tar reader). |
| `npm run fault-inject` | Orphan-process cleanup and exit-code attribution against a real `dsh-host-cli` binary (10 assertions). |
| `npm run smoke:headless` / `npm run smoke` | Layered smoke: L1 headless (spawn → ready → serving → clean exit, no orphans) and L2 GUI launch. |
| `npm run verify:fast` / `npm run verify:full` | The orchestrator (`scripts/gates.mjs`) over the single gate list in `scripts/gate-manifest.mjs`. It **fails when a tier resolves to zero steps** — a list that silently empties itself has twice passed for green in this repository — and `npm run gate -- gates` keeps every self-test-capable script either registered or explicitly exempted with a reason. `fast` = the `fast` tier + `cargo test --tests`; `full` adds doc-tests. |
| `npm run verify:sentinels` / `npm run verify:all` | The two live network sentinels (`npm run gate -- drift`, `npm run gate -- update-channel`) grouped, deliberately outside `verify:fast` because they go red on external state; `verify:all` = `verify:full` + `verify:sentinels`, i.e. everything this repository can check locally before a release. |

`npm run gate -- shell-pages` does not replace looking at the pages: it does not render, lay out, or run CSS. It answers one narrow question — after a page's script finishes loading, is every listener actually attached.

## Notes

- `node_modules/`, `harness-deps/`, `src-tauri/target/`, and `src-tauri/resources/` are gitignored; `resources/` is generated by the build script to avoid repository bloat.
- On fresh checkouts without bundled resources, run `npm run bootstrap` (or `node scripts/stub-tauri-resources.mjs`) before running `cargo check` or `cargo test` to generate dummy resources for Tauri's compile-time validation.
- **Updater endpoint & signing key** — the updater reads releases from **this** repository and verifies them against **this project's own** minisign public key. The operational details (where the private key lives, how CI receives it, what breaks if it is lost) are in [Auto-update and the signing key](#auto-update-and-the-signing-key).

## Auto-update and the signing key

The updater endpoint is **per runtime channel**: each channel owns a rolling release (`updater-rc`, `updater-alpha`) that carries a single `latest.json`, and `tauri.conf.json` → `bundle.createUpdaterArtifacts` is `true`, so `npm run build` emits the signed artifacts **and** that manifest. The URL baked into a build is injected at build time by [`scripts/updater-manifest.mjs`](scripts/updater-manifest.mjs) — the only place the endpoint is ever constructed — so the update source and the bundled runtime line cannot disagree. The default in `tauri.conf.json` is the `rc` channel.

> `latest.json` has to be among the release assets — **without it, auto-update is broken**. The release workflow (below) has `tauri-action`'s `uploadUpdaterJson` produce and upload it; if you build with `npm run build` and upload manually, do not forget this file.

Update integrity rests on a single minisign key pair:

| Item | Where it is |
|------|-------------|
| Public key | `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` (safe to commit — it only verifies) |
| Private key | `~/.tauri/dsh-desktop.key` — **never commit**, never copy into the repository |
| Offline backup | `~/.tauri/backup/dsh-desktop.key.<timestamp>`, with the matching `.pub` beside it |
| CI access | GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY` on `wang-yi-bit64/dsh-desktop`, used **without a password** |

A build without signing credentials still produces a bundle, but such a bundle cannot be installed by an already-released client — the signature check rejects it. CI therefore verifies the secret exists *before* starting the expensive build and fails early with an explicit `::error::` when it is missing, rather than discovering the problem at the end.

- **No OS-level code signing or notarization** ([ADR-046](docs/adr/046-no-code-signing.md)): the minisign key above is the **only** integrity layer this project signs. Windows installers are not code-signed with an Authenticode certificate, and macOS bundles are not notarized with a Developer ID. This is an **accepted boundary, not a pending task** — the project will not wire up certificates.
- Expected first-run friction, and what to do about it: on macOS, right-click → Open (or allow the app under *System Settings → Privacy & Security*); on Windows, SmartScreen may show "unknown publisher" — click *More info → Run anyway*. Verify your download against the SHA-256 published in the release notes.

**Losing the private key is unrecoverable for existing users.** The public key is compiled into every shipped binary; a new key pair means a new public key, and installed clients will keep rejecting updates signed by it. Treat `~/.tauri/dsh-desktop.key` as release-critical infrastructure rather than as a local developer file.

## Versioning & Release

**The single source of truth for the version is `package.json` → `version`.** `src-tauri/tauri.conf.json` writes `"../package.json"` and inherits it natively (the Tauri schema explicitly allows a path to a `package.json`), so it stores no second copy; `Cargo.toml`'s workspace version is synced by script because Cargo cannot read `package.json`.

The bump rule follows [Conventional Commits](https://www.conventionalcommits.org/) and is **executable** rather than a convention people are asked to remember:

| Commits since the last tag | Bump | Example |
|---------------------------|------|---------|
| Any breaking change (`!` or a `BREAKING CHANGE:` footer) | `major` | 0.3.1 → 1.0.0 |
| Any `feat` | `minor` | 0.1.0 → 0.2.0 |
| Any `fix` / `perf` | `patch` | 0.2.0 → 0.2.1 |
| Only `docs` / `chore` / `ci` … | **no release** | Nothing in the shipped product changed |

```bash
npm run version:show                        # current version, latest tag, suggested bump
npm run version:bump -- auto --dry-run      # preview only, writes nothing
# ★ required before tagging since 2026-09-11: everyday commits run no CI and smoke is
#   manual, so these dispatches are the only chances your commit gets to pass
#   cargo test / clippy (CI) and the real-process smoke (Smoke).
gh workflow run ci.yml --ref main                   # static gates + clippy + unit tests
gh workflow run smoke.yml --ref main -f scope=full  # real resources + bundle + L2 smoke
gh run watch                                        # wait for both to go green
npm run version:bump -- auto --commit --tag # bump + regenerate CHANGELOG + commit + local tag
git push origin main:main                   # step 1: the branch
git push origin "<tag>"                     # step 2: the tag explicitly (triggers release)
# ⛔ Never use --follow-tags: it also pushes annotated tags that exist locally but not
#    remotely, regardless of age. After a remote tag is cleaned up, a stale local tag of
#    the same name gets resurrected by it — and pushing a v* tag re-triggers release.yml
#    (see docs/release-runbook.md §8.6).
```

> Skipping those dispatches is not cosmetic: `release.yml`'s preflight only runs
> second-scale static gates, so a commit that never passed the three-platform matrix or a
> smoke run will be packaged and published without anything catching it. For a quick check
> use the default `scope=l1` (seconds, no windows); use `scope=full` to mirror a release.

`--commit` also **regenerates the matching `CHANGELOG.md` section inside the same commit** — the version and the changelog belong to one release, and splitting them across two commits all but guarantees a tag pointing at the commit that has the version but not the changelog, leaving `CHANGELOG.md` permanently one version behind. `--tag` creates a **local** tag only; whether to push it is a human decision.

**The changelog is derived from git history** (`npm run changelog:write` / `changelog:notes`). The in-repo `CHANGELOG.md` and the GitHub Release body come from the same data and the same rendering code, so they cannot contradict each other. Two hard rules: an unrecognised commit type (such as the historical `debug(ci):`) lands in "Other" rather than being **silently dropped** (dropping makes the changelog lie by omission), and breaking changes appear **both** in the pinned section and under their own type.

> Why not GitHub's built-in `--generate-notes`: it summarises **merged PRs**, and this repository pushes straight to `main` (`gh pr list --state all` is empty). Measured output was a single line, `**Full Changelog**: …`, with zero entries.

### Runtime channels (next / alpha)

The upstream runtime the shell bundles is maintained on **two channels in parallel**. Each channel pins its own `@deepseek-ai/dsh` version and owns its own patch set (`patches/<target>/`) and vendored override packages (`packages/<target>/`):

| Target | Upstream line (`upstreamDistTag`) | Pinned DSH | Desktop suffix (`publishChannel`) | Desktop version shape |
|---------|---------------|-----------|-------------------------|-------------------------|
| `next` (default) | npm `next` dist-tag (rc stage) | `0.2.2-rc.5` | `rc` | `<x.y.z>-rc.<n>[+<w>]` |
| `alpha` | npm `alpha` dist-tag (early preview of the next minor) | `0.2.3-alpha.4` | `alpha` | `<x.y.z>-alpha.<n>[+<w>]` |

> **The desktop version is a *composite*, not a copy of the upstream version.** Since [ADR-061](docs/adr/061-synthetic-version-model.md) it is `<upstream exact version>.<n>[+<w>]`: the three core segments **and the whole upstream pre-release tag** (`rc.2`, `alpha.1`) are copied verbatim, `<n>` is **this repo's** build sequence (counted per upstream version: max(n) + 1 over the ledger's `builds[]`), and `+<w>` is a human-readable batch label that **never** participates in ordering. So a build on the `next` target — whose upstream is an `rc`-stage version — gets a desktop version like `0.2.0-rc.2.<n>`, not `0.7.x`. The column above therefore shows a **shape, not a value**: a concrete number there would drift the moment the anchor moves, and nothing guards it. ADR-057's cross-channel monotonicity requirement (an alpha-tagged build must sort above the highest rc-tagged one) **stays in force** — `x.y.z` comes from upstream while `<n>` is ours, so it is satisfiable; its old numeric illustration (`0.7.3-alpha.1 > 0.7.2-rc.1`) was an old-model consequence and is void.

**Two different "channel" names — do not conflate them.** Each target carries `upstreamDistTag` (which upstream npm dist-tag to assemble from — an upstream fact you cannot rename; renamed from `channel` on 2026-10-09, because the old name read as "this repo's release channel") and `publishChannel` (the desktop tag's pre-release suffix — this repo's own naming). Upstream's `next` dist-tag currently points at an `rc`-stage version, so the desktop suffix is `rc` while the target key stays `next`. Forcing them to be the same string means that renaming the desktop suffix would send the drift sentinel looking for an upstream `rc` tag that does not exist, silently falling back to `latest`. The word "channel" now refers **only** to the desktop channel (`stable` / `rc` / `alpha`, derived from the version suffix).

> ⚠️ **The target key does not tell you which upstream version is pinned.** A target's `upstreamDistTag` is the upstream dist-tag it is *defined against*; what this repo actually pins is owned by **`harness-locks/dsh-releases.json`** (one in-service key per target) — the target table's `dshVersion` is only the **assembly anchor** (it answers "which patch directory to use"), and the two have historically diverged. As of the 2026-12-06 dual-line promotion: `next` pins `0.2.2-rc.5` and `alpha` pins `0.2.3-alpha.4` (the two lines need not share an upstream minor; they briefly did on 2026-11-08, when next pinned `0.2.2-rc.1`). Read the ledger for the authoritative pinned version; never infer it from the target key.

The desktop version's **pre-release suffix is `publishChannel`** — and under the composite model it is the **upstream's own** pre-release identifier, preserved verbatim: a `next` build (whose upstream is an `rc`-stage version) is `<x.y.z>-rc.<n>`, an `alpha` build is `<x.y.z>-alpha.<n>`. The release workflow derives the build target from the tag itself (`scripts/dsh-targets.mjs --channel-of`), so **the tag suffix chooses the runtime** — there is no second channel declaration to keep in sync. A tag with no known suffix (say `beta`) **fails the release** rather than falling back to the default target: a silent fallback would produce a package whose version says one line while its runtime is another, and that mismatch would only surface after users installed it. ⚠️ The old `-next.1` suffix is **no longer valid input** — it was retired with the 2026-10-09 rename, and the composite model never produces it.

To assemble a channel locally, pass `--dsh-target` (defaults to `next`):

```bash
npm run prepare:harness -- --dsh-target=alpha
```

> Each runtime channel reads **its own** rolling manifest, so a build reaches the users of **that** channel. The old single endpoint `releases/latest/download/latest.json` was retired: GitHub's "latest release" excludes pre-releases by construction, and every version in this repository is a pre-release, so it returned a version lower than any 0.6/0.7 build — **not a single update was delivered between 2026-09-15 and that change**. ⚠️ Builds released *before* the change baked the old endpoint into their binaries; they cannot auto-update and need one manual install of a newer build. `updater-rc` / `updater-alpha` are **update-channel carriers, not installable versions**.

### Release workflow

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | any PR / manual (deliberately **not** on `push`) + daily cron (`41 2 * * *` UTC, schedule-only so silent regressions on an idle main still surface — see ADR-030) | Three-platform `test` (static gates + clippy + unit tests) + doc-tests (cron leg). No resource assembly, no bundling, no smoke. |
| [`.github/workflows/smoke.yml`](.github/workflows/smoke.yml) | **manual only** (`workflow_dispatch`) | Smoke testing on demand, tiered by `scope`: `l1` (mock resource tree L1 + optional fault injection), `assembled` (assemble the real resource tree, then L1 on it), `full` (also bundle installers + L2 GUI smoke + size report). Publishes nothing. |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | **push a `v*` tag** / manual with a tag | `preflight` (version↔tag consistency, runtime-channel resolution, second-scale static gates) → three platforms build in parallel, **create/update the GitHub Release** and upload installers, `.sig` signatures and `latest.json` |

- **No CI on everyday commits**: `ci.yml` no longer listens on `push` (nor on tags — bundling has exactly one producer, `release.yml`). Static gates plus unit tests are what a commit needs for fast feedback; assembling 300 MB of runtime, bundling and launching windows are too expensive to hang off every commit.
- **Smoke testing is manual**: the L1/L2 smoke jobs **moved out of `ci.yml` into the dedicated `smoke.yml`**, triggered only by `workflow_dispatch`. Keeping the capability while dropping the automation is the point — runnable when you need it, not consuming minutes on every push. Three `scope` values map to three cost tiers; `gh workflow run smoke.yml -f scope=l1` is the CLI equivalent. It reuses the same scripts and assertions as before, so this is a move, not a second set of criteria.
- **Tags trigger releases, not `main` commits**: a release is a one-shot, irreversible act. A tag is an explicit, single declaration of intent; auto-releasing every commit would turn "publishing" into a background action requiring no decision. The manual trigger exists to **re-run the same tag** after a failure, since deleting an already-published tag is destructive.
- **Bundle types are declared explicitly per platform**: `nsis` on Windows, `app,dmg` on macOS, `deb,appimage` on Linux. This deliberately does not rely on `bundle.targets` in `tauri.conf.json`, which lists only the Windows-only `nsis`.
- **Everyday commits trigger no CI**: `ci.yml` no longer listens on `push` (and never on tags — bundling has exactly one producer, `release.yml`). A non-tag commit gets fast feedback from the `pr` run when it comes in as a pull request; the `build` job (300 MB resource assembly + three-platform installers) is expensive enough that running it per commit is not worth it, so it is reserved for manual runs. Use **Run workflow** (or `gh workflow run ci.yml`) to execute the full matrix on demand.
- **Boundary with CI** (restated 2026-09-11): the release workflow does **not** re-run the full Rust test matrix — `preflight` runs only second-scale gates so it can fail before assembling 300 MB of runtime. ⚠️ Because `ci.yml` no longer fires on `push to main`, and smoke is manual, the old assumption "the tagged commit was already green" no longer holds automatically, and `preflight` cannot see runtime behaviour. **Dispatch the CI workflow (static + unit tests) and the Smoke workflow (smoke), wait for both to be green, then tag.** Tagging a commit that never ran the gates is a risk Release will not catch — a deliberate, accepted boundary.

## Harness page injection

The shell injects a small script into every Harness page load through Tauri's `initialization_script` — the equivalent of an Electron `preload` script. It runs before the document is parsed, on every top-level navigation, and it self-guards by origin, so the shell's own local pages (`index.html`, `error.html`, `updates.html`, …) and sub-frames are untouched.

Two consequences deserve to be stated explicitly, because an earlier version of this document got them wrong:

1. **`window.*` globals *can* be defined on the Harness page.** This document used to claim the opposite ("a Tauri webview has no preload or initialization script"). That was a wrong mechanism claim. The directory-picker rule it was used to justify still stands, but for reasons that are actually true — see the picker section above.
2. **The channel is one-way: shell → page.** State is pushed with `webview.eval()`, so **no** IPC command is exposed to the Harness remote origin. Anything that would need the reverse direction is deliberately not built.

Current consumer: the phone status indicator (`src-tauri/frontend/harness-ui-inject.js`, pushed by `src-tauri/src/harness_ui.rs`). Its DOM-side behaviour is covered by a headless self-test built on a minimal DOM shim:

```sh
npm run gate -- harness-inject
```

That suite also carries a **falsifiability check**: it reverts the script to upstream's behaviour — which leaks the indicator into the sidebar in an unrendered state — and requires the assertions to go red. If they don't, the gate fails. A test that cannot fail is decoration, not a defence.

## Bundle Size & Expectation Management

Installer size is dominated by the **bundled Node.js runtime plus the full Harness dependency tree**; the shell (Rust/Tauri) itself contributes little. This is not a "bloated shell" problem — it is the unavoidable cost of the "zero host dependencies" promise. Stating that premise is more useful than quoting one vague MB figure.

Size data is collected by `scripts/report-bundle-size.mjs` after a build and written to the CI job summary, so the numbers in this README cannot silently drift. Three distinct measurements:

| Measurement | What it is | What drives it |
|-------------|-----------|----------------|
| Shell binary | `src-tauri/target/release/*.exe` (unpackaged) | Rust dependencies and LTO settings; unrelated to Harness |
| Installer | NSIS `*-setup.exe` | Shell binary + compressed resource tree |
| Resource tree | `src-tauri/resources/` (uncompressed) | Node runtime + `harness/node_modules` dependency tree; **the dominant term** |

> For actual values, run `node scripts/report-bundle-size.mjs` after `npm run build` (or check the CI build job summary). This README intentionally does not maintain hand-written numbers that go stale.

If significant slimming is needed, the lever is reducing what gets packaged into `resources/` (see [`docs/harness-packaging-and-compatibility.md`](docs/harness-packaging-and-compatibility.md)) — not changing Tauri-side configuration, whose effect on the total is single-digit MB.

## Windows Packaging Notes

Three defects previously caused a Windows build to produce an installer whose app never started. All are fixed; this section records the root causes so they are not reintroduced.

- **`\\?\` verbatim paths must never reach the Node child process.** Tauri's `resource_dir()` derives from `current_exe().canonicalize()`, which on Windows returns an extended-length path (`\\?\D:\…`). Concatenating that into the Node entry script makes the CJS loader resolve it back to the bare drive (`D:`) and `lstat` fails with `EISDIR: illegal operation on a directory, lstat 'D:'`. `Layout::resolve` in [`crates/dsh-host/src/paths.rs`](crates/dsh-host/src/paths.rs) strips the prefix at the single point where all derived paths are built, so no call site can leak it.
- **The `prepare:harness` idempotency fast path validates the full bundle manifest.** It previously checked only three files, so a `resources/` tree missing `bin/` or `plugin-safety-guard.mjs` was accepted as complete and the build was skipped. `plugin-safety-guard.mjs` is imported directly by `harness-node-entry.mjs`, so a package missing it cannot start Harness at all; a missing `bin/` also makes `cargo build` fail on the `resources/bin/*` glob. The completeness check now mirrors `tauri.conf.json` → `bundle.resources`.
- **`shell == None` still goes through `harness_env`.** `Launcher::execute` previously handed the raw `capture_shell_environment()` result to the child, so contract variables such as `DSH_HOME` were never injected. Harness then fell back to `~/.dsh`, writing mutable state outside `app_data_dir` (an INV-1 violation). The GUI and CLI paths now both inject the contract environment.

Separately, the workspace directory picker must go through the Host seam and never a renderer global bridge. This used to be justified by "a Tauri webview has no preload or initialization script, so no `window.*` global can exist" — **that mechanism claim was wrong** (Tauri's `initialization_script` is the preload equivalent, and this repository now uses it to inject the phone status indicator). The rule still holds, for reasons that are true: a `patch-package` patch once rewrote the native picker to call `window.dshDesktopDirectoryPicker.pick()`, a global that **nothing ever defined**, so importing a project always failed with "无法打开文件夹 / DSH Desktop directory picker bridge is unavailable". And even with injection available, routing the picker through the page would require opening an IPC entry point for the Harness **remote origin**; injection is deliberately used only for the one-way **shell → page** direction. The patch is gone and the stock path is restored: the client calls `ctx.uiWorkspace.pickDirectory()` → the Host `ctx.directoryPicker` seam → the Win32 `IFileOpenDialog` opened inside the Harness process. `assertPickerSurfaceIsHostBacked()` in `scripts/prepare-harness.mjs` verifies this after patches apply and fails the build otherwise.

To build a real installer, `npm run tauri build` downloads the NSIS toolchain on first use; on networks that cannot reach GitHub releases the bundling step fails with `timeout: global` even though the `.exe` and resources have already been produced successfully.

## Security Notes

- **Dependabot / RUSTSEC-2024-0429 (GHSA-wrw7-89jp-8q8g)** — `glib 0.18.5` is flagged for an unsoundness in `glib::VariantStrIter`. It is a **Linux-only, transitive** dependency pulled in by Tauri's GTK3 backend, and our codebase never invokes the affected API. The fix will be automatically resolved once upstream Tauri migrates to gtk-rs 0.20+.
- **`zip` advisories — resolved on 2026-10-31, kept here as a record.** `zip 4.6.1` was flagged by four advisories: GHSA-m665-v7pm-7grj / CVE-2026-115905 (`<= 9.0.4`, critical — a parser differential where `ZipArchive` trusts the central directory while `ZipStreamReader` extracts by the local file header, so one archive can present different names/contents to an auditor and an extractor) plus RUSTSEC-2026-0367 / 0368 / 0369 (extraction-side: SUID/SGID bits preserved, symlink targets escaping the destination, Unix permissions applied through symlinks). Both `Dependabot` alerts (one per manifest: `Cargo.lock` for the transitive copy, `crates/dsh-host/Cargo.toml` for the direct one) were retired by upgrading **both** consumers: `dsh-host` now declares `zip = "9.0.5"` (the patched floor) and `tauri-plugin-updater` moved `2.13.0 → 2.14.1`, which is the release that switched its requirement from `zip ^4` to `zip ^9`. The lockfile now carries `zip 9.2.0` as its only version. `cargo-deny`'s `ignore` entries for the three RUSTSEC advisories were **deleted** rather than kept, because keeping an exemption whose condition no longer exists is how a red scan gets silenced later by accident.
- **RUSTSEC-2026-0370 / 0371 / 0372 (`zvariant` / `zbus_names` / `zvariant_derive` unmaintained)** — all three crates were folded into `zbus` 6.0.0 (becoming its `wire` module, its `names` module and built-in derives), so the advisories carry `patched = []`: there is no "fixed" version, only "replace the dependency". `zbus 6.0.0` is published, but both crates that pull 5.x in still declare it — `notify-rust 4.18.2` requires `zbus ^5` and `tauri-plugin-single-instance` requires `zbus ^5.9` (checked against the crates.io sparse index on 2026-10-18), so no version constraint of ours can retire them. They are `informational = "unmaintained"` with **no known defect or security impact**, and each chain is gated by its own `cfg`: the `notify-rust` chain reaches **non-macOS Unix targets** (`cfg(all(unix, not(target_os = "macos")))` — Linux plus BSDs, though this repository only builds Windows, macOS and Linux), and the `tauri-plugin-single-instance` chain is **Linux-only** (`cfg(target_os = "linux")`). Same shape as RUSTSEC-2024-0370: the rationale lives in the `deny.toml` ignore entries and disappears once the middleware moves to `zbus 6`. These advisories were **reported on 2026-10-16 and entered the advisory database on 2026-10-17**; they began failing `main`'s scheduled CI on their own — no repository change was involved.
- **Diagnostics bundles are redacted before they are written, not after.** The export path exists for the "please send me your logs" workflow, and users composing that message by hand will not strip credentials first — a raw `harness.log` is **not** a redacted artifact: only the harness output stream is scrubbed, only for recognised credential shapes, and path user names / UNC hosts survive on purpose because they are what makes a log useful locally (`app.log` and `desktop.log` get no scrubbing at all). Every text entry therefore passes through the redaction rule table owned by `crates/dsh-host/src/diagnostics_export.rs` (launch token, `dsh-auth-*` cookies, user-name path segments, API-key shapes, proxy credentials — the table, not this list, is the authority on the rule count) **before** being written into the archive, and each rule's hit count is recorded in the bundle's `README.txt` and in the command's return value, so "was anything actually redacted?" is a checkable fact rather than a promise. The rules have both positive cases (the original value must not survive) and negative cases (version numbers, ports, `E`-codes and package names must **not** be mangled — a bundle with its version numbers blanked out has no diagnostic value). Nothing is uploaded anywhere; the archive stays on disk until the user chooses to send it.

## Acknowledgements

This project is an independent, from-scratch rebuild — it is **not** a fork of `dataelement/dsh-desktop`. Credit where due:

- [DataElement](https://github.com/dataelement) built the original Electron-based `dsh-desktop` wrapper whose behavior this shell intentionally mirrors; the project name is carried over from that repository as its Rust/Tauri successor.
- [DeepSeek Harness](https://github.com/deepseek-ai/dsh) (npm package `@deepseek-ai/dsh`) is the actual product this shell hosts — the shell only manages its lifecycle and window.
- Both are third-party projects with their own licenses; this repository's [MIT license](LICENSE) covers the Rust/Tauri shell code in this repository only.

Project author: [wang-yi-bit64](https://github.com/wang-yi-bit64).
