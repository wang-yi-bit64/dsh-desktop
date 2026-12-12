#!/usr/bin/env node
// Stub src-tauri/resources/ for CI jobs that must COMPILE src-tauri (cargo
// test/clippy --workspace) but must NOT assemble the 300MB Harness runtime.
//
// tauri-build copies every `bundle.resources` glob into the target dir during
// build.rs, and fails when any glob matches nothing. `src-tauri/resources/` is
// gitignored because it normally holds the full assembled runtime produced by
// `prepare:harness` (bundled node + harness/node_modules). In a clean CI
// checkout none of it exists, so compiling src-tauri fails.
//
// This script mirrors ONLY the git-tracked static assets from build/ (brand
// gifs, wrapper entries, patch layer) plus empty node/ and harness/node_modules/
// dirs and a stub MANIFEST.json — enough for tauri-build's resource globs to
// resolve and the crate to compile. It is intentionally NOT the real runtime;
// `prepare:harness` still produces that for bundling (CI build job) and for real
// `npm run dev/build` runs. `npm run bootstrap` = this script + `cargo check`.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = join(root, 'build')
const resources = join(root, 'src-tauri', 'resources')

// Safety rail for `npm run bootstrap`: this script wipes resources/ wholesale,
// so running it after a real `prepare:harness` would destroy the assembled
// 300 MB runtime. A real tree has a node binary AND the @deepseek-ai tree;
// the stub only ever has .gitkeep placeholders. --force is the explicit
// opt-in for "I really mean to throw the assembled tree away".
const force = process.argv.includes('--force')
const nodeBinary = join(resources, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
const looksAssembled =
  existsSync(nodeBinary) && existsSync(join(resources, 'harness', 'node_modules', '@deepseek-ai'))
if (looksAssembled && !force) {
  console.error(
    '[stub-tauri-resources] src-tauri/resources/ 看起来是一棵真实的组装树' +
      '（有 node 二进制与 harness/node_modules/@deepseek-ai）。\n' +
      '  拒绝用编译桩覆盖它——那会删掉 300MB 运行时。\n' +
      '  如果确实要丢弃，重跑并加 --force；只编译请直接 cargo check。'
  )
  process.exit(1)
}

rmSync(resources, { recursive: true, force: true })
mkdirSync(join(resources, 'node'), { recursive: true })
mkdirSync(join(resources, 'bin'), { recursive: true })
mkdirSync(join(resources, 'harness', 'node_modules'), { recursive: true })

// tauri-build resolves each bundle.resources glob and fails when a glob
// matches nothing; empty dirs are ignored by glob, so drop a placeholder file
// in each of the runtime dirs (node/, bin/, harness/node_modules/) that would
// otherwise stay empty in a compile-only stub.
writeFileSync(join(resources, 'node', '.gitkeep'), '')
writeFileSync(join(resources, 'bin', '.gitkeep'), '')
writeFileSync(join(resources, 'harness', 'node_modules', '.gitkeep'), '')

// Git-tracked static assets (see git ls-files build/). prepare:harness copies
// exactly these from build/ into resources/ for bundling; mirror the same set.
const assets = [
  'harness-node-entry.mjs',
  'windows-child-process-hide.mjs',
  'plugin-safety-guard.mjs',
  'parent-death-watchdog.mjs',
  'dsh-desktop.patch.yml',
  'dsh-desktop-safe.patch.yml',
  'dsh-loader.gif',
  'dsh-loader-dark.gif',
  'app-icon.png',
  'logo-light.png',
  'logo-dark.png',
]
for (const file of assets) {
  const source = join(buildDir, file)
  if (existsSync(source)) cpSync(source, join(resources, file))
}

// tauri-build only checks glob match; a stub manifest is enough to compile.
writeFileSync(
  join(resources, 'MANIFEST.json'),
  JSON.stringify({ assembledAt: 'ci-stub', lockfileHash: 'ci-stub', pinned: {} }, null, 2) + '\n',
)

// CX-17 — 载荷根标记。`tauri.conf.json` 用 `resources/runtime/**/*` 收载荷，而 Tauri 的
// 资源 glob 匹配不到文件就让 build-script 失败；新 checkout 不带 python 载荷（合法），
// 一个永远存在的标记文件让 glob 始终可满足。Rust 侧的完整性判定不认这个文件。
mkdirSync(join(resources, 'runtime', 'primary-runtime'), { recursive: true })
writeFileSync(join(resources, 'runtime', 'primary-runtime', '.payload-root'), '')
