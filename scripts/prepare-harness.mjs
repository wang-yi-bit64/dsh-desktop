#!/usr/bin/env node
/**
 * prepare-harness.mjs — assemble the bundled Harness runtime for Tauri.
 *
 * Steps:
 *   1. Stage a scratch install directory (harness-deps/) with the pinned
 *      @deepseek-ai/dsh release, the bundled Node.js runtime, pnpm, and the
 *      local desktop customization packages (vendor/).
 *   2. npm install (online) materializes the full dependency tree.
 *   3. patch-package reapplies the tracked desktop patches to node_modules.
 *   4. install-brand-assets injects the DSH Desktop logo into the Harness
 *      web frontend dist.
 *   5. Everything is copied into src-tauri/resources/ for bundling:
 *        resources/node/node(.exe)                 bundled Node.js runtime
 *        resources/harness/node_modules/...        full dsh dependency tree
 *        resources/harness-node-entry.mjs          wrapper entry
 *        resources/windows-child-process-hide.mjs  sibling of the wrapper
 *        resources/dsh-desktop.patch.yml           --patch layer
 *        resources/dsh-desktop-safe.patch.yml      --patch layer (safe mode, C10)
 *        resources/<pages & brand assets>
 *
 * The node_modules tree keeps its npm layout so `bin.js` resolves its
 * dependencies by walking upward from its own location.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CRITICAL_LAYER,
  auditPatchLayers,
  layerOf,
  listPatchFiles,
  packageNameFromPatchFile
} from './patch-layers.mjs'

// 构建目标（双通道）的单一事实源：DSH 版本、该目标的补丁目录与 vendored 目录。
import { DEFAULT_TARGET, packagesDirFor, patchesDirFor, resolveDshTargetArg, resolveTarget } from './dsh-targets.mjs'

// 打包目标守卫（见下方 `--target` 段）。import 模块级无副作用：
// verify-target.mjs 的 CLI 入口有「主模块」判定保护。
import { checkTarget, resolveExpectedTarget } from './verify-target.mjs'

// 瘦身逻辑单独成模块（含自测）：它的目录判据一旦写错，产出的是「能装上但起不来」
// 的安装包，且没有任何静态检查能发现——所以必须能独立跑断言。
import { pruneNodeModules } from './prune-harness-deps.mjs'

// 原生平台变体剪枝（musl / 非目标架构 prebuilds），单独成模块（含自测）。
// 它修的是「linuxdeploy 遍历 AppDir 内每个 ELF、撞上外来变体而打包失败」，见模块文档。
import { pruneForeignPlatformVariants } from './prune-platform-variants.mjs'

// 组装树的健全性检查（规则1 链接逃逸 / 规则2 插件裸导入）。同理必须能独立跑断言。
import { verifyNoEscapingLinks, verifyPluginBareImports } from './verify-harness-tree.mjs'

// 提交式 lockfile（npm ci）的纯逻辑层：路径推导 / inputs 一致性校验 / 家族钉死推导。
// 背景与设计见模块文档——2026-09-23 next 通道解析爆炸（>4GB 堆、30 分钟不收敛）的根治。
import {
  deriveFamilyPins,
  harnessLockInputsPathFor,
  harnessLockPathFor,
  lockInputsMatch,
  packageInstallDirs,
  referencedPackageNames
} from './harness-lockfile.mjs'

// MANIFEST 的 **v3 字段块**合成器（纯逻辑，带独立自测）。
// 为什么单独成模块：本脚本**在模块顶层就跑整趟组装**（npm ci → patch-package → 拷
// `resources/`），而这条路径在本机跑不起来（`koffi` 需要 CMake、原生 Rust 无法写盘）
// ⇒ 把合成逻辑留在这里，「形状自测」就只能靠一次真实组装触发 = 等于没有守卫。
// 见 `manifest-v3.mjs` 的模块文档。
import { RELEASE_TAG_ENV, composeReleaseManifestV3 } from './manifest-v3.mjs'

// 上游**精确**版本 → `patchTarget` + 本仓序号 `n` 的唯一产地（计划 2b/2e）。
import { readLedger } from './release-ledger.mjs'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = join(projectRoot, 'build')
const vendorDir = join(projectRoot, 'vendor')

// ---------------------------------------------------------------------------
// 构建目标：决定内置哪个上游 DSH 版本、用哪一套补丁与 vendored 覆盖包。
// 双通道（next / alpha）并存，见 [`dsh-targets.mjs`](./dsh-targets.mjs)。
//   next  → DSH 0.4.0-rc.2    （默认；桌面后缀 rc。2027-01-02 从 0.4.0-rc.1 推进，
//                               与上游 `next` dist-tag 实测一致）
//   alpha → DSH 0.4.1-alpha.2 （桌面后缀 alpha；2027-01-02 从 0.4.0-alpha.3 推进，
//                               与上游 `alpha` dist-tag 实测一致）
// ⚠️ 上面两行的版本号是**现状声明**，由 `verify:plan-facts` 的 C1 直接比对
//    `dsh-targets.mjs`（2026-10-08 起纳入；此前靠人工同步，已漂移过一次）。
// ⚠️ 目标键（`next`）是**上游 npm dist-tag 名**，与桌面 tag 的后缀（`publishChannel`，
//    见 dsh-targets.mjs）不是一回事——`next` 目标的桌面后缀是 `rc`。这里按**目标键**
//    选补丁/vendored/staging 目录，所以目录名仍是 `next`，不随桌面后缀改名。
// 每个目标有自己的 staging 目录（harness-deps/<target>/），因此两条线可以
// 交替组装、互不污染（同一目录会让幂等指纹在两条线之间来回失效）。
// ---------------------------------------------------------------------------
const dshTarget = resolveDshTargetArg(process.argv)
const target = resolveTarget(dshTarget)
const DSH_VERSION = target.dshVersion
const patchesDir = patchesDirFor(dshTarget)
const vendoredDir = packagesDirFor(dshTarget)
const staging = join(projectRoot, 'harness-deps', dshTarget)
const resources = join(projectRoot, 'src-tauri', 'resources')

const NODE_VERSION = '24.23.0'
const PNPM_VERSION = '10.34.5'

// 任务 0.3：连续两次运行，第二次必须因「输入未变」而跳过（lockfile hash
// 一致），保证构建可复现。`--force` 可跳过这一检查。
const forceRebuild = process.argv.includes('--force')

// 补丁失败策略：默认按 patches/LAYERS.md 的分级（functional 才中断构建）；
// `--strict` 让所有层都 fail-fast，等价于分级引入前的行为。
const strictPatches = process.argv.includes('--strict')

// `--check`：只校验 resources/ 是否就是本次目标的当前产物，永不组装。
// 供 `tauri.conf.json` 的 beforeDevCommand / beforeBuildCommand 使用——
// 那两个钩子在 tauri 内部触发，拿不到 workflow 里显式选的目标，若照旧组装就会
// 把刚组好的另一条线覆盖掉（见下方 `if (checkOnly)` 段的完整说明）。
const checkOnly = process.argv.includes('--check')

// 打包目标平台守卫：`--target=<platform>/<arch>`（例：`--target=win32/x64`）。
//
// 为什么这一步必须存在：本脚本会把**当前主机架构**的 Node 二进制组装进
// resources/node/。若构建主机与目标平台不一致，产出的安装包会内嵌错误架构
// 的 Node，在目标机上表现为「Harness 起不来」——根因在构建期，事后极难归因。
// 因此显式声明目标时先校验再组装，把事故前移到构建前一刻。
//
// 默认（不传 `--target`）不校验：本地开发机常常没有 rustc 在 PATH 上，
// 强制校验会让 `npm run dev` 莫名失败。CI 侧另有独立步骤跑自动推断校验。
const targetArg = (process.argv.find((arg) => arg.startsWith('--target=')) ?? '').slice(
  '--target='.length
)

// 补丁应用结果（由 applyTieredPatches 填充，buildManifest 消费）。
let patchReport = []

const isWindows = process.platform === 'win32'

function log(message) {
  console.log(`[prepare-harness] ${message}`)
}

/**
 * Run a command synchronously, inheriting stdio.
 *
 * @param {string} command - Executable name.
 * @param {string[]} args - Argument list.
 * @param {string} cwd - Working directory for the child.
 * @param {Record<string, string>} [env] - Optional environment override for the
 *   child only. Merged over `process.env` by the caller; when omitted the
 *   child inherits the parent environment untouched.
 * @returns {void}
 */
function run(command, args, cwd, env) {
  log(`$ ${command} ${args.join(' ')} (in ${cwd})`)
  execFileSync(command, args, { cwd, stdio: 'inherit', shell: isWindows, ...(env ? { env } : {}) })
}

/**
 * Delete a directory tree, with a native-command fallback.
 *
 * Some environments (e.g. sandboxed shells) intercept `rmSync` and route
 * deletions through the OS trash, which times out on huge trees such as
 * `harness-deps/` (15k+ files). Fall back to the platform's native remove
 * command, which bypasses the trash entirely.
 *
 * @param {string} path - Absolute directory path to remove.
 * @returns {void}
 */
function rmTreeSafe(path) {
  // 优先使用平台原生命令：不经回收站、不受 fs shim 拦截，且在超大目录
  // （harness-deps/ 约 2 万个文件）上比 rmSync 快一个数量级以上。
  try {
    if (isWindows) {
      execFileSync('cmd.exe', ['/d', '/s', '/c', 'rd', '/s', '/q', path], { stdio: 'ignore' })
    } else {
      execFileSync('rm', ['-rf', path], { stdio: 'ignore' })
    }
    if (!existsSync(path)) return
  } catch {
    // 原生命令不可用时回退到 rmSync。
  }
  try {
    rmSync(path, { recursive: true, force: true })
  } catch (error) {
    log(`rmSync 失败（${String(error.message).split('\n')[0]}），请手动删除 ${path}`)
    throw error
  }
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}

function directoryFingerprint(directory) {
  const entries = readdirSafe(directory)
    .sort()
    .map((file) => {
      const full = join(directory, file)
      const digest = statSync(full).isDirectory()
        ? directoryFingerprint(full)
        : sha256(readFileSync(full))
      return `${file}:${digest}`
    })
  return sha256(entries.join('\n'))
}

// ---------------------------------------------------------------------------
// 0. 打包目标守卫（仅当显式传 `--target` 时）。
//    放在任何删除/下载之前：目标不匹配就立刻退出，不浪费一次 300MB 组装。
// ---------------------------------------------------------------------------
if (targetArg) {
  const [expectedPlatform, expectedArch] = targetArg.split('/')
  if (!expectedPlatform || !expectedArch) {
    console.error(`[prepare-harness] 非法 --target=${targetArg}；期望 <platform>/<arch>，例：win32/x64`)
    process.exit(2)
  }
  const { ok, message } = checkTarget({ platform: expectedPlatform, arch: expectedArch })
  if (!ok) {
    console.error(`[prepare-harness] 打包目标校验失败：\n${message}`)
    console.error(
      '[prepare-harness] 本脚本会把当前主机的 Node 二进制组装进 resources/node/，' +
        '跨平台产物会内嵌错误架构的运行时，因此拒绝继续。'
    )
    process.exit(1)
  }
  log(message)
}

// ---------------------------------------------------------------------------
// 0. 输入指纹与 overrides。
//    幂等检查必须先于任何删除操作执行：连续两次运行时，第二次要因
//    「输入未变」直接跳过（任务 0.3），不能先毁掉 staging 产物。
// ---------------------------------------------------------------------------
// 本地定制包（vendor/）里安装进运行时的那几个。
// ⚠️ dsh-desktop-preset-transfer 已于 2026-09-30 双线退役（不再安装）：上游在两线的
// 新锚点上把 `@deepseek-ai/dsh-agent-presets`（roots/scanRoot 文件模型）重命名并重铸为
// `@deepseek-ai/dsh-agent-preset` + agentPresets 注册模型，插件的四个导入符号整体消失；
// 同轮它的 UI 消费方（客户端预设管理补丁）也已退役。带一份 import 不进的插件组装，
// 健全性门禁（规则 2）会拦下——「装得上、起不来」正是它要防的。vendor 源码已删除，
// 裁定记录见 patches/LAYERS.md。
const vendorPackages = [
  'dsh-desktop-client-ui',
  'dsh-desktop-hmr-fallback',
  'dsh-desktop-market-installer',
  'dshmarket'
]

const dependencies = {
  '@deepseek-ai/dsh': DSH_VERSION,
  node: NODE_VERSION,
  pnpm: PNPM_VERSION
}
for (const name of vendorPackages) {
  // file: 必须写**相对 staging 的路径**（staging 位于 harness-deps/<target>/）。
  // 提交式 lockfile（harness-locks/<target>/，见下方「lockfile 安装模式」）会把这些
  // spec 原样记进 lockfile——绝对路径会让 lockfile 只在本机可用，CI 上 npm ci 直接失败。
  dependencies[name] = `file:${relative(staging, join(vendorDir, name)).replace(/\\/g, '/')}`
}

// 收集「补丁 + vendored」能解释的全部包名：lockfile inputs 校验用
// （规则 3：家族钉死条目不得撞上这些名字，否则说明输入被删后 lockfile 未重新生成）。
const pinnedPackageNames = new Set()

// Pin every patched package to the exact version its patch was made for.
// Without overrides, npm resolves the dsh sub-dependency ranges (e.g.
// ^0.1.5-rc.2) to the newest prerelease, which the tracked patches refuse to
// apply to.
const overrides = {}
for (const file of readdirSafe(patchesDir)) {
  // @deepseek-ai+dsh-client-ui-chat+0.1.5-rc.2.patch
  const match = file.match(/^(.*)\+(\d+\.\d+\.\d+[^+]*)\.patch$/)
  if (!match) continue
  const packageName = match[1].replace(/\+/g, '/')
  overrides[packageName] = match[2]
  pinnedPackageNames.add(packageName)
}

// A few registry tarballs were republished with content that no longer
// matches the tracked patches (same version string, different bytes). Those
// are vendored as tgz under packages/<target>/ and override the registry
// entirely.
for (const file of readdirSafe(vendoredDir)) {
  const match = file.match(/^(.*)-(\d+\.\d+\.\d+.*)\.tgz$/)
  if (!match) continue
  const packageName = match[1].replace(/^(deepseek-ai|deepseek)-/, '@deepseek-ai/')
  overrides[packageName] = `file:${relative(staging, join(vendoredDir, file)).replace(/\\/g, '/')}`
  pinnedPackageNames.add(packageName)
}
log(`pinning ${Object.keys(overrides).length} patched packages via overrides`)

// ---------------------------------------------------------------------------
// lockfile 安装模式（2026-09-23 引入，根治 next 通道解析爆炸）。
//
// `npm install` 靠 arborist 在线解析 600+ 包的依赖树；上游子包用 `^0.1.5-rc.2` 这类
// 浮动范围互相引用，上游一发布新预发布版本未钉死的子包就整体漂走，解析堆占用会涨到
// >4GB 且 30 分钟不收敛（smoke 35814756095 / 35824813835 三平台全灭）。根治：把解析
// 结果按目标提交进 `harness-locks/<target>/`（package-lock.json + inputs.json 输入
// 快照），组装时用 `npm ci` 照单安装——零解析、零漂移、可复现。
//
// 三种模式：
//   · `ci`（默认，lockfile 已提交且与输入一致）→ 复制 lockfile 进 staging 后 `npm ci`；
//   · `install`（lockfile 缺失/失配，且非 CI）→ 回退在线解析（next 目标可能极慢）；
//     CI 上锁文件是必须品，缺失/失配直接硬失败，绝不静默装出一棵不可复现的树；
//   · `update`（`--update-lockfile`）→ 家族钉死（registry 名单）后
//     `npm install --package-lock-only` 只解析不安装，产出提交式 lockfile。
//     家族钉死在这一步是**必须**的：不钉时解析不收敛（实测 >1h 无解）。
// ---------------------------------------------------------------------------
const updateLockfile = process.argv.includes('--update-lockfile')
const harnessLockPath = harnessLockPathFor(projectRoot, dshTarget)
const harnessLockInputsPath = harnessLockInputsPathFor(projectRoot, dshTarget)
const isCIEnvironment = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true'

/**
 * 从 registry 解析 **`@deepseek-ai/dsh-*` 家族的传递闭包**，生成「家族钉死」overrides。
 *
 * ## 为什么不能只钉「主包 dependencies 里出现的那几十个」（2026-09-23 的真实事故）
 *
 * 子包之间**也互相依赖**。只钉第一层时，第二层及更深的子包照样按各自的
 * `^0.1.5-rc.2` 漂到新发布的 rc.3——于是同一个包在树里同时存在 rc.2（被钉）与 rc.3
 * （浮动）两个版本，npm 无法共享拷贝、只能**嵌套多份**。对 koffi 这类 FFI 单例包，
 * 两份拷贝会让同名类型注册两次，Harness 启动即
 * `Error: Duplicate type name 'DSH_STARTUPINFOW'`（smoke 35850241442 三平台实测，
 * 失败点在 `…/dsh-sandbox-local/node_modules/…/dsh-win32-process/lib/index.js`）。
 *
 * ## 做法：在该版本上把家族展开成全集
 *
 * 从主包出发，逐层读取 `<dshVersion>` 这一版的 `@deepseek-ai/dsh-*` 依赖，得到
 * 「这个版本家族的全集」并全部钉死。结果等价于 rc.3 发布之前那棵**同版本、可去重、
 * 能正常启动**的树（也正是本仓补丁所针对的基线）。
 *
 * 在 `<dshVersion>` 上**没有发布**的名字（例如 rc.3 才引入的新包）查询会失败，直接
 * 跳过——它们不属于这个版本的家族，钉死它们反而会 ETARGET。
 *
 * @param {string} dshVersion 主包精确版本（家族钉死的目标版本）。
 * @param {Record<string, string>} baseOverrides 补丁 + vendored 已有的 overrides（优先级更高）。
 * @returns {Promise<Record<string, string>>} 家族钉死条目。
 */
async function fetchFamilyOverridesFromRegistry(dshVersion, baseOverrides) {
  const registryBase = await resolveRegistryBase()
  const pins = {}
  const seen = new Set()
  const unpublished = []
  let queue = ['@deepseek-ai/dsh']
  let fellBack = 0

  while (queue.length > 0) {
    const batch = queue.splice(0, CLOSURE_CONCURRENCY).filter((name) => {
      if (seen.has(name)) return false
      seen.add(name)
      return true
    })
    const results = await Promise.all(
      batch.map(async (name) => {
        const manifest = await fetchVersionManifest(registryBase, name, dshVersion)
        if (manifest !== undefined) return { name, manifest }
        fellBack += 1
        // 直连不可用（代理/镜像/私有 registry）时回退 npm view —— 三个字段都要读：
        // 只读 dependencies 会漏掉 **peer 依赖**这条边，而 peer 恰恰把
        // dsh-settings / dsh-fs / dsh-session-* 等 23 个包拖到 rc.3（2026-09-23 实测）。
        const result = runCaptured(
          'npm',
          [
            'view',
            `${name}@${dshVersion}`,
            'dependencies',
            'peerDependencies',
            'optionalDependencies',
            '--json'
          ],
          projectRoot
        )
        if (!result.ok) return { name, manifest: null }
        let parsed = {}
        try {
          parsed = JSON.parse(result.output) ?? {}
        } catch {
          parsed = {}
        }
        return { name, manifest: parsed }
      })
    )

    for (const { name, manifest } of results) {
      if (manifest === null) {
        // 该名字在这个版本上没有发布（或无此包）——不属于本版本家族，跳过。
        unpublished.push(name)
        continue
      }
      // 只钉 lockstep 家族 `@deepseek-ai/dsh-*`：上游 scope 里还有独立版本线的包
      // （cordis 4.x / schemastery 3.x / cordis-plugin-* 1.x），它们不在这个闭包里。
      if (name.startsWith('@deepseek-ai/dsh-') && !(name in baseOverrides)) {
        pins[name] = dshVersion
      }
      for (const dependency of referencedPackageNames(manifest)) {
        if (dependency.startsWith('@deepseek-ai/dsh-') && !seen.has(dependency)) {
          queue.push(dependency)
        }
      }
    }
    log(`  闭包进度：已展开 ${seen.size} 个名字，待展开 ${queue.length} 个，已钉死 ${Object.keys(pins).length} 个`)
  }

  log(
    `家族闭包：遍历 ${seen.size} 个名字 → 钉死 ${Object.keys(pins).length} 个 @deepseek-ai/dsh-*` +
      (unpublished.length > 0 ? `；${unpublished.length} 个在 ${dshVersion} 上未发布（已跳过）` : '') +
      (fellBack > 0 ? `；${fellBack} 个走 npm view 回退` : '')
  )
  if (unpublished.length > 0) {
    log(`  未发布（不属于本版本家族）：${unpublished.slice(0, 6).join(', ')}${unpublished.length > 6 ? ' …' : ''}`)
  }
  if (Object.keys(pins).length === 0) {
    throw new Error(
      `@deepseek-ai/dsh@${dshVersion} 的家族闭包里没有任何 @deepseek-ai/dsh-* 子包——` +
        '上游发布结构可能变了，请人工核对后再生成 lockfile'
    )
  }
  return pins
}

/** 闭包查询的并发度（registry 直连很轻；兜底的 npm view 也一并受此限制）。 */
const CLOSURE_CONCURRENCY = 8

/**
 * 取 npm registry 地址（`npm config get registry`），用于闭包的直连查询。
 *
 * 直连而不是每次都起 `npm view`：闭包要查询 ~230 个包，`npm view` 每个都要启动一个
 * npm 进程（实测合计 ~12 分钟），直连 + 并发只要几十秒。
 *
 * @returns {Promise<string>} registry 基址（无尾斜杠）。
 */
async function resolveRegistryBase() {
  const result = runCaptured('npm', ['config', 'get', 'registry'], projectRoot)
  const value = result.ok ? result.output.trim() : ''
  return (value.length > 0 ? value : 'https://registry.npmjs.org').replace(/\/+$/, '')
}

/**
 * 直连 registry 取某个包某个版本的 manifest。
 *
 * @param {string} registryBase registry 基址。
 * @param {string} name 包名（可含 scope）。
 * @param {string} version 精确版本。
 * @returns {Promise<object|undefined|null>} manifest；`null` = 该版本不存在（404）；
 *   `undefined` = 无法判定（网络/代理问题），调用方应回退 `npm view`。
 */
async function fetchVersionManifest(registryBase, name, version) {
  const candidates = [
    `${registryBase}/${name.replace('/', '%2F')}/${version}`,
    `${registryBase}/${name}/${version}`
  ]
  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(20000)
      })
      if (response.status === 404) return null
      if (!response.ok) continue
      return await response.json()
    } catch {
      // 换下一种 URL 形态；两种都不可达时交给 npm view 兜底。
    }
  }
  return undefined
}

/** 读 JSON 文件，不存在/损坏一律返回 null（损坏按缺失处理，由调用方决定后续）。 */
function readJsonIfExists(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

let installMode
if (updateLockfile) {
  installMode = 'update'
  const familyPins = await fetchFamilyOverridesFromRegistry(DSH_VERSION, overrides)
  log(`registry 家族钉死：${Object.keys(familyPins).length} 个 @deepseek-ai/dsh-* 家族子包 → ${DSH_VERSION}`)
  Object.assign(overrides, familyPins)
} else {
  const storedInputs = readJsonIfExists(harnessLockInputsPath)
  const lockPresent = existsSync(harnessLockPath)
  if (storedInputs !== null && lockPresent) {
    const verdict = lockInputsMatch(storedInputs, {
      target: dshTarget,
      dshVersion: DSH_VERSION,
      dependencies,
      overrides,
      pinnedPackageNames: [...pinnedPackageNames]
    })
    if (verdict.ok) {
      // 家族钉死从 inputs 快照回填：staging 的 package.json 必须与生成 lockfile 时
      // 的输入逐字节一致（npm ci 本不解析、不需要钉，但 inputs 校验需要）。
      const familyPins = deriveFamilyPins(storedInputs.overrides, overrides)
      Object.assign(overrides, familyPins)
      installMode = 'ci'
      log(`提交式 lockfile 命中（家族钉死 ${Object.keys(familyPins).length} 个），将用 npm ci 安装`)
    } else if (isCIEnvironment) {
      console.error(
        `[prepare-harness] 提交式 lockfile（${harnessLockPath}）与当前输入不一致，CI 上拒绝组装：\n` +
          verdict.reasons.map((reason) => `  - ${reason}`).join('\n') +
          `\n  重新生成并提交：npm run harness:lockfile -- --dsh-target=${dshTarget}`
      )
      process.exit(1)
    } else {
      log(
        `⚠️ 提交式 lockfile 与当前输入不一致，回退 npm install（在线解析，${dshTarget} 目标可能极慢）：\n` +
          verdict.reasons.map((reason) => `  - ${reason}`).join('\n')
      )
      log(`   重新生成并提交：npm run harness:lockfile -- --dsh-target=${dshTarget}`)
      installMode = 'install'
    }
  } else {
    if (lockPresent || storedInputs !== null) {
      log('⚠️ harness-locks/ 下 lockfile 与 inputs.json 只有一个存在，按未提交处理')
    }
    if (isCIEnvironment) {
      console.error(
        `[prepare-harness] CI 上必须使用提交式 lockfile 安装（根治依赖解析的堆爆炸与浮漂），` +
          `但 harness-locks/${dshTarget}/ 不完整。\n` +
          `  生成：npm run harness:lockfile -- --dsh-target=${dshTarget}（需联网；` +
          `next 目标解析约 40 分钟，alpha 数分钟），生成后把 harness-locks/${dshTarget}/ ` +
          `下的 package-lock.json 与 inputs.json 一并提交。`
      )
      process.exit(1)
    }
    log('⚠️ 未找到提交式 lockfile，回退 npm install（在线解析）')
    log(`   生成并提交：npm run harness:lockfile -- --dsh-target=${dshTarget}`)
    installMode = 'install'
  }
}

// staging 的 package.json 与当前输入完全一致 ⇒ 其 lockfile 由同一输入安装
// 产生，可用于快速路径与 lockfileHash 校验。
function stagingInputsMatch() {
  try {
    const stagingPkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'))
    return (
      JSON.stringify(stagingPkg.dependencies) === JSON.stringify(dependencies) &&
      JSON.stringify(stagingPkg.overrides) === JSON.stringify(overrides)
    )
  } catch {
    return false
  }
}

// 任务 0.3：MANIFEST 记录组装时间、lockfile hash、锁定版本。运行时在
// src-tauri 侧做 warning 级比对（阶段 7 的 build.rs 不做硬校验）。
//
// `patches` 记录**逐个补丁的真实结果**（applied / skipped / failed + 层名）。
// 此前这里写的是 `patchesApplied: <patches/ 下的文件数>`——那是「存在多少个
// 补丁文件」，不是「应用成功多少个」，名字与语义不符，会掩盖「补丁全部没打上」
// 这类事故。现在两者分开记录，且不再使用误导性的 `patchesApplied` 字段。
//
// **v3（计划 2g）**：另加 `releaseSchemaVersion: 3` 与六个身份块
// （`upstreamDsh` / `desktopVersion` / `release` / `desktop` / `runtime` /
// `changelogPointers`），让这份文件能同时回答「绑的是哪个上游**精确**版本」与
// 「本次桌面构建相对上一版改了什么」。合成逻辑在 `manifest-v3.mjs`（纯函数 + 自测）。
const changelogPath = join(projectRoot, 'CHANGELOG.md')

/**
 * 补丁集摘要：`patches/<target>/*.patch` 的**文件名 + 内容**摘要（与顺序无关）。
 *
 * 「打的是哪套补丁」是诊断时的第一手线索（计划 §17 的 `patchSetHash`）。取内容而不
 * 只取文件名：改一个补丁的行号而文件名不变时，摘要必须跟着变。
 *
 * @param {string} directory 目标补丁目录。
 * @returns {string|null} `sha256:<hex>`；目录里没有 `.patch` 时返回 `null`
 *   （**如实缺失**，不返回空串或一个「空集摘要」——后者会让「没有补丁」与
 *   「有补丁但没算」看起来一模一样）。
 */
function patchSetHashFor(directory) {
  const files = readdirSafe(directory).filter((name) => name.endsWith('.patch')).sort()
  if (files.length === 0) return null
  const entries = files.map((name) => `${name}:${sha256(readFileSync(join(directory, name)))}`)
  return `sha256:${sha256(entries.join('\n'))}`
}

/** 本仓 HEAD（`git rev-parse HEAD`）。取不到返回 `null`——不猜一个 SHA。 */
function shellCommitOrNull() {
  try {
    // ⚠️ `stdio: ['ignore', …]`：Windows 上默认的 `stdin: 'pipe'` 会让 spawn 直接失败
    //    （`EBUSY`），而 `git rev-parse` 本来也不读 stdin ⇒ 语义等价。
    return (
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: projectRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim() || null
    )
  } catch {
    return null
  }
}

/**
 * 合成 MANIFEST 的 v3 字段块（计划 §4.6 的 2g 字段清单）。
 *
 * 两种返回语义的分工（`manifest-v3.mjs` 的契约）：
 *   · `problems` 非空 ⇒ **抛错**。矛盾意味着产物会说谎（例如 `release.yml` 传进来的
 *     tag 与 `package.json` 的版本号不符），此时写出 MANIFEST 比不写更糟；
 *   · `unresolvedFields` 非空 ⇒ **照常产出**。缺失不是错误，但必须写进产物
 *     （`AGENTS.md` §7.1 规则 3：禁止无声降级）。
 *
 * @param {string} lockfileHash 组装侧已算出的 lockfile 摘要（**裸 hex**）。
 * @returns {object} 可直接展开进 MANIFEST 的 v3 字段。
 * @throws {Error} v3 字段之间自相矛盾时。
 */
function releaseManifestFields(lockfileHash) {
  const { fields, problems } = composeReleaseManifestV3({
    // `package.json` 是桌面版本的唯一真源（ADR-028 决策 1 在合成号模型下继续有效）。
    compositeVersion: JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version,
    // 上游身份（`upstreamDsh`）答「这份产物**绑**的是哪个上游」⇒ 取本次组装锚点，不取合成号切分。
    // 锚点已前移、版本号还没升时两者不同：此时序号落 null 并记因（未发布开发构建），
    // 带 release tag 则 `composeReleaseManifestV3` 判红（见 manifest-v3.mjs 的输入说明）。
    assembledUpstreamDsh: DSH_VERSION,
    ledger: readLedger(projectRoot),
    changelogText: existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : null,
    shellCommit: shellCommitOrNull(),
    releaseTag: process.env[RELEASE_TAG_ENV] ?? null,
    patchSetHash: patchSetHashFor(patchesDir),
    // v3 的摘要一律带 `sha256:` 前缀（与 `changelogPointers.upstream.digest` 同一约定）；
    // v1 的 `lockfileHash` 保持裸 hex 不动（既有读取端与指纹比对都在用它）。
    runtimeLockHash: `sha256:${lockfileHash}`
  })
  if (problems.length > 0) {
    throw new Error(
      `MANIFEST v3 字段自相矛盾，拒绝写出（否则产物会对不上它自称的那一版）：\n  - ${problems.join('\n  - ')}`
    )
  }
  return fields
}

function buildManifest(lockfilePath) {
  const patchFiles = readdirSafe(join(staging, 'patches')).length
  const lockfileHash = sha256(readFileSync(lockfilePath, 'utf8'))
  return {
    fingerprint,
    generatedAt: new Date().toISOString(),
    lockfileHash,
    // `target` 是运行时侧判「这份资源属于哪条通道」的唯一依据；
    // versions.dsh 只是它推导出的版本，两者一起记，避免把目标名读成版本名。
    target: dshTarget,
    versions: {
      dsh: DSH_VERSION,
      node: NODE_VERSION,
      pnpm: PNPM_VERSION
    },
    overrides: Object.keys(overrides).sort(),
    patchFilesPresent: patchFiles,
    patchesStrict: strictPatches,
    patches: patchReport,
    // CX-17 — primary runtime 载荷状态。**必须如实**：装载了就说 present 并给出
    // 摘要，没装载就写 present:false。§7.1 规则 3：用户/反馈页要能据此判断
    // 「这台机器为什么没有 office skills」，而不是看到一个没有任何痕迹的缺失。
    primaryRuntime: describePrimaryRuntime(),
    // v3 身份块（计划 2g）。放在最后，让上面这些 v1 字段在 diff 里保持位置稳定。
    ...releaseManifestFields(lockfileHash)
  }
}

/** CX-17 — 读 resources/runtime 下的载荷并给出 manifest 摘要（只读，不组装）。 */
function describePrimaryRuntime() {
  const root = join(resources, 'runtime', 'primary-runtime')
  if (!existsSync(root)) return { present: false }
  const manifestPath = join(root, 'runtime.json')
  if (!existsSync(manifestPath)) return { present: true, readable: false, reason: 'runtime.json missing' }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return {
      present: true,
      readable: true,
      platform: parsed.platform,
      arch: parsed.arch,
      python: parsed.python,
      desktopVersion: parsed.desktopVersion,
      pythonPackages: Object.keys(parsed.pythonPackages ?? {}).length
    }
  } catch (error) {
    return { present: true, readable: false, reason: error.message }
  }
}

// ---------------------------------------------------------------------------
// 0. 幂等检查：输入指纹未变且产物完整 → 直接复用，保证可复现且不拖慢内环。
// ---------------------------------------------------------------------------
const patchesFingerprint = existsSync(patchesDir) ? directoryFingerprint(patchesDir) : 'no-patches'
// vendored tgz 是**按字节冻结**的覆盖包，其内容直接决定产物内容；不进指纹的话，
// 换一个 tgz 而版本串没变（正是 vendoring 要处理的场景）会命中快速路径复用旧树。
const vendoredFingerprint = existsSync(vendoredDir) ? directoryFingerprint(vendoredDir) : 'no-vendored'
// `build/` is copied verbatim into resources/ (entry wrapper, guard, patch
// layer, pages) but is not a dependency, so without its own digest an edit
// there leaves the fingerprint unchanged — the fast path then reuses the stale
// copy already in resources/ and the change never ships. That silently dropped
// a generation-projection hook added to harness-node-entry.mjs. (vendor/ needs
// no digest here: those entries are symlinked into resources/ and dereferenced
// at package time, so their content is always current.)
const buildFingerprint = existsSync(buildDir) ? directoryFingerprint(buildDir) : 'no-build'
const fingerprint = sha256(
  JSON.stringify({
    target: dshTarget,
    dshVersion: DSH_VERSION,
    nodeVersion: NODE_VERSION,
    pnpmVersion: PNPM_VERSION,
    dependencies,
    overrides,
    patches: patchesFingerprint,
    vendored: vendoredFingerprint,
    build: buildFingerprint
  })
)

const nodeBinName = isWindows ? 'node.exe' : 'node'
const manifestPath = join(resources, 'MANIFEST.json')

// tauri.conf.json 的 bundle.resources 逐条列举了打包所需的文件；build.rs 对每个
// glob 做硬校验，缺任何一条都会让 cargo 编译失败。幂等快速路径必须按同一份清单
// 校验，否则残缺的 resources/ 会被当成「完整」复用——实测漏掉 bin/ 与
// plugin-safety-guard.mjs 时打包出来的应用启动即崩（node 入口 import 不到
// guard，harness 根本起不来）。
const REQUIRED_FILES = [
  'harness-node-entry.mjs',
  'windows-child-process-hide.mjs',
  'plugin-safety-guard.mjs',
  // harness-node-entry.mjs 的**直接** import（父死看门狗）；缺失则入口 import 抛错。
  'parent-death-watchdog.mjs',
  'dsh-desktop.patch.yml',
  'dsh-desktop-safe.patch.yml',
  'MANIFEST.json',
  'dsh-loader.gif',
  'dsh-loader-dark.gif',
  'app-icon.png'
]
const REQUIRED_DIRS = ['bin', 'node', join('harness', 'node_modules', '@deepseek-ai')]

// CX-17 — primary runtime 载荷是**可选**资源：缺席合法（Rust 侧不注入
// `DSH_BUNDLED_PRIMARY_RUNTIME`，Harness 的两个插件行保持 disabled）。
// 但"在了一半"必须让构建失败——残缺载荷会让 Harness 启动期 stat 失败，即应用起不来。
// 判据委托给 scripts/prepare-primary-runtime.mjs（唯一产地）。
function primaryRuntimeConsistent() {
  const { status, stdout } = spawnSync(process.execPath, [
    join('scripts', 'prepare-primary-runtime.mjs'), '--check', '--resources', resources,
  ], { encoding: 'utf8' })
  if (status !== 0) {
    console.error('[prepare-harness] resources/runtime/primary-runtime 残缺：缺一块就会让 Harness 起不来。')
    console.error('  要么补全，要么整个删掉 resources/runtime/（缺席是合法形态，office skills 会保持禁用）。')
    if (stdout) console.error(stdout.trim())
    return { present: true, ok: false }
  }
  const present = stdout.includes('载荷完整')
  return { present, ok: true }
}

function resourcesComplete() {
  return (
    REQUIRED_FILES.every((file) => existsSync(join(resources, file))) &&
    REQUIRED_DIRS.every((dir) => existsSync(join(resources, dir))) &&
    existsSync(join(resources, 'node', nodeBinName))
  )
}

/**
 * Copy `build/`'s runtime files into `resources/`.
 *
 * Separate from the main assembly so the fast paths below can refresh them
 * too: these files are inputs to the shipped app, not dependencies, so a
 * change here must land in resources/ even when the install tree is reused.
 * @returns {void}
 */
function copyBuildFiles() {
  // plugin-safety-guard.mjs 是 harness-node-entry.mjs 的**直接**运行时依赖
  // （入口 import 它），必须一起打包。
  //
  // `plugin-worker-host.mjs` 曾在此列表中，2026-09-10 随批次 F「冻结并归档」
  // 移除：它只被同样被移除的 `PluginWorkerClient` spawn，而后者从未接线。
  for (const file of [
    'harness-node-entry.mjs',
    'windows-child-process-hide.mjs',
    'plugin-safety-guard.mjs',
    // harness-node-entry.mjs 直接 import 的父死看门狗（macOS R-7）。
    'parent-death-watchdog.mjs',
    'dsh-desktop.patch.yml',
    // 安全模式的 --patch 层。缺失会让「Restart in Safe Mode」在启动时
    // 硬失败（C10：安全模式不做静默降级）。
    'dsh-desktop-safe.patch.yml'
  ]) {
    cpSync(join(buildDir, file), join(resources, file))
  }

  // Brand assets served as resources. (The splash and recovery pages are NOT
  // bundle resources: both are served from src-tauri/frontend/ — splash via
  // `WebviewUrl::App` → frontend/index.html, recovery via window.rs navigating
  // frontend/plugin-recovery.html. The build/*.html copies were a stale second
  // copy; deleted in batch L4.)
  for (const file of [
    'dsh-loader.gif',
    'dsh-loader-dark.gif',
    'app-icon.png',
    'logo-light.png',
    'logo-dark.png'
  ]) {
    const source = join(buildDir, file)
    if (existsSync(source)) cpSync(source, join(resources, file))
  }
}

/**
 * Read the per-patch outcome record out of an existing MANIFEST.json.
 *
 * The fast path below reuses an install tree that was *already* patched by an
 * earlier full assembly, so it never calls `applyTieredPatches()`. Without
 * this, `patchReport` would still be its empty default and rebuilding the
 * MANIFEST would silently rewrite a truthful `patches: [...]` into `patches: []`
 * — i.e. the fast path would erase the evidence of which patches landed, which
 * is exactly the accident B1 exists to make visible.
 *
 * **Only reused when the manifest was produced for the same target.** `resources/`
 * is shared by both channels, so switching `--dsh-target` must not let the fast
 * path declare "inputs unchanged" and hand back the other line's tree (that is a
 * package whose version string says alpha while its runtime is next). The
 * fingerprint already includes `target`, but comparing `target` explicitly keeps
 * the reason visible at the point of the check.
 * @returns {object[]} The prior record, or `[]` when absent/unreadable/other target.
 */
function priorPatchReport() {
  try {
    const prior = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (prior.target !== dshTarget) return []
    return Array.isArray(prior.patches) ? prior.patches : []
  } catch {
    return []
  }
}

/** `resources/` 当前装的是哪个目标（由 MANIFEST 判断；无从判断时为 `null`）。 */
function currentResourcesTarget() {
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8')).target ?? null
  } catch {
    return null
  }
}

/**
 * `resources/harness` 里**实际安装**的 `@deepseek-ai/dsh` 版本（读不到时为 `null`）。
 *
 * 快速路径只信 MANIFEST 的 `target` 与 staging 输入时，会在「staging 已按新锚点
 * 更新、但 resources/ 仍是旧版本树」的窗口里把旧树复用并重写 MANIFEST，导致清单
 * 声明新版本而运行时仍是旧版本。复用前必须核对树上真实安装的版本。
 */
function resourcesInstalledDshVersion() {
  try {
    const manifest = JSON.parse(
      readFileSync(join(resources, 'harness', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')
    )
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

if (checkOnly) {
  // `--check`：只断言「resources/ 就是本次目标的当前产物」，**绝不组装**。
  //
  // 为什么需要这个模式（2026-09-15 的真实缺陷）：`tauri.conf.json` 的
  // `beforeBuildCommand` 会在 tauri build 内部再跑一次 `prepare:harness`。
  // 那一步若按默认目标组装，就会把刚组好的另一条线**整个覆盖掉**——alpha 的
  // 安装包与 L2 冒烟于是实际装的是 next 线运行时，而所有步骤都是绿的
  // （实测于 alpha 线 Smoke 的 macOS 日志：同一 job 里出现了第二次组装 next）。
  //
  // 组装与打包是两个动作：组装由人在 workflow 里显式选目标（`--dsh-target`），
  // 打包只该**校验**「树还是那棵树」。`beforeBuildCommand` 因此改成 `--check`。
  if (resourcesComplete()) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (
        manifest.fingerprint === fingerprint &&
        manifest.target === dshTarget &&
        resourcesInstalledDshVersion() === DSH_VERSION
      ) {
        log(`resources/ 已就绪且与目标 ${dshTarget} 一致（fingerprint ${fingerprint.slice(0, 12)}…）`)
        process.exit(0)
      }
      const held = manifest.target ?? '(未知)'
      const installed = resourcesInstalledDshVersion() ?? '(未知)'
      console.error(
        `[prepare-harness] resources/ 与本次目标不一致：\n` +
          `  实际装载：${held}（DSH ${installed}）\n` +
          `  本次目标：${dshTarget}（DSH ${DSH_VERSION}）\n` +
          `  resources/ 是两条通道共用的，继续打包会产出「版本号与运行时不同线」的安装包。\n` +
          `  先按目标组装：npm run prepare:harness -- --dsh-target=${dshTarget} --force`
      )
      process.exit(1)
    } catch (error) {
      console.error(`[prepare-harness] 读不到可用的 MANIFEST.json（${manifestPath}）：${error.message}`)
      process.exit(1)
    }
  }
  console.error(
    '[prepare-harness] resources/ 不完整（缺少 tauri.conf.json → bundle.resources 要求的条目）。\n' +
      `  先组装：npm run prepare:harness${dshTarget === DEFAULT_TARGET ? '' : ` -- --dsh-target=${dshTarget}`}`
  )
  process.exit(1)
}

// `--update-lockfile` 是生成动作，必须跳过幂等快速路径（它要新鲜解析一把）。
if (!forceRebuild && !updateLockfile) {
  let manifestMatches = false
  if (resourcesComplete() && existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      // 两个条件缺一不可：指纹一致（输入没变）且目标一致（同一通道）。
      manifestMatches = manifest.fingerprint === fingerprint && manifest.target === dshTarget
    } catch {
      manifestMatches = false
    }
  }
  if (manifestMatches) {
    log(`输入未变（fingerprint ${fingerprint.slice(0, 12)}…，目标 ${dshTarget}），跳过重新组装（--force 可强制）`)
    process.exit(0)
  }
  // 快速路径：组装产物（resources/）与 staging 的 package.json + lockfile
  // 都完整、且 staging 的 package.json 与当前输入一致时，说明上次运行成功
  // 但 MANIFEST 缺失或过期 —— 仅重建 MANIFEST，避免整轮 npm install
  // （--force 可强制完整重组）。build/ 的产物不参与 install，指纹变化时在此
  // 单独同步，否则对 harness-node-entry.mjs 之类的修改会被快速路径静默丢掉。
  const stagingLockfile = join(staging, 'package-lock.json')
  if (
    resourcesComplete() &&
    primaryRuntimeConsistent().ok !== false &&
    existsSync(stagingLockfile) &&
    stagingInputsMatch() &&
    // resources/ 是全目标共用的：切到另一条通道时必须重新组装，否则会把上一条
    // 线的树当成「本次的产物」交给打包（版本号说 alpha、运行时却是 next）。
    currentResourcesTarget() === dshTarget &&
    // 同一目标下锚点前进时，staging 可能已更新而 resources/ 仍是旧版本树；
    // 必须核对树上实际安装的 DSH 版本，否则会复用旧树并重写新 MANIFEST。
    resourcesInstalledDshVersion() === DSH_VERSION
  ) {
    copyBuildFiles()
    // node_modules 是上次完整组装时打过补丁的，本路径不重新打补丁，
    // 因此继承旧 MANIFEST 的逐补丁记录（而非默认空数组）。
    const inherited = priorPatchReport()
    if (inherited.length > 0) {
      patchReport = inherited
      log(`沿用既有补丁记录（${inherited.length} 条）；如需重新打补丁请加 --force`)
    } else {
      log('既有 MANIFEST 无补丁记录，本次重建的 patches 将为空数组')
    }
    writeFileSync(manifestPath, `${JSON.stringify(buildManifest(stagingLockfile), null, 2)}\n`)
    log(`仅重建 MANIFEST.json 并同步 build/ 产物 → ${manifestPath}（--force 可强制完整重组）`)
    process.exit(0)
  }
  log('输入已变化或产物缺失，重新组装')
}

// ---------------------------------------------------------------------------
// 1. Stage the install directory.
// ---------------------------------------------------------------------------
log('staging install directory')
rmTreeSafe(staging)
mkdirSync(staging, { recursive: true })

writeFileSync(
  join(staging, 'package.json'),
  `${JSON.stringify(
    {
      name: 'dsh-desktop-harness-deps',
      private: true,
      type: 'module',
      dependencies,
      overrides
    },
    null,
    2
  )}\n`
)

// patch-package reads ./patches relative to the working directory. Only this
// target's patch set is staged: applying the other channel's patches here would
// either fail outright or, worse, apply a diff whose context happens to match
// while its intent belongs to a different upstream version.
cpSync(patchesDir, join(staging, 'patches'), { recursive: true })
log(`staged patches for target ${dshTarget} (DSH ${DSH_VERSION}) from ${patchesDir}`)

// ---------------------------------------------------------------------------
// 2. Install the dependency tree from the npm registry.
// ---------------------------------------------------------------------------
log('installing Harness dependency tree (this can take a while)')
// 🔴 2026-09-23：`npm install` 的 arborist 解析这棵 2 万文件的依赖树时，堆占用
//    会逼近甚至越过 Node 的**默认老生代上限**。该上限随宿主内存缩放——
//    GitHub 的 7 GB runner（macos / ubuntu）约为 **2 GB**，16 GB 的 windows
//    约为 4 GB。于是出现「同一份代码三平台只有 macos/ubuntu 红」的形状：
//    smoke `35814756095` 两次在 `Prepare harness resources` 处
//    `FATAL ERROR: Ineffective mark-compacts near heap limit`（SIGABRT / exit 134），
//    各跑 16 分钟才死。上游任意一个**传递依赖**发布了新版本（解析结果变大）就足以
//    把它推过线——本仓的 dependencies / overrides 只钉死了补丁包，其余范围会漂。
//
//    根治是上面的 lockfile 安装模式（npm ci 跳过解析）；这个堆上限只保护仍在使用
//    在线解析的回退路径（本地无 lockfile / lockfile 失配）与生成路径。4 GB：显著
//    高于 7 GB runner 的默认悬崖。若用户已设置 NODE_OPTIONS，追加而不是覆盖。
const npmInstallEnv = {
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=4096'].filter(Boolean).join(' ')
}

if (installMode === 'update') {
  // 生成模式：**只解析不安装**（--package-lock-only 不物化 node_modules、不跑任何
  // postinstall——本机缺 CMake 之类的原生构建环境也能生成；树本身由正常组装时的
  // npm ci 物化）。解析堆按 8 GB 抬：next 目标即便全家钉死也要爬到 ~4 GB 以上。
  log('generating committed lockfile (--package-lock-only, no node_modules)')
  const updateEnv = {
    ...process.env,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=8192'].filter(Boolean).join(' ')
  }
  run('npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], staging, updateEnv)
  const generated = join(staging, 'package-lock.json')
  if (!existsSync(generated)) {
    throw new Error('npm install --package-lock-only 结束却没有产出 package-lock.json')
  }
  mkdirSync(dirname(harnessLockPath), { recursive: true })
  copyFileSync(generated, harnessLockPath)
  // inputs 快照与 lockfile 成对提交：lockfile 不记录 overrides，没有快照就无法
  // 判断「这份 lockfile 是不是当前输入生成的」（见 harness-lockfile.mjs 模块文档）。
  // `target` / `dshVersion` 是**自证字段**：目录键是**目标键**（`harness-locks/<target>/`），
  // 同一目标目录在通道内长期复用，光看路径判断不出这份快照属于哪一版输入。误把另一
  // 目标的 inputs.json 复制进来时，`lockInputsMatch` 的第 4 条规则据这两个字段判红，
  // 而不是「静默按新位置的键值走」。
  writeFileSync(
    harnessLockInputsPath,
    `${JSON.stringify({ target: dshTarget, dshVersion: DSH_VERSION, dependencies, overrides }, null, 2)}\n`
  )
  log(`lockfile → ${harnessLockPath}`)
  log(`inputs  → ${harnessLockInputsPath}`)
  log('请把 harness-locks/ 下这两个文件一并提交；之后 CI 与本地的组装都会用 npm ci 复现同一棵树')
  process.exit(0)
}

if (installMode === 'ci') {
  copyFileSync(harnessLockPath, join(staging, 'package-lock.json'))
  log('npm ci：按提交的 lockfile 照单安装（跳过解析，杜绝浮动范围漂移）')
  run('npm', ['ci', '--no-audit', '--no-fund'], staging, npmInstallEnv)
} else {
  run('npm', ['install', '--no-audit', '--no-fund'], staging, npmInstallEnv)
}

// ---------------------------------------------------------------------------
// 3. Reapply the tracked desktop patches (tiered failure policy).
// ---------------------------------------------------------------------------
log('applying desktop patches')
applyTieredPatches()
assertPickerSurfaceIsHostBacked()

/**
 * Apply every tracked patch individually and decide by layer whether a failure
 * is fatal.
 *
 * `patch-package` is invoked once per patch **file**, each pointed at its own
 * temporary `--patch-dir`, rather than once for the whole tree: only the
 * per-patch form tells us *which* patch broke, and that is what the tiered
 * policy needs to decide between "warn and ship without this enhancement" and
 * "stop the build". See `applySinglePatch()` for why the
 * `patch-package <package>` form must never be used for this.
 *
 * Policies (see `patches/LAYERS.md`, single source of truth in
 * `scripts/patch-layers.mjs`):
 *   - `functional`  → fail the build;
 *   - `brand` / `ui-behavior` → log a warning, record `failed`, continue;
 *   - unregistered   → same as `ui-behavior`, but the report marks it
 *     `unclassified` so it can never drift silently;
 *   - `--strict`     → every layer fails the build.
 *
 * Two guards make the degradation path safe to trust:
 *   1. **Zero-applied is always fatal.** If nothing applied while patches are
 *      present, either the CLI form is wrong or the tree is untouched — shipping
 *      an unpatched Harness would break desktop plugin loading outright.
 *   2. Every outcome is recorded in `MANIFEST.json` and printed, so there is no
 *      "patched but nobody noticed" state.
 *
 * @returns {void}
 */
function applyTieredPatches() {
  const files = listPatchFiles(dshTarget)
  if (files.length === 0) {
    log(`patches/${dshTarget}/ 为空，跳过补丁阶段`)
    return
  }

  for (const problem of auditPatchLayers(dshTarget)) {
    // 分级表漂移不阻断组装（CI 的 `--self-test` 才是硬门禁），但必须可见。
    log(`⚠️ 分级表问题：${problem}`)
  }

  const records = []
  for (const file of files) {
    const info = layerOf(file)
    const pkg = packageNameFromPatchFile(file)
    const fatal = strictPatches || info.layer === CRITICAL_LAYER

    if (pkg === null) {
      records.push({
        file,
        package: null,
        layer: info.layer,
        status: 'failed',
        detail: 'cannot derive package name from patch file name'
      })
      if (fatal) throw new Error(`补丁 ${file} 的文件名无法推导包名，且其层为 ${info.layer}`)
      continue
    }

    const result = applySinglePatch(file)
    if (result.ok) {
      records.push({ file, package: pkg, layer: info.layer, status: 'applied', detail: null })
      continue
    }

    const detail = tailLines(result.output, 12)
    records.push({ file, package: pkg, layer: info.layer, status: 'failed', detail })
    if (fatal) {
      throw new Error(
        `补丁应用失败（层 ${info.layer}${info.classified ? '' : '，未登记'}）：${file}\n` +
          `包：${pkg}\n(patch-package --patch-dir <临时目录> --error-on-fail 输出末尾)\n${detail}`
      )
    }
    log(`⚠️ 补丁未应用（层 ${info.layer}，按策略降级继续）：${file}`)
    if (!info.classified) {
      log(`   该补丁未在 scripts/patch-layers.mjs 中登记，请补充分类`)
    }
  }

  const applied = records.filter((record) => record.status === 'applied').length
  patchReport = records
  printPatchReport(records)

  if (applied === 0) {
    throw new Error(
      `${files.length} 个补丁全部未应用。这通常是 patch-package 的调用形式失效` +
        '（必须是「不带包名的应用模式 + --patch-dir」，见 applySinglePatch()），' +
        '或 node_modules 未安装；无论分级如何，交付未打补丁的 Harness 都是不可接受的。'
    )
  }
}

/**
 * Apply exactly one tracked patch through patch-package's **apply** mode.
 *
 * Mechanism: copy the single patch into its own scratch `--patch-dir` inside
 * `staging/` and let patch-package apply that directory. That keeps "which patch
 * broke?" answerable (what the tiered policy needs) while still using the apply
 * code path.
 *
 * **Do not use the `patch-package <package>` form here.** Supplying a package
 * name switches the CLI to **creation** mode: it installs a pristine copy of the
 * package and diffs it against `node_modules` in order to *write* a patch file.
 * A freshly staged tree has nothing applied yet, so it reports
 * "There don't appear to be any changes" and exits non-zero — every patch is
 * then recorded as failed, the `functional` layer throws, and all three platform
 * bundle jobs die with a message about a package that is in fact perfectly fine.
 * (That is exactly what happened between cea57b3 and this fix: the remaining
 * `test` failure masked it, so it only surfaced once the earlier gate went
 * green.)
 *
 * **The `--patch-dir` value must be relative, and the directory has to live under
 * `staging/`.** patch-package only rejects values that start with `/`
 * (`--patch-dir must be a relative path`), so a Windows absolute path (`C:\...`)
 * slips past that guard, gets joined onto the cwd, resolves to a directory that
 * does not exist, and patch-package prints "No patch files found" while
 * **exiting 0**. An absolute path therefore does not fail — it silently applies
 * nothing while this function would record `applied`. Hence: scratch dir inside
 * `staging/`, relative value on the command line, plus an explicit
 * "no patch files found" check because exit code 0 is not trustworthy on its
 * own here.
 *
 * `--error-on-fail` is passed explicitly: patch-package exits 0 on failure when
 * it does not detect CI (a deliberate guard against package.json drifting from
 * node_modules). Without it a local `npm run prepare:harness` would record every
 * broken patch as `applied` — a false green in the very report that exists to be
 * the evidence of what got applied.
 *
 * @param {string} file - Patch file name inside `patches/`.
 * @returns {{ ok: boolean, output: string }} Outcome plus captured output.
 */
function applySinglePatch(file) {
  const patchDir = mkdtempSync(join(staging, '.dsh-patch-'))
  const relativePatchDir = basename(patchDir)
  try {
    copyFileSync(join(patchesDir, file), join(patchDir, file))
    const result = runCaptured(
      'npx',
      ['patch-package', '--patch-dir', relativePatchDir, '--error-on-fail'],
      staging
    )
    if (result.ok && /no patch files found/i.test(result.output)) {
      // 退出码 0 却一个补丁都没找到 = 静默空操作，与「应用成功」有本质区别。
      // 这类守卫刻意做得很窄：只拦这一种已知的静默形态，不试图解析输出语义。
      return {
        ok: false,
        output:
          `patch-package 未在 --patch-dir ${relativePatchDir} 找到补丁文件，` +
          `补丁实际上没有被应用（退出码却为 0）。\n${result.output}`
      }
    }
    return result
  } finally {
    // 临时目录必须清掉：每个补丁一次，失败路径上尤其容易堆积；
    // 它还会被后续的 resources 拷贝扫到。
    rmTreeSafe(patchDir)
  }
}

/** Print the per-patch outcome table (always, so degradation is never silent). */
function printPatchReport(records) {
  const width = Math.max(...records.map((record) => record.file.length))
  for (const record of records) {
    const flag = record.status === 'applied' ? '✔' : '✘'
    log(`  ${flag} [${record.layer}] ${record.file.padEnd(width)}  ${record.status}`)
  }
  const failed = records.filter((record) => record.status !== 'applied')
  log(
    `补丁结果：${records.length - failed.length}/${records.length} 应用成功` +
      (failed.length > 0 ? `，${failed.length} 未应用（已记入 MANIFEST.json）` : '')
  )
}

/** Last `count` non-empty lines of captured output (for diagnostics). */
function tailLines(output, count) {
  const lines = String(output)
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
  return lines.slice(Math.max(0, lines.length - count)).join('\n')
}

/**
 * Run a command and capture its output instead of inheriting stdio.
 *
 * `run()` cannot be used here: `execFileSync` with `stdio: 'inherit'` throws on
 * a non-zero exit, and the tiered policy needs the failure *and* its output so
 * a degraded patch can be reported rather than aborting the process.
 *
 * @param {string} command Executable name.
 * @param {string[]} args Arguments.
 * @param {string} cwd Working directory.
 * @returns {{ ok: boolean, output: string }}
 */
function runCaptured(command, args, cwd) {
  try {
    const output = execFileSync(command, args, {
      cwd,
      shell: isWindows,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8'
    })
    return { ok: true, output: output ?? '' }
  } catch (error) {
    const stdout = error?.stdout ?? ''
    const stderr = error?.stderr ?? ''
    return { ok: false, output: `${stdout}${stderr}` || String(error?.message ?? error) }
  }
}

/**
 * The Tauri webview has no preload/initialization script, so a renderer global
 * is never defined for the Harness page. A patch once routed the native
 * directory picker through `window.dshDesktopDirectoryPicker`; that global did
 * not exist anywhere, so every workspace pick failed with "directory picker
 * bridge is unavailable". The stock surface calls the Host seam instead
 * (`ctx.uiWorkspace.pickDirectory()`), which reaches the Win32 chooser without
 * any renderer IPC. Fail the build rather than ship that regression again.
 *
 * **包的安装位置必须从 lockfile 读，不能写死 `node_modules/<pkg>`
 * （2026-09-23 的真实事故）**：npm 在无法共享同一份拷贝时会把它嵌到消费方下面
 * （冻结树里该包位于
 * `node_modules/@deepseek-ai/dsh-web-app/node_modules/@deepseek-ai/dsh-client-ui-directory-picker-native`），
 * 写死顶层路径会把「包明明在树里」报成 missing。树里若有多份拷贝就**逐份检查**
 * ——它们都会被打进安装包。
 *
 * @returns {void}
 */
function assertPickerSurfaceIsHostBacked() {
  const pickerPackage = '@deepseek-ai/dsh-client-ui-directory-picker-native'
  const stagingLock = JSON.parse(readFileSync(join(staging, 'package-lock.json'), 'utf8'))
  const installDirs = packageInstallDirs(stagingLock, pickerPackage)
    .map((key) => join(staging, key))
    .filter((dir) => existsSync(dir))

  if (installDirs.length === 0) {
    throw new Error(
      `${pickerPackage} 不在依赖树里（位置取自 ${join(staging, 'package-lock.json')} 的键）。\n` +
        '这通常意味着 lockfile 与上游发布结构漂移，请先核对再用 harness:lockfile 重新生成。'
    )
  }

  for (const packageDir of installDirs) {
    const clientPath = join(packageDir, 'lib', 'client.js')
    if (!existsSync(clientPath)) {
      throw new Error(`directory-picker client surface missing at ${clientPath}`)
    }
    const source = readFileSync(clientPath, 'utf8')
    const bridge = source.match(/window\.(dshDesktop[A-Za-z]*)/)
    if (bridge !== null) {
      throw new Error(
        `directory-picker client surface references window.${bridge[1]} (${clientPath}), which no ` +
          'preload defines; route picks through ctx.uiWorkspace.pickDirectory() instead'
      )
    }
    if (!source.includes('ctx.uiWorkspace.pickDirectory()')) {
      throw new Error(
        `directory-picker client surface no longer calls ctx.uiWorkspace.pickDirectory() at ${clientPath}`
      )
    }
  }
  log(`directory-picker 客户端面检查通过（${installDirs.length} 份拷贝）`)
}

// ---------------------------------------------------------------------------
// 4. Inject the brand assets into the Harness web frontend dist.
// ---------------------------------------------------------------------------
log('installing brand assets')
run('node', [join(projectRoot, 'scripts', 'install-brand-assets.mjs'), staging], staging)

// ---------------------------------------------------------------------------
// 5. Assemble src-tauri/resources/.
// ---------------------------------------------------------------------------
log('assembling resources')
rmSync(resources, { recursive: true, force: true })
mkdirSync(resources, { recursive: true })

// Bundled Node.js runtime.
const stagedNodeBin = join(staging, 'node_modules', 'node', 'bin', nodeBinName)
if (!existsSync(stagedNodeBin)) {
  throw new Error(`Bundled Node.js binary not found at ${stagedNodeBin}`)
}
mkdirSync(join(resources, 'node'), { recursive: true })
cpSync(stagedNodeBin, join(resources, 'node', nodeBinName))

// Sidecar binary directory (resources/bin/*)
mkdirSync(join(resources, 'bin'), { recursive: true })
writeFileSync(join(resources, 'bin', '.gitkeep'), '')

// CX-17 — primary runtime 载荷根（可选，见 scripts/prepare-primary-runtime.mjs）。
//
// **为什么必须留一个标记文件**：`tauri.conf.json` 用 `resources/runtime/**/*` 把载荷
// 收进安装包，而 Tauri 的资源 glob **匹配不到任何文件就让 build-script 失败**
// （`glob pattern … didn't match any files`）。载荷缺席是合法形态（不打 python 分发包
// 时 office skills 保持禁用），不能因此让每次编译都红；但"读 resource 却在
// bundle.resources 里没有条目"又会让 `npm run gate -- harness-entry` 的红。
// 一个永远存在的标记文件同时满足两边：缺席时只带进这几字节，载荷在时整个目录照带。
// Rust 侧的完整性判定不看这个文件（它只认 python / node / pnpm / office-skills）。
const payloadRoot = join(resources, 'runtime', 'primary-runtime')
mkdirSync(payloadRoot, { recursive: true })
writeFileSync(join(payloadRoot, '.payload-root'), '')

// Full dependency tree, minus the node runtime package itself (its binary is
// already extracted above and the package is hundreds of MB of duplicates).
const harnessTree = join(resources, 'harness', 'node_modules')
mkdirSync(harnessTree, { recursive: true })
const stagedModules = join(staging, 'node_modules')
for (const entry of readdirSafe(stagedModules)) {
  if (entry === 'node' || entry === '.bin' || entry === '.package-lock.json') continue
  const from = join(stagedModules, entry)
  // **必须解引用符号链接。** npm 对 `file:` 依赖（本仓库的 5 个 vendor 桌面插件）
  // 的默认处理是**建链接**而不是拷贝。直接 cpSync 会把链接原样复制进安装包：
  //   · 链接指向开发机的绝对路径（`D:\…\vendor\…`），打包后目标不存在 → 死链接；
  //   · 更隐蔽的是解析语义：Node 按**链接目标**的真实路径向上找 node_modules，
  //     于是插件自己的裸导入（`fflate` / `@deepseek-ai/cordis` / `pnpm`）会在
  //     `vendor/` 一带解析失败——安装包「装得上、起不来」。
  //     CI 上 L1 烟雾的真实报错即此（2026-09-11）：
  //       failed to import loader entry dsh-desktop-hmr-fallback:
  //         Cannot find package '@deepseek-ai/cordis' imported from …/vendor/dsh-desktop-hmr-fallback/index.js
  // 实体化成真实目录后，插件位于 `resources/harness/node_modules/<name>`，
  // 裸导入沿树向上即可命中同一层里的依赖。
  // dereference 的范围仅限「本身就是链接」的顶层条目——npm 树里只有 file: 依赖是链接，
  // 其余包按原样复制，不引入额外的解引用行为。
  let isLink = false
  try {
    isLink = lstatSync(from).isSymbolicLink()
  } catch {
    /* 读不到就按普通目录处理，让后续步骤报错 */
  }
  cpSync(from, join(harnessTree, entry), { recursive: true, dereference: isLink })
}

// 瘦身优化：清理 node_modules 下开发冗余文件（.d.ts / .map / test / docs / markdown 等），
// 大幅减少 NSIS 需要打包和解压的文件数量（从数万小文件降至核心运行时文件），极大加速安装速度。
log('pruning dev artifacts and non-runtime files from harness node_modules')
pruneNodeModules(harnessTree)

// 剪掉与目标平台无关的原生变体：musl 构建（`@koromix/koffi-linux-x64/musl_x64/`）
// 与非目标架构的 prebuilds（`node-pty/prebuilds/linux-arm64/` 等）。
//
// 为什么必须在上面的 prune 之后、且必须在打包之前：linuxdeploy 会遍历 AppDir 内
// **每一个** ELF 并解析动态依赖，而 musl 变体依赖 `libc.musl-x86_64.so.1`——在 glibc
// 的 ubuntu runner 上无解，于是**整个 AppImage 打包失败**，且 tauri-bundler 默认
// 会把 linuxdeploy 的真实报错吞掉，只留下无信息量的 `failed to run linuxdeploy`。
// （2026-09-11 真实事故；deb 正常是因为它不解析 ELF 依赖。）
//
// 目标平台由 verify-target 的三来源优先级解析（argv → TAURI_ENV_TARGET_TRIPLE →
// rustc host）。解析不到时回退到当前进程宿主——这与「组装的就是本机 Node」一致，
// 不会比现有行为更保守。**Windows/macOS 打包不经过 linuxdeploy**，此步对它们只是
// 顺手省体积，无行为差异。
log('pruning foreign-platform native variants from harness node_modules')
const { expected: resolvedPruneTarget } = resolveExpectedTarget([])
const pruneTarget = resolvedPruneTarget ?? { platform: process.platform, arch: process.arch }
const { removed: removedVariants } = pruneForeignPlatformVariants(harnessTree, pruneTarget)
log(`pruned ${removedVariants.length} foreign-platform variant dir(s) for ${pruneTarget.platform}/${pruneTarget.arch}`)

// 组装后健全性门禁：树内不得有逃出树外的链接（规则1），桌面插件入口的裸导入必须
// 能在树内解析（规则2）。这是「装得上、起不来」一类缺陷的唯一静态防线——上面两步
// 各自的判据写错都不会让任何编译检查变红，只有 Harness 启动才报错。
// 失败时直接终止组装：带着一颗已知不完整的树继续打包，产物注定起不来。
log('verifying assembled harness tree integrity')
const treeProblems = [...verifyNoEscapingLinks(harnessTree), ...verifyPluginBareImports(harnessTree)]
if (treeProblems.length > 0) {
  for (const problem of treeProblems) {
    const entry = problem.entry ?? `${problem.pkg}: ${problem.file.replace(harnessTree, '<tree>')}`
    console.error(`  ✗ ${entry}${problem.target ? `  →  ${problem.target}` : ''}`)
    if (problem.details) console.error(`      · ${problem.details.join(', ')}`)
  }
  throw new Error(
    `组装后的依赖树不健全（${treeProblems.length} 处）：见上。` +
      '继续打包只会产出「装得上、起不来」的安装包。'
  )
}
log(`harness tree integrity OK（规则1/规则2 通过）`)

// Wrapper entry, hide patch, and patch layer.
// plugin-safety-guard.mjs 是 harness-node-entry.mjs 的运行时依赖（入口直接
// import 它），必须一起打包。copyBuildFiles 自己维护文件清单。
copyBuildFiles()

// ---------------------------------------------------------------------------
// 6. MANIFEST.json：组装时间、lockfile hash、锁定版本（任务 0.3）。
//    运行时在 src-tauri 侧做 warning 级比对（阶段 7 的 build.rs 不做硬校验）。
// ---------------------------------------------------------------------------
const manifest = buildManifest(join(staging, 'package-lock.json'))
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

log(`manifest → ${manifestPath} (lockfile ${manifest.lockfileHash.slice(0, 12)}…)`)
log('done')

function readdirSafe(directory) {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}
