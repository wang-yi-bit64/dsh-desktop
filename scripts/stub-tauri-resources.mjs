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

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = join(root, 'build')
const resources = join(root, 'src-tauri', 'resources')

// `--force` 才允许丢弃非纯桩的已有树（真实 Harness 运行时/载荷）。必须显式解析，
// 否则 protectedTree 分支里的 `!force` 会抛 ReferenceError，且文档宣传的逃逸口永远失效。
const force = process.argv.slice(2).includes('--force')

// Git-tracked static assets (see git ls-files build/). prepare:harness copies
// exactly these from build/ into resources/ for bundling; the stub mirrors them.
const STUB_ASSETS = [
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

// Placeholder files a stub tree legitimately contains.
const STUB_PLACEHOLDERS = [
  'node/.gitkeep',
  'bin/.gitkeep',
  'harness/node_modules/.gitkeep',
  'runtime/primary-runtime/.payload-root',
]

function listFilesRel(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) listFilesRel(full, base, out)
    else out.push(relative(base, full).split('\\').join('/'))
  }
  return out
}

/**
 * A stub tree is "verified" only if BOTH hold:
 *  - MANIFEST.json says assembledAt 'ci-stub';
 *  - the tree contains *only* the stub files/placeholders — no extra payload.
 *
 * The content check matters: a developer can bootstrap (leaving the marker),
 * then stage the primary runtime into the same tree. The marker alone would
 * then authorize a wipe of the real runtime on the next bootstrap.
 */
function isVerifiedStub(dir) {
  const manifest = join(dir, 'MANIFEST.json')
  if (!existsSync(manifest)) return false
  try {
    if (JSON.parse(readFileSync(manifest, 'utf8')).assembledAt !== 'ci-stub') return false
  } catch {
    return false
  }
  const allowed = new Set([...STUB_ASSETS, 'MANIFEST.json', ...STUB_PLACEHOLDERS])
  try {
    return listFilesRel(dir).every((rel) => allowed.has(rel))
  } catch {
    return false
  }
}

const existing = existsSync(resources) ? readdirSync(resources) : []
const nonEmpty = existing.length > 0
const protectedTree = nonEmpty && !isVerifiedStub(resources)
if (protectedTree && !force) {
  console.error(
    '[stub-tauri-resources] src-tauri/resources/ 已存在内容，且不是一棵纯粹的编译桩' +
      `（${existing.length} 项，或含编译桩之外的载荷文件）。\n` +
      '  它可能是真实的 Harness 运行时、单独的 primary runtime 载荷，或一棵不完整的树；\n' +
      '  用编译桩覆盖会把这些内容删掉。\n' +
      '  确实要丢弃请重跑并加 --force；只想编译请直接 cargo check。'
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
for (const file of STUB_ASSETS) {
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
