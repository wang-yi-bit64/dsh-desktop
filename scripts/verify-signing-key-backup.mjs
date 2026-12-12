#!/usr/bin/env node
/**
 * verify-signing-key-backup.mjs — 更新签名密钥的「还在、还对得上、还有备份」检查。
 *
 * ## 为什么需要这个守卫
 *
 * 自动更新的完整性只压在一对 minisign 密钥上（ADR-046 明确：不引入双公钥过渡，
 * 不接 OS 代码签名）。公钥被编译进**每一个已发布的二进制**，私钥只存在于发布机
 * 的 `~/.tauri/dsh-desktop.key`（外加 `~/.tauri/backup/` 的离线副本）。这意味着：
 *
 *   · 私钥丢失 = 已发布客户端永远拒绝新版本（不可恢复，只能让用户重装新公钥的包）；
 *   · 备份漂移 = 你以为备份还在，实际它对应的是**旧公钥**——真出事时备份救不了场。
 *
 * 这两种情况在正常开发中都是**静默**的：构建照过，CI 在没有 secret 时才报错。
 * 等到发版那一刻才发现，代价最大。所以把「公钥 ↔ 主私钥旁的 .pub ↔ 备份的 .pub」
 * 三方比对做成一条可随时手动跑的检查。
 *
 * ## 检查项
 *
 * | 编号 | 检查 | 级别 |
 * |------|------|------|
 * | K1 | `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` 能解出公钥行 | 错误 |
 * | K2 | `<key-dir>/dsh-desktop.key.pub` 存在且与配置公钥一致 | 错误 |
 * | K3 | `<key-dir>/backup/` 下至少有一份 `.pub`，且至少一份与配置公钥一致 | 错误 |
 *
 * 比对的是**公钥材料行**（minisign 文件里 `untrusted comment:` 之后那一行），
 * 不是整份文件——注释行只是给人看的 `key id`，不承载密钥本身。
 *
 * **仅公钥比对**：本脚本只比对 `.pub` 的公钥材料，**不**读取、不验证私钥本身。
 * 私钥是否存在、可读、能签名，必须另由发布机做「签名 → 验签」恢复测试（见 runbook）。
 *
 * **真检查是手动的**：它读的是某台具体机器上的密钥目录，普通检出/CI 机上没有私钥
 * （缺席是正常的），进分档只会得到一条恒定绿或恒定红的零信息步骤。发布机在发版
 * 前手动跑它；CI 用仓库 secret 另行校验（见 README「Auto-update and the signing key」）。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/verify-signing-key-backup.mjs                    # 默认 ~/.tauri
 * node scripts/verify-signing-key-backup.mjs --key-dir=/path     # 指定密钥目录
 * node scripts/verify-signing-key-backup.mjs --self-test         # 纯逻辑自检
 * ```
 *
 * 退出码：`0` 通过 · `1` 有问题或自检失败 · `2` 参数错误。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tauriConfPath = join(projectRoot, 'src-tauri', 'tauri.conf.json')

/** 从一段公钥文本里取出真正的密钥材料行（跳过空行与 `untrusted comment:` 头）。 */
function extractKeyLine(text) {
  if (!text) return null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('untrusted comment:')) continue
    if (line.startsWith('#')) continue
    return line
  }
  return null
}

/** 配置里的 pubkey 是 base64(公钥文件全文)；解出并取密钥行。 */
function decodeConfigPubkey(base64) {
  if (typeof base64 !== 'string' || base64.length === 0) return null
  try {
    return extractKeyLine(Buffer.from(base64, 'base64').toString('utf8'))
  } catch {
    return null
  }
}

/** 某份 `.pub` 文本是否与期望公钥一致（只比密钥材料行）。 */
function keysMatch(expectedKeyLine, candidateText) {
  return Boolean(expectedKeyLine) && extractKeyLine(candidateText) === expectedKeyLine
}

/**
 * 纯判定：给定期望公钥、主 `.pub` 文本、备份列表，返回问题清单。
 * @param {{expectedKeyLine: string|null, primaryText: string|null, backups: Array<{name: string, text: string}>}} input
 * @returns {Array<{kind: string, message: string}>}
 */
function auditKeyBackup({ expectedKeyLine, primaryText, backups }) {
  const issues = []
  if (!expectedKeyLine) {
    issues.push({ kind: 'no-expected', message: '无法从 tauri.conf.json 解出公钥行——配置被改坏或字段搬家' })
  }
  if (primaryText == null) {
    issues.push({ kind: 'primary-missing', message: '找不到主私钥旁的 .pub（dsh-desktop.key.pub）——这台机器可能没有签名私钥' })
  } else if (expectedKeyLine && !keysMatch(expectedKeyLine, primaryText)) {
    issues.push({ kind: 'primary-mismatch', message: 'dsh-desktop.key.pub 与配置公钥不一致——私钥和已发布版本对不上，可能拿错了密钥' })
  }
  if (!Array.isArray(backups) || backups.length === 0) {
    issues.push({ kind: 'no-backup', message: 'backup/ 下没有任何 .pub 备份——私钥丢失后不可恢复' })
  } else if (expectedKeyLine && !backups.some((b) => keysMatch(expectedKeyLine, b.text))) {
    issues.push({ kind: 'backup-mismatch', message: 'backup/ 下的 .pub 全都与配置公钥不一致——备份对应的是别的密钥，救不了场' })
  }
  return issues
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function realCheck(args) {
  const keyDirArg = args.find((arg) => arg.startsWith('--key-dir='))
  const keyDir = keyDirArg ? resolve(keyDirArg.slice('--key-dir='.length)) : join(homedir(), '.tauri')

  const conf = readText(tauriConfPath)
  if (conf == null) {
    console.error(`❌ 找不到 ${tauriConfPath}`)
    return 1
  }
  let expectedKeyLine = null
  try {
    expectedKeyLine = decodeConfigPubkey(JSON.parse(conf)?.plugins?.updater?.pubkey)
  } catch (cause) {
    console.error(`❌ tauri.conf.json 解析失败：${cause.message}`)
    return 1
  }

  const primaryPath = join(keyDir, 'dsh-desktop.key.pub')
  const primaryText = readText(primaryPath)

  const backupDir = join(keyDir, 'backup')
  const backups = []
  if (existsSync(backupDir)) {
    for (const name of readdirSync(backupDir)) {
      if (!name.endsWith('.pub')) continue
      backups.push({ name, text: readText(join(backupDir, name)) ?? '' })
    }
  }

  console.log('[verify-signing-key-backup] 更新签名密钥备份检查')
  console.log(`  · 配置公钥行：${expectedKeyLine ? expectedKeyLine.slice(0, 16) + '…' : '(解不出)'}`)
  console.log(`  · 主 .pub：${primaryText == null ? '(缺失)' : primaryPath}`)
  console.log(`  · 备份 .pub：${backups.length} 份（${backupDir}）`)

  const issues = auditKeyBackup({ expectedKeyLine, primaryText, backups })
  if (issues.length === 0) {
    console.log('  ✅ 公钥 ↔ 主 .pub ↔ 备份三方一致（仅公钥比对；私钥可签名性需另做恢复测试）')
    return 0
  }
  for (const issue of issues) console.error(`  ❌ [${issue.kind}] ${issue.message}`)
  console.error(`\n  ${issues.length} 处问题。发布前必须补齐——私钥丢失是不可恢复的用户可见故障。`)
  return 1
}

function selfTest() {
  let failed = 0
  const check = (label, ok) => {
    if (ok) console.log(`PASS ${label}`)
    else {
      failed += 1
      console.error(`FAIL ${label}`)
    }
  }
  const key = 'RWQC0gTwgbLTOo4AZ2nn8xLPnNPA5M19BNrYu4eNBQ/SVHm27eQ8RnIO'
  const other = 'RWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  const pub = (k) => `untrusted comment: minisign public key: 3AD3B281F004D202\n${k}\n`

  check('extractKeyLine 跳过 untrusted comment 头', extractKeyLine(pub(key)) === key)
  check('extractKeyLine 对空文本返回 null', extractKeyLine('') === null)
  check(
    'decodeConfigPubkey 从 base64 还原密钥行',
    decodeConfigPubkey(Buffer.from(pub(key), 'utf8').toString('base64')) === key
  )
  check('keysMatch 忽略注释行、只比密钥行', keysMatch(key, pub(key)))
  check('keysMatch 识别不同密钥', !keysMatch(key, pub(other)))

  const base = { expectedKeyLine: key, primaryText: pub(key), backups: [{ name: 'a.pub', text: pub(key) }] }
  check('三方一致 → 无问题', auditKeyBackup(base).length === 0)
  check(
    '主 .pub 缺失 → primary-missing',
    auditKeyBackup({ ...base, primaryText: null }).some((i) => i.kind === 'primary-missing')
  )
  check(
    '主 .pub 不匹配 → primary-mismatch',
    auditKeyBackup({ ...base, primaryText: pub(other) }).some((i) => i.kind === 'primary-mismatch')
  )
  check(
    '无备份 → no-backup',
    auditKeyBackup({ ...base, backups: [] }).some((i) => i.kind === 'no-backup')
  )
  check(
    '备份全不匹配 → backup-mismatch',
    auditKeyBackup({ ...base, backups: [{ name: 'a.pub', text: pub(other) }] }).some((i) => i.kind === 'backup-mismatch')
  )
  check(
    '解不出期望公钥 → no-expected（不得因缺判据而静默通过）',
    auditKeyBackup({ ...base, expectedKeyLine: null }).some((i) => i.kind === 'no-expected')
  )

  if (failed > 0) {
    console.error(`\nverify-signing-key-backup self-test: ${failed} 项失败`)
    return 1
  }
  console.log('\n✅ verify-signing-key-backup 自检通过（三方比对 + 缺失/不匹配 各出口）')
  return 0
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) return selfTest()
  const unknown = args.filter((arg) => arg.startsWith('-') && !arg.startsWith('--key-dir='))
  if (unknown.length > 0) {
    console.error(`未知参数：${unknown.join(' ')}\n用法：node scripts/verify-signing-key-backup.mjs [--key-dir=<path>] [--self-test]`)
    return 2
  }
  return realCheck(args)
}

process.exit(main())
