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
 * | K3 | `<key-dir>/dsh-desktop.key`（**私钥本体**）存在，且其 key id 与配置公钥一致 | 错误 |
 * | K4 | `<key-dir>/backup/` 下至少有一份 `.pub`，且至少一份与配置公钥一致 | 错误 |
 * | K5 | `backup/` 下至少有一份**私钥** `.key` 副本，且其 key id 与配置公钥一致 | 错误 |
 *
 * 只比 `.pub` 是不够的：私钥被误删/换掉时 `.pub` 可能完好无损，检查照样全绿。
 * 所以 K3/K5 直接读**私钥材料**（minisign 私钥里偏移 54 起的 8 字节 `keynum`），
 * 与公钥材料行里偏移 2 起的同一 `keynum` 比对——这能发现「私钥丢了/换了」。
 *
 * 但**带口令**的私钥（`kdf_alg` 为 `Sc`）会用 KDF 派生密钥流把 keynum 一并加密，偏移
 * 54..62 是密文、不是明文 key id。这类私钥无法在没有口令时静态比对，脚本只报「未检查」
 * 警告（**不误报不匹配**），真正的可用性校验交由 §C 恢复演练的**实际签名/验签**兜底。
 *
 * ⚠️ **这只是静态一致性检查**：key id 一致只说明静态上私钥与公钥指向同一密钥，但**不证明**
 * 私钥文件能解密、能实际签出可被该公钥验证的签名（文件仍可能损坏/口令错）。发布前
 * 另做一次**恢复演练**（见 `docs/runbook/rotate-signing-key.md` §C）：用备份私钥签一个
 * 一次性文件、再用配置公钥验签。
 *
 * 比对的是**密钥材料行**（minisign 文件里 `untrusted comment:` 之后那一行），
 * 不是整份文件——注释行只是给人看的 `key id`，不承载密钥本身。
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

/**
 * 把密钥文件文本归一成 minisign 明文文档。
 *
 * Tauri CLI `signer generate` 会把整份 minisign 文档再 base64 一层写进 `.pub`/`.key`
 * （配置里的 `pubkey` 就是 `.pub` 的内容，逐字节相同）。手写的密钥则可能是裸
 * minisign 文本。两种都要认：
 *  - 首个非空行以 `untrusted comment:` 开头 ⇒ 已是明文，原样返回；
 *  - 否则把整段（去空白）当 base64 解码，解出含 `untrusted comment:` 就采用；
 *  - 都不像就原样返回（交给调用方判空/不匹配，不静默当成功）。
 */
function normalizeKeyText(text) {
  if (text == null) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  const firstLine = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'))
  if (firstLine && firstLine.startsWith('untrusted comment:')) return text
  try {
    const decoded = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8')
    if (decoded.includes('untrusted comment:')) return decoded
  } catch {
    /* 落到原样返回 */
  }
  return text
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

/** 某份 `.pub` 文本是否与期望公钥一致（先归一，再只比密钥材料行）。 */
function keysMatch(expectedKeyLine, candidateText) {
  return Boolean(expectedKeyLine) && extractKeyLine(normalizeKeyText(candidateText)) === expectedKeyLine
}

/**
 * 从公钥材料行取出 minisign `keynum`（8 字节，偏移 2）。
 * 结构：sig_alg[2] + keynum[8] + pk[32] = 42 字节。长度不符返回 null（不硬判）。
 */
function keyIdFromPublicKeyLine(line) {
  if (!line) return null
  try {
    const bytes = Buffer.from(line, 'base64')
    if (bytes.length !== 42) return null
    return bytes.subarray(2, 10).toString('hex')
  } catch {
    return null
  }
}

/**
 * 检查私钥文本里的 `keynum` 能否**静态**读取。
 *
 * minisign 私钥 158 字节：sig_alg[2]+kdf_alg[2]+chk_alg[2]+salt[32]+opslimit[8]
 * +memlimit[8]+keynum_sk[8]+sk[64]+chk[32]。仅当 `kdf_alg` 为全 0（无口令）时
 * `keynum_sk` 才是明文；带口令（`kdf_alg` 为 `Sc`）时 keynum_sk/sk/chk 都被 KDF
 * 派生密钥流加密，偏移 54..62 是**密文**，不能当作 key id 与公钥比对。
 *
 * @returns {{status:'plain', keyId:string} | {status:'encrypted'} | {status:'invalid'}}
 */
function inspectSecretKeyText(text) {
  const line = extractKeyLine(normalizeKeyText(text))
  if (!line) return { status: 'invalid' }
  let bytes
  try {
    bytes = Buffer.from(line, 'base64')
  } catch {
    return { status: 'invalid' }
  }
  if (bytes.length !== 158) return { status: 'invalid' }
  // 真实 minisign 私钥的 sig_alg 恒为 "Ed"。仅当 sig_alg="Ed" 且 kdf_alg="Sc" 时才是
  // 「结构合法的加密私钥」；sig_alg="Ed" 且 kdf_alg 全 0 才是明文。其余（包括 158 字节
  // 但算法标识不对的垃圾数据）一律判 invalid → 进入失败出口，不能误当「未检查」放行。
  const sigAlg = bytes.subarray(0, 2)
  const kdfAlg = bytes.subarray(2, 4)
  const isEd = sigAlg[0] === 0x45 && sigAlg[1] === 0x64
  const isScrypt = kdfAlg[0] === 0x53 && kdfAlg[1] === 0x63
  const kdfIsZero = kdfAlg[0] === 0 && kdfAlg[1] === 0
  if (isEd && isScrypt) return { status: 'encrypted' }
  if (isEd && kdfIsZero) return { status: 'plain', keyId: bytes.subarray(54, 62).toString('hex') }
  return { status: 'invalid' }
}

/** 便捷取 key id：明文私钥返回 hex，加密/无效返回 null（调用方据此区分，不硬判）。 */
function keyIdFromSecretKeyText(text) {
  const info = inspectSecretKeyText(text)
  return info.status === 'plain' ? info.keyId : null
}

/**
 * 备份目录里「无配对 `.pub` 的私钥副本」的命名判定。
 *
 * 运维流程把私钥备份命名为 `dsh-desktop.key.$TS`（**不以 `.key` 结尾**），因此不能只认
 * `.key` 后缀，要按 `dsh-desktop.key` 前缀识别；配对了 `.pub` 的基名已在主循环处理，
 * 这里跳过避免重复。真正的有效性仍交由 `inspectSecretKeyText` 解析排除。
 */
function isUnpairedPrivateBackupName(name, allNames) {
  if (name.endsWith('.pub')) return false
  if (allNames.includes(`${name}.pub`)) return false
  return (
    name === 'dsh-desktop.key' ||
    name.startsWith('dsh-desktop.key.') ||
    name.endsWith('.key')
  )
}

/**
 * 纯判定：给定期望公钥、主 `.pub`/私钥文本、备份列表，返回问题清单。
 * @param {{
 *   expectedKeyLine: string|null,
 *   primaryText: string|null,
 *   primarySecretText?: string|null,
 *   backups: Array<{name: string, text: string|null, secretText?: string|null}>
 * }} input
 * @returns {Array<{kind: string, message: string}>}
 */
function auditKeyBackupDetailed({ expectedKeyLine, primaryText, primarySecretText = null, backups }) {
  const issues = []
  const warnings = []
  const list = Array.isArray(backups) ? backups : []
  if (!expectedKeyLine) {
    issues.push({ kind: 'no-expected', message: '无法从 tauri.conf.json 解出公钥行——配置被改坏或字段搬家' })
  }
  const expectedKeyId = keyIdFromPublicKeyLine(expectedKeyLine)
  // 配置公钥解不出 key id 时，K3/K5 的 id 比对会整段跳过、退化成「只查存在」——
  // 那样一把完全不同的私钥也能让检查全绿。这里显式报错，绝不静默放行。
  if (expectedKeyLine && !expectedKeyId) {
    issues.push({
      kind: 'no-key-id',
      message: '配置公钥行解不出 key id（不是 42 字节的 minisign 公钥）——无法核对私钥，配置可能被截断/改坏',
    })
  }

  // K2 —— 主 .pub 在场且指向配置公钥
  if (primaryText == null) {
    issues.push({ kind: 'primary-missing', message: '找不到主私钥旁的 .pub（dsh-desktop.key.pub）——这台机器可能没有签名私钥' })
  } else if (expectedKeyLine && !keysMatch(expectedKeyLine, primaryText)) {
    issues.push({ kind: 'primary-mismatch', message: 'dsh-desktop.key.pub 与配置公钥不一致——私钥和已发布版本对不上，可能拿错了密钥' })
  }

  // K3 —— 主私钥本体在场，且 key id 与配置公钥一致（.pub 完好但 .key 被删/换的情况）。
  // 加密私钥（kdf_alg=Sc）的 keynum 是密文，无法静态比对：报「未检查」警告而非误报不匹配。
  if (primarySecretText == null) {
    issues.push({ kind: 'private-missing', message: '找不到主私钥本体（dsh-desktop.key）——只有 .pub 无法签名，发版会失败' })
  } else if (expectedKeyId) {
    const info = inspectSecretKeyText(primarySecretText)
    if (info.status === 'plain') {
      if (info.keyId !== expectedKeyId) {
        issues.push({ kind: 'private-mismatch', message: 'dsh-desktop.key 的 key id 与配置公钥不一致——私钥签不出已发布版本认的签名' })
      }
    } else if (info.status === 'encrypted') {
      warnings.push({
        kind: 'private-id-unchecked',
        message: '主私钥 dsh-desktop.key 带口令（kdf_alg=Sc），keynum 为密文，无法静态核对 key id——已跳过（不误报不匹配），请以 §C 恢复演练的实际签名/验签为准',
      })
    } else {
      // 截断/无法解析的私钥材料必须进入失败出口。
      issues.push({ kind: 'private-mismatch', message: 'dsh-desktop.key 的私钥材料无法解析（可能被截断/损坏）——无法确认它就是配置公钥对应的私钥' })
    }
  }

  // K4 —— 至少一份 .pub 备份，且指向配置公钥。读取失败（权限/损坏）单独报，
  // 别伪装成「没有备份」或「不匹配」（否则用户会去重新备份，而真正原因是读不了）。
  const backupPubFiles = list.filter((b) => typeof b.name === 'string' && b.name.endsWith('.pub'))
  const unreadablePubs = backupPubFiles.filter((b) => b.readError)
  if (unreadablePubs.length > 0) {
    issues.push({
      kind: 'backup-unreadable',
      message: `备份 .pub 无法读取：${unreadablePubs.map((b) => b.name).join(', ')}——权限/损坏，不能当成「没有备份」或「不匹配」`,
    })
  }
  const backupPubs = backupPubFiles.filter((b) => b.text != null)
  if (backupPubFiles.length === 0) {
    issues.push({ kind: 'no-backup', message: 'backup/ 下没有任何 .pub 备份——私钥丢失后不可恢复' })
  } else if (backupPubs.length > 0 && expectedKeyLine && !backupPubs.some((b) => keysMatch(expectedKeyLine, b.text))) {
    issues.push({ kind: 'backup-mismatch', message: 'backup/ 下的 .pub 全都与配置公钥不一致——备份对应的是别的密钥，救不了场' })
  }

  // K5 —— 至少一份私钥 .key 备份，且其 key id 与配置公钥一致（只备份 .pub 救不了场）。
  // 加密备份私钥同样只报「未检查」警告；截断/无法解析的仍进入失败出口。
  const backupSecrets = list.filter((b) => b.secretText != null)
  if (backupSecrets.length === 0) {
    issues.push({ kind: 'no-backup-private', message: 'backup/ 下没有任何私钥（.key）副本——.pub 备份无法用来签名，私钥丢失仍不可恢复' })
  } else if (expectedKeyId) {
    const infos = backupSecrets.map((b) => inspectSecretKeyText(b.secretText))
    const hasPlainMatch = infos.some((info) => info.status === 'plain' && info.keyId === expectedKeyId)
    const hasEncrypted = infos.some((info) => info.status === 'encrypted')
    const hasInvalid = infos.some((info) => info.status === 'invalid')
    if (!hasPlainMatch) {
      if (hasEncrypted) {
        warnings.push({
          kind: 'backup-private-id-unchecked',
          message: 'backup/ 下的私钥副本带口令（kdf_alg=Sc），keynum 为密文，无法静态核对 key id——已跳过（不误报不匹配），请以 §C 恢复演练为准备份可用',
        })
      }
      // 截断/损坏的私钥材料（invalid）必须失败；纯「全部明文但都对不上」也失败。
      if (hasInvalid || !hasEncrypted) {
        issues.push({ kind: 'backup-private-mismatch', message: 'backup/ 下的私钥 key id 全都与配置公钥不一致（或有无法解析的材料）——备份私钥签不出当前公钥认的签名' })
      }
    }
  }
  return { issues, warnings }
}

/** 兼容旧调用：只取失败项（自检里绝大多数断言只看 issues）。 */
function auditKeyBackup(input) {
  return auditKeyBackupDetailed(input).issues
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
  const primarySecretPath = join(keyDir, 'dsh-desktop.key')
  const primarySecretText = readText(primarySecretPath)

  const backupDir = join(keyDir, 'backup')
  const backups = []
  if (existsSync(backupDir)) {
    const names = readdirSync(backupDir)
    for (const name of names) {
      if (!name.endsWith('.pub')) continue
      const base = name.slice(0, -'.pub'.length) // dsh-desktop.key.<ts>.pub → dsh-desktop.key.<ts>
      const pubText = readText(join(backupDir, name))
      backups.push({
        name,
        text: pubText,
        readError: pubText == null,
        secretText: readText(join(backupDir, base)),
      })
    }
    // 有私钥副本但没配 .pub 的，也纳入（K5 仍可凭 key id 校验）。运维流程把备份命名为
    // `dsh-desktop.key.$TS`（**不以 `.key` 结尾**），故按 `dsh-desktop.key` 前缀识别，
    // 而非只看 `.key` 后缀；并用密钥解析排除 README/垃圾等无效文件。
    for (const name of names) {
      if (!isUnpairedPrivateBackupName(name, names)) continue
      const secretText = readText(join(backupDir, name))
      if (inspectSecretKeyText(secretText).status === 'invalid') continue
      backups.push({ name, text: null, secretText })
    }
  }

  console.log('[verify-signing-key-backup] 更新签名密钥备份检查')
  console.log(`  · 配置公钥行：${expectedKeyLine ? expectedKeyLine.slice(0, 16) + '…' : '(解不出)'}`)
  console.log(`  · 主 .pub：${primaryText == null ? '(缺失)' : primaryPath}`)
  console.log(`  · 主私钥：${primarySecretText == null ? '(缺失)' : primarySecretPath}`)
  console.log(`  · 备份：${backups.length} 份（.pub ${backups.filter((b) => b.text != null).length} · .key ${backups.filter((b) => b.secretText != null).length}，${backupDir}）`)

  const { issues, warnings } = auditKeyBackupDetailed({ expectedKeyLine, primaryText, primarySecretText, backups })
  for (const warning of warnings) console.warn(`  ⚠️ [${warning.kind}] ${warning.message}`)
  if (issues.length === 0) {
    if (warnings.length > 0) {
      // 有「未检查」项时**不得**宣称全部一致，否则会把未验证当成已验证放行。
      console.log(`  ⚠️ 未发现不一致，但有 ${warnings.length} 项「未检查」（见上方警告）——静态检查无法证明加密私钥与公钥配对`)
    } else {
      console.log('  ✅ 配置公钥 ↔ 主私钥/.pub ↔ 备份私钥/.pub 全部一致（静态一致性）')
    }
    console.log('  ⚠️ 静态检查不证明私钥可签名；发布前请按 rotate-signing-key.md §C 做恢复演练。')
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
  // 造一对字节长度合规的 minisign 材料，好让 key id 解析走真实路径：
  // 公钥 42 字节（keynum @2）、**无口令**私钥 158 字节（kdf_alg=0，keynum @54 明文）。
  const fixture = (idHex) => {
    const pubBytes = Buffer.alloc(42, 0x11)
    Buffer.from(idHex, 'hex').copy(pubBytes, 2)
    const secBytes = Buffer.alloc(158, 0x22)
    secBytes[0] = 0x45 // 'E'
    secBytes[1] = 0x64 // 'd' —— 真实 minisign 私钥 sig_alg 恒为 "Ed"
    secBytes[2] = 0 // kdf_alg 全 0 = 无口令，keynum 区为明文
    secBytes[3] = 0
    Buffer.from(idHex, 'hex').copy(secBytes, 54)
    return { pubLine: pubBytes.toString('base64'), secretLine: secBytes.toString('base64') }
  }
  const A = fixture('aabbccddeeff0011')
  const B = fixture('1122334455667788')
  const pub = (f) => `untrusted comment: minisign public key: 3AD3B281F004D202\n${f.pubLine}\n`
  const sec = (f) => `untrusted comment: minisign encrypted secret key\n${f.secretLine}\n`
  const key = A.pubLine
  const other = B.pubLine
  // 该夹具是 **Tauri CLI 真实生成** 的一次性加密测试私钥（口令仅用于测试，**非发布密钥**）：
  //   npx @tauri-apps/cli@2 signer generate -w /tmp/dshfix/testkey --password 'test-only-not-a-release-key'
  // encryptedSecretRaw 即 `/tmp/dshfix/testkey` 的完整内容（Tauri 写出的 base64 包装 minisign 文档），
  // 解出为 158 字节：sig_alg="Ed"、kdf_alg="Sc"、chk_alg="B2"，keynum 区为 KDF 密文（与任何公钥 key id 无关）。
  // 固定夹具、不每次重生成，保证自检可重复；只使用测试口令，绝不使用真实发布私钥。
  const encryptedSecretRaw = "dW50cnVzdGVkIGNvbW1lbnQ6IHJzaWduIGVuY3J5cHRlZCBzZWNyZXQga2V5ClJXUlRZMEl5SHZzeHdSNGZBUE5HdXMzc1Z6WWx4WmZSM01NbEtKTHlGaEtJdjN3Y0tHOEFBQkFBQUFBQUFBQUFBQUlBQUFBQTk4Nm0rSVgwd0N3UmNSaytyZkh5dy9WY1Z3OEZ5Qk8xNmNwU3lNbWVvbER0SWFNTEFvWUk3bUVab0hSZEhzRkppSWYxbGh3SExyd2V1c1p5Q250Q2E1cVVEd2lXNzhBbzhWYm1icEJjT291TTlPclNNMEpCRm1vc3pzTHFFTklmRUNyMTUrMElqMlU9Cg=="
  const secEnc = encryptedSecretRaw

  check('extractKeyLine 跳过 untrusted comment 头', extractKeyLine(pub(A)) === key)
  check('extractKeyLine 对空文本返回 null', extractKeyLine('') === null)
  check(
    'decodeConfigPubkey 从 base64 还原密钥行',
    decodeConfigPubkey(Buffer.from(pub(A), 'utf8').toString('base64')) === key
  )
  check('keysMatch 忽略注释行、只比密钥行', keysMatch(key, pub(A)))
  check('keysMatch 识别不同密钥', !keysMatch(key, pub(B)))
  check('公钥 key id 从材料行解析', keyIdFromPublicKeyLine(key) === 'aabbccddeeff0011')
  check('私钥 key id 从材料行解析', keyIdFromSecretKeyText(sec(A)) === 'aabbccddeeff0011')
  check('公钥与私钥 key id 一致', keyIdFromPublicKeyLine(key) === keyIdFromSecretKeyText(sec(A)))

  // 备份枚举必须接受运维文档的时间戳命名 `dsh-desktop.key.$TS`（无配对 .pub）。
  const tsName = 'dsh-desktop.key.20260101T000000Z'
  check('备份枚举接受时间戳命名（无配对 .pub）', isUnpairedPrivateBackupName(tsName, [tsName]))
  check(
    '备份枚举跳过已配对的私钥基名（避免与主循环重复）',
    !isUnpairedPrivateBackupName(tsName, [tsName, `${tsName}.pub`])
  )
  check('备份枚举忽略 README 等非密钥文件', !isUnpairedPrivateBackupName('README.txt', ['README.txt']))

  // Tauri `signer generate` 把整份 minisign 文档再 base64 一层写入 .pub/.key；
  // 这是真实磁盘格式，必须与裸 minisign 文本同样通过。
  const wrap = (doc) => Buffer.from(doc, 'utf8').toString('base64')
  check('Tauri base64 包装的 .pub 可归一后比对', keysMatch(key, wrap(pub(A))))
  check('Tauri base64 包装的 .key 可解出 key id', keyIdFromSecretKeyText(wrap(sec(A))) === 'aabbccddeeff0011')
  const wrappedBase = {
    expectedKeyLine: key,
    primaryText: wrap(pub(A)),
    primarySecretText: wrap(sec(A)),
    backups: [{ name: 'a.pub', text: wrap(pub(A)), secretText: wrap(sec(A)) }],
  }
  check('真实 Tauri 磁盘格式（base64 包装）三方一致 → 无问题', auditKeyBackup(wrappedBase).length === 0)

  const base = {
    expectedKeyLine: key,
    primaryText: pub(A),
    primarySecretText: sec(A),
    backups: [{ name: 'a.pub', text: pub(A), secretText: sec(A) }],
  }
  check('公钥/主私钥/备份私钥全一致 → 无问题', auditKeyBackup(base).length === 0)
  check(
    '主 .pub 缺失 → primary-missing',
    auditKeyBackup({ ...base, primaryText: null }).some((i) => i.kind === 'primary-missing')
  )
  check(
    '主 .pub 不匹配 → primary-mismatch',
    auditKeyBackup({ ...base, primaryText: pub(B) }).some((i) => i.kind === 'primary-mismatch')
  )
  check(
    '主私钥缺失（.pub 仍完好）→ private-missing',
    auditKeyBackup({ ...base, primarySecretText: null }).some((i) => i.kind === 'private-missing')
  )
  check(
    '主私钥 key id 不符（.pub 仍配对）→ private-mismatch',
    auditKeyBackup({ ...base, primarySecretText: sec(B) }).some((i) => i.kind === 'private-mismatch')
  )
  // 加密私钥：keynum 是密文，不能静态比对——只报「未检查」警告，绝不误报 mismatch。
  const encPrimary = auditKeyBackupDetailed({ ...base, primarySecretText: secEnc })
  check(
    '加密主私钥（kdf_alg=Sc）不误报 private-mismatch',
    !encPrimary.issues.some((i) => i.kind === 'private-mismatch')
  )
  check(
    '加密主私钥 → 报 private-id-unchecked 警告（不静默跳过）',
    encPrimary.warnings.some((w) => w.kind === 'private-id-unchecked')
  )
  const encBackup = auditKeyBackupDetailed({
    ...base,
    backups: [{ name: 'a.pub', text: pub(A), secretText: secEnc }],
  })
  check(
    '加密备份私钥不误报 backup-private-mismatch',
    !encBackup.issues.some((i) => i.kind === 'backup-private-mismatch')
  )
  check(
    '加密备份私钥 → 报 backup-private-id-unchecked 警告',
    encBackup.warnings.some((w) => w.kind === 'backup-private-id-unchecked')
  )
  // 158 字节但算法标识不对（sig_alg≠"Ed"）的垃圾数据 → invalid → 必须进入失败出口，
  // 不能因为「非全 0 kdf」就当成加密私钥报「未检查」放行。
  const garbage158 = Buffer.alloc(158, 0x22).toString('base64')
  check(
    '158 字节无效数据（算法标识不对）→ private-mismatch（不报未检查）',
    auditKeyBackupDetailed({ ...base, primarySecretText: garbage158 }).issues.some(
      (i) => i.kind === 'private-mismatch'
    )
  )
  check(
    '无 .pub 备份 → no-backup',
    auditKeyBackup({ ...base, backups: [] }).some((i) => i.kind === 'no-backup')
  )
  check(
    '.pub 备份全不匹配 → backup-mismatch',
    auditKeyBackup({ ...base, backups: [{ name: 'a.pub', text: pub(B), secretText: sec(B) }] }).some(
      (i) => i.kind === 'backup-mismatch'
    )
  )
  check(
    '只备份 .pub、没备份 .key → no-backup-private',
    auditKeyBackup({ ...base, backups: [{ name: 'a.pub', text: pub(A) }] }).some((i) => i.kind === 'no-backup-private')
  )
  check(
    '备份私钥 key id 不符 → backup-private-mismatch',
    auditKeyBackup({ ...base, backups: [{ name: 'a.pub', text: pub(A), secretText: sec(B) }] }).some(
      (i) => i.kind === 'backup-private-mismatch'
    )
  )
  check(
    '解不出期望公钥 → no-expected（不得因缺判据而静默通过）',
    auditKeyBackup({ ...base, expectedKeyLine: null }).some((i) => i.kind === 'no-expected')
  )
  check(
    '期望公钥行长度不对（解不出 key id）→ no-key-id（不得跳过 id 比对放绿）',
    auditKeyBackup({ ...base, expectedKeyLine: Buffer.alloc(41, 0x11).toString('base64') }).some(
      (i) => i.kind === 'no-key-id'
    )
  )
  check(
    '备份 .pub 读取失败 → backup-unreadable（不伪装成 no-backup / mismatch）',
    auditKeyBackup({
      ...base,
      backups: [{ name: 'bad.pub', text: null, readError: true, secretText: null }],
    }).some((i) => i.kind === 'backup-unreadable')
  )
  check(
    '主私钥材料被截断（157 字节）→ private-mismatch（不得当成正常）',
    auditKeyBackup({ ...base, primarySecretText: Buffer.alloc(157, 0x22).toString('base64') }).some(
      (i) => i.kind === 'private-mismatch'
    )
  )
  check(
    '备份私钥材料被截断（157 字节）→ backup-private-mismatch',
    auditKeyBackup({
      ...base,
      backups: [{ name: 'a.pub', text: pub(A), secretText: Buffer.alloc(157, 0x22).toString('base64') }],
    }).some((i) => i.kind === 'backup-private-mismatch')
  )

  if (failed > 0) {
    console.error(`\nverify-signing-key-backup self-test: ${failed} 项失败`)
    return 1
  }
  console.log('\n✅ verify-signing-key-backup 自检通过（公钥/主私钥/备份 .pub/.key + 缺失/不匹配 各出口）')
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
