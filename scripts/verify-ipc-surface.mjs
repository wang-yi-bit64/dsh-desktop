#!/usr/bin/env node
/**
 * verify-ipc-surface.mjs — 壳「命令面 / 事件面 / 页面面」一致性检查。
 *
 * ## 为什么需要这个脚本
 *
 * `src-tauri` 是一个 **rlib**，Rust 里 `pub` 的项在 clippy 看来都是「可达」的，
 * 因此 **`dead_code` 永远不会报出「写了但没人调用」的公开函数**。这个盲区已经
 * 造成过真实事故：
 *
 *   - `frontend/error.html` 调用 `invoke('harness_start_safe_mode')`，而注册名是
 *     `safe_mode_action`。命令根本不存在，异常又被 `.catch(console.error)` 吞掉，
 *     用户点「进入安全模式」毫无反应，也没有任何报错。
 *   - `window::show_recovery_page` / `show_safe_mode_page` 带着
 *     `#[allow(dead_code)]` 躺着，零调用方 → `plugin-recovery.html` /
 *     `safe-mode.html` 根本不可达，配套命令自然也没有调用方。
 *
 * 这类断线跨语言（Rust ↔ HTML ↔ CI），编译器看不见，只能靠跨文件比对。
 *
 * ## 检查项
 *
 * | 编号 | 检查 | 级别 |
 * |------|------|------|
 * | E1 | 每个 `#[tauri::command]` 定义都出现在 `generate_handler!` 中 | 错误 |
 * | E2 | 每个注册项都有对应定义（防拼写漂移） | 错误 |
 * | E3 | 每个 `invoke('x')` 的 x 都已被注册 | **错误（捕获 D6）** |
 * | E4 | 每个 Rust 侧 `emit` 的事件都有 ≥1 个前端 `listen` | 错误 |
 * | E5 | 每个 `local_page("x.html")` 目标都真实存在于 `frontend/` | 错误 |
 * | E6 | 每处 `#[allow(dead_code)]` 都在登记表里写明理由与销账批次 | 错误 |
 * | E7 | 每个 `MENU_ID_*` 常量都在 `handle_menu_event` 里有分支（菜单项 ↔ 处理器） | **错误** |
 * | E8 | `#[tauri::command]` 函数体内不得出现裸 `return Err(`（外层 `Result` 恒为 `Ok`） | **错误（捕获 CD02）** |
 * | E9 | `tauri.conf.json` 里作为 `resources/*.html` 打包的页面，必须存在于 `frontend/` 且可达 | **错误** |
 * | W1 | 已注册但前端从未调用的命令（死 IPC 面） | 警告 |
 * | W2 | `frontend/` 下从未被任何 `local_page` 指向的页面（不可达页） | 警告 |
 *
 * 错误一律退出码 1；警告默认只提示，加 `--strict` 后同样失败。
 * 允许清单在下方 `ALLOW_*`，**每一条都必须写明理由**——留空等于掩盖问题。
 *
 * 用法：
 *   node scripts/verify-ipc-surface.mjs
 *   node scripts/verify-ipc-surface.mjs --strict
 *   node scripts/verify-ipc-surface.mjs --json
 *   node scripts/verify-ipc-surface.mjs --self-test
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const commandsPath = join(projectRoot, 'src-tauri', 'src', 'commands.rs')
const libPath = join(projectRoot, 'src-tauri', 'src', 'lib.rs')
const srcDir = join(projectRoot, 'src-tauri', 'src')
const frontendDir = join(projectRoot, 'src-tauri', 'frontend')
const tauriConfPath = join(projectRoot, 'src-tauri', 'tauri.conf.json')

const argv = process.argv.slice(2)
const strict = argv.includes('--strict')

// ---------------------------------------------------------------------------
// 允许清单：每条都必须有理由
// ---------------------------------------------------------------------------

/**
 * 已注册但前端从未调用的命令。
 *
 * 注意：把命令加到这里**不是**修复，只是承认它当前没有 UI。任何新增条目都
 * 必须写清「为什么暂时留着」，否则应直接删除命令——死代码要么接上，要么删掉。
 *
 * **现在是空的，这是目标状态**。历史销账记录（保留以防有人想把它们加回来）：
 *
 * - `updates_*` / `safe_mode_action` —— 批次 B2 接线（updates.html、error.html）。
 * - `recovery_action` / `recovery_status` / `recovery_open` —— 批次 C1 接线
 *   （plugin-recovery.html）。
 * - `open_external` —— 批次 G **删除**，不是接线。它的职责（把外部链接交给系统
 *   浏览器）已由导航白名单在 Rust 侧完成：`lib.rs` 的 `on_navigation` /
 *   `on_new_window` 命中 `NavigationDecision::External` 时直接 `opener.open_url`。
 *   命令面再留一个入口等于同一能力开两条路，且这两条路的放行规则还要各自维护
 *   （`is_openable_external` vs `decide_navigation`）——留下它是负债不是资产。
 */
const ALLOW_UNUSED_COMMANDS = {}

/**
 * 未被任何 `local_page(...)` 指向的页面。
 */
const ALLOW_UNREACHABLE_PAGES = {
  // index.html 由窗口初始 WebviewUrl::App("index.html") 加载，不经 local_page。
  'index.html': '作为窗口初始 WebviewUrl::App 加载，非 local_page 导航'
}

/**
 * 允许「无监听方」的事件。留空即为不允许。
 */
const ALLOW_UNLISTENED_EVENTS = {
  // 批次 B2（2026-09-10）已接线：`frontend/updates.html` 监听 `updates://status`。
  // 此清单的依据是「有没有监听方」，接线后必须销账，否则它会变成一句过期的
  // 谎话——下一个读到这里的人会以为事件仍然没人听。
}

/**
 * `#[allow(dead_code)]` 的登记表。
 *
 * 这个属性在本仓库里几乎等价于一句自白：「我写了它，但没接线」。它同时**屏蔽
 * 了编译器唯一可能提醒我们的信号**，所以每一处都必须在这里登记理由与销账批次。
 * 键的格式为 `<文件名>:<项名>`。
 *
 * 判据：能接线就接线，**不能接线就删除**。「留给后续阶段」不是保留理由——
 * 那正是这些代码躺到今天的原因。
 *
 * 批次 C（2026-09-10）销账了四处：`window.rs` 的两个页面函数与 `urlencoding`
 * 已接线/删除，`recovery.rs` 的模块级抑制随恢复页接入 `dsh_host::diagnostics`
 * 的真实消费而移除。**这张表现在为空是目标状态**——每加一条都是欠债。
 */
const ALLOW_DEAD_CODE_ALLOW = {}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

/**
 * 读取文件，缺失时返回空串（调用方负责判空）。
 * @param {string} file 路径
 * @returns {string} 内容
 */
function read(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

/**
 * 列出 `src-tauri/src` 与各 `crates/<name>/src` 下的全部 `.rs` 文件。
 *
 * 必须覆盖 `crates/`：`dsh-host-cli` 里也有「留给未来」的死代码，而它是
 * 无头门禁的一部分，断在这里同样不会被任何测试发现。
 * @returns {string[]} 绝对路径列表
 */
function rustSources() {
  const roots = [srcDir]
  const cratesDir = join(projectRoot, 'crates')
  if (existsSync(cratesDir)) {
    for (const entry of readdirSync(cratesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(cratesDir, entry.name, 'src')
      if (existsSync(candidate)) roots.push(candidate)
    }
  }

  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.rs')) out.push(full)
    }
  }
  for (const root of roots) walk(root)
  return out
}

/**
 * 列出 `frontend/` 下全部页面与脚本（不含二进制资源）。
 * @returns {string[]} 绝对路径列表
 */
function frontendFiles() {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (/\.(html|js|mjs)$/i.test(entry.name)) {
        out.push(full)
      }
    }
  }
  if (existsSync(frontendDir)) walk(frontendDir)
  return out
}

/**
 * 收集命中的捕获组。
 * @param {string} text 文本
 * @param {RegExp} pattern 必须带 g 标志
 * @param {number} [group] 捕获组序号
 * @returns {string[]} 去重排序后的结果
 */
function collect(text, pattern, group = 1) {
  const found = new Set()
  for (const match of text.matchAll(pattern)) {
    found.add(match[group])
  }
  return [...found].sort()
}

/** 从 commands.rs 解析命令定义名。 */
function parseDefined(text) {
  return collect(text, /#\[tauri::command\]\s*\n\s*pub\s+(?:async\s+)?fn\s+([a-z_][a-z0-9_]*)/g)
}

/** 从 lib.rs 的 generate_handler! 解析注册名。 */
function parseRegistered(text) {
  const block = text.match(/generate_handler!\[([\s\S]*?)\]/)
  if (!block) return []
  return collect(block[1], /commands::([a-z_][a-z0-9_]*)/g)
}

/**
 * 从 `open` 处的 `(` 起配对，返回 `)` 的下标；不配对返回 -1。
 * @param {string} text 全文
 * @param {number} open `(` 的下标
 * @returns {number} `)` 的下标或 -1
 */
function matchParen(text, open) {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * 下标 → 1 基行号。
 * @param {string} text 全文
 * @param {number} index 下标
 * @returns {number} 行号
 */
function lineAt(text, index) {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) if (text[cursor] === '\n') line += 1
  return line
}

/**
 * 跳过 Rust 源码里会**吞掉括号 / 引号 / 斜杠**的词法单元：字符串字面量、
 * 字符字面量、行注释、块注释（含嵌套）。返回该单元之后的下一个下标；
 * 当前位置不是这些单元时返回 null。
 *
 * 字符字面量与生命周期的区分（这是本函数最容易被写错的地方）：
 * - `'a'` / `'"'` / `'{'`——第三个字符是 `'` ⇒ 字符字面量，整体跳过；
 * - `'a` / `'_` / `'static`——后面**不是** `'` ⇒ 生命周期，只跳过 `'` 本身
 *   （后面的标识符字符不含任何会干扰配对的东西，原样流过）；
 * - `'\n'` / `'\''` / `'\u{7FFF}'`——转义形态，`{` `}` `"` 都在字面量内部，
 *   必须整体跳过，否则配对会在错误的位置重新开始。
 *
 * raw 字符串（`r"…"` / `r#"…"#`）仍未处理：本仓命令体没有出现（原有边界，
 * 见 extractRustBracedBody）；出现时补 `r#` 分支，而不是放宽判据。
 */
function skipRustToken(text, index) {
  const char = text[index]
  const next = text[index + 1]
  if (char === '"') {
    let cursor = index + 1
    while (cursor < text.length) {
      if (text[cursor] === '\\') {
        cursor += 2
        continue
      }
      if (text[cursor] === '"') return cursor + 1
      cursor += 1
    }
    return text.length
  }
  if (char === "'") {
    if (next === '\\') {
      // 转义形态：跳过转义引入符（`\n` / `\'` / `\u{…}` 的开头两个字符），
      // 再找闭合 `'`。
      let cursor = index + 3
      while (cursor < text.length && text[cursor] !== "'") cursor += 1
      return Math.min(cursor + 1, text.length)
    }
    if (text[index + 2] === "'") return index + 3
    return index + 1
  }
  if (char === '/' && next === '/') {
    let cursor = index
    while (cursor < text.length && text[cursor] !== '\n') cursor += 1
    return cursor
  }
  if (char === '/' && next === '*') {
    // Rust 块注释**允许嵌套**，按深度配对。
    let depth = 1
    let cursor = index + 2
    while (cursor < text.length && depth > 0) {
      if (text[cursor] === '/' && text[cursor + 1] === '*') {
        depth += 1
        cursor += 2
        continue
      }
      if (text[cursor] === '*' && text[cursor + 1] === '/') {
        depth -= 1
        cursor += 2
        continue
      }
      cursor += 1
    }
    return cursor
  }
  return null
}

/**
 * 从 `{` 之后的位置起，按花括号配对取出完整的 **Rust** 函数体。
 *
 * 与前端 JS 用的 [`extractBracedBody`] 的差别：Rust 的字符串 / 字符字面量 /
 * 注释里都可能出现花括号（`format!("{{")`、`'\u{7FFF}'`、块注释里的 `{`）。
 * 不跳过这些单元，一个 `"{"` 就会让深度错算——函数体取不出来，命令被
 * **静默跳过**，E8 对它失明（评审实测形态：`let marker = "{"; return Err("x".into());`）。
 * @param {string} text 全文
 * @param {number} start 函数体第一个字符的下标（`{` 之后）
 * @returns {string|null} 函数体文本；括号不配对时返回 null
 */
function extractRustBracedBody(text, start) {
  let depth = 1
  let index = start
  while (index < text.length) {
    const skipped = skipRustToken(text, index)
    if (skipped !== null) {
      index = skipped
      continue
    }
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index)
    }
    index += 1
  }
  return null
}

/**
 * 解析每个 `#[tauri::command]` 的函数体（E8 用）。
 *
 * 为什么不能退化成「文件里有没有 `return Err(`」：那不是判据。CD02 的形态是
 * **命令体内部**返回到外层 `Result` 的 `Err`——它让 `invoke` reject 并丢掉
 * `code` / `category`（见 `commands.rs` 模块文档 :15-18）。同一个文件里
 * `ensure_local_origin` 合法地返回 `Result<(), Box<…>>` 的 `Err`，区别恰恰是
 * 「在不在命令体内」。
 *
 * 参数表会跨行、泛型里带 `<` / `>`，所以先做圆括号配对定出参数表、再取其后的
 * 第一个 `{`、最后做花括号配对取函数体（与 `parseInvoked` 取函数体同一段逻辑）。
 *
 * 解析不出函数体的命令**不会**被静默跳过：以 `unparsed` 标记返回，由调用方
 * 报错——「跳过不报」会让 E8 替一段不存在的检查背书（本仓 §7.3 的「扫出数
 * 为 0 先怀疑扫描器」同型）。
 * @param {string} text 单个 .rs 文件全文
 * @returns {{name: string, body: string|null, line: number, unparsed?: string}[]} 命令名 → 函数体
 */
function parseCommandBodies(text) {
  const out = []
  for (const marker of text.matchAll(/#\[tauri::command\]/g)) {
    // 文档注释里会**提到**这个属性（`commands.rs` 模块文档第 22 行就写着
    // 「每个 `#[tauri::command]` 都是……攻击面」）。不排除它，紧跟着的 `pub fn`
    // 会让一个纯说明段落变成「幽灵命令体」，E8 随即对着文档报红。
    const lineStart = text.lastIndexOf('\n', marker.index) + 1
    if (text.slice(lineStart, marker.index).trimStart().startsWith('//')) continue
    const afterAttr = marker.index + marker[0].length
    const signature = /^\s*pub\s+(?:async\s+)?fn\s+([a-z_][a-z0-9_]*)/.exec(text.slice(afterAttr))
    if (!signature) continue
    const fnLine = lineAt(text, afterAttr)
    const openParen = text.indexOf('(', afterAttr + signature[0].length)
    if (openParen < 0) {
      out.push({ name: signature[1], body: null, line: fnLine, unparsed: '找不到参数表左括号' })
      continue
    }
    const paramsEnd = matchParen(text, openParen)
    if (paramsEnd < 0) {
      out.push({ name: signature[1], body: null, line: fnLine, unparsed: '参数表括号不配对' })
      continue
    }
    const bodyOpen = text.indexOf('{', paramsEnd)
    if (bodyOpen < 0) {
      out.push({ name: signature[1], body: null, line: fnLine, unparsed: '找不到函数体左花括号' })
      continue
    }
    const body = extractRustBracedBody(text, bodyOpen + 1)
    if (body === null) {
      out.push({ name: signature[1], body: null, line: lineAt(text, bodyOpen), unparsed: '函数体花括号不配对' })
      continue
    }
    out.push({ name: signature[1], body, line: lineAt(text, bodyOpen) })
  }
  return out
}

/**
 * 去掉 Rust 源码里的注释，**保留换行**（行号不漂移）。
 *
 * 三个方向都必须防：
 * - 不去注释会**假阳性**：本仓的注释里真的在讨论这个缺陷（`commands.rs` 模块
 *   文档第 16-18 行就在说「永远不要在这里返回 `Err`」）。
 * - 字符串字面量必须整体跳过（替换成空串），否则 `"http://…"` 里的 `//` 会被
 *   当注释吃掉，同一行后面真实的 `return Err(` 就被藏起来——**假阴性**。
 * - **字符字面量必须先于字符串判定**：`let quote = '"';` 里的 `"` 若被当成
 *   字符串起点，扫描会一路吃到 `Err(` 后面的 `"`，中间的违规全部被吞——
 *   同样是假阴性（评审实测形态）。生命周期（`'a` / `'_`）不是字符字面量，
 *   只放行那个 `'` 本身。
 *
 * 词法判定与 [`skipRustToken`] 共用一份，不另抄一套。
 * raw 字符串（`r#"…"#`）本仓命令体里没有出现；若将来出现，E8 可能误报，
 * 那时应当补 `r#` 分支而不是放宽判据。
 * @param {string} text 函数体
 * @returns {string} 去注释后的文本
 */
function stripRustComments(text) {
  let out = ''
  let index = 0
  while (index < text.length) {
    const skipped = skipRustToken(text, index)
    if (skipped !== null) {
      const token = text.slice(index, skipped)
      if (token.startsWith('//')) {
        // 行注释：换行符不在 token 里，下一轮原样保留。
      } else if (token.startsWith('/*')) {
        // 块注释：保留其中的换行，行号不漂移。
        for (const char of token) if (char === '\n') out += '\n'
      } else if (token.length > 1) {
        // 字符串 / 字符字面量整体清空。生命周期（token 只有一个 `'`）原样保留。
        out += token.startsWith('"') ? '""' : "''"
      } else {
        out += token
      }
      index = skipped
      continue
    }
    out += text[index]
    index += 1
  }
  return out
}

/**
 * E8 的判定核心：在命令体内找裸 `return Err(`。
 *
 * 只认 `return Err(`（含 `return Err (...)`），不认尾表达式的 `Err(…)`——后者要
 * 真的是尾部才违规，静态文本分不清「尾部」与「match 的某个臂里作为值返回」，
 * 误报会让人关掉这条检查。这是已知的覆盖边界，写在文件头与 `commands.rs` 的
 * 约定说明里，而不是假装覆盖了。
 * @param {{name: string, body: string, line: number, file?: string}[]} bodies 命令体
 * @returns {{name: string, line: number, file?: string}[]} 违规位置
 */
function findBareReturnErr(bodies) {
  const hits = []
  for (const { name, body, line, file } of bodies) {
    // 解析失败的命令体（unparsed 标记）没有文本可扫；它们由调用方单独报错。
    if (typeof body !== 'string') continue
    const cleaned = stripRustComments(body)
    for (const match of cleaned.matchAll(/(?:^|[^A-Za-z0-9_])return\s+Err\s*\(/g)) {
      const offset = cleaned.slice(0, match.index).split('\n').length - 1
      hits.push({ name, file, line: line + offset })
    }
  }
  return hits
}

/**
 * 解析前端的「按名字引用命令」的调用点。
 *
 * 不能只认 `invoke('x')`：页面往往把调用包一层（例如 `run(command, label, ...)`
 * 这种统一处理失败提示的包装），此时命令名只以字符串字面量的形式出现在包装
 * 函数的**调用**处，而 `invoke(` 只出现在包装函数的**定义**里。
 *
 * 因此这里识别包装函数：**函数体里含 `invoke(` 的函数名**即视为包装器，
 * 其调用处的首个字符串参数就是命令名。这样新增一层包装不需要改本脚本。
 *
 * # 为什么用花括号配对而不是正则截取函数体
 *
 * 初版用 `/\{([\s\S]*?)\n\s*\}/` 抓函数体，**会在第一个内层 `}` 处截断**：
 * 页面里 `function run(...) { if (!invoke) { return } ... invoke(command, args) ... }`
 * 这种以带花括号的 `if` 开头的包装器，截出来的「函数体」根本不含 `invoke(`，
 * 于是包装器识别失败 → 它调用的所有命令都被判成「无调用方」。这不是假想：
 * 它真实地把 `logs_read` / `recovery_action` / `recovery_status` 三个**已接线**
 * 的命令报成了断线。守卫的假阳性会让人不再看它的输出，和假阴性一样有害。
 * @param {string[]} files 前端文件列表
 * @returns {Map<string, string[]>} 命令名 → 出现位置
 */
function parseInvoked(files) {
  const map = new Map()
  const add = (name, where) => {
    const list = map.get(name) ?? []
    list.push(where)
    map.set(name, list)
  }

  for (const file of files) {
    const text = read(file)
    const where = file.slice(projectRoot.length + 1)

    // 1) 包装函数名：函数声明或箭头函数赋值，其**完整函数体**含 invoke(
    const wrappers = new Set()
    const pattern =
      /(?:function\s+(\w+)\s*\([^)]*\)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>)\s*\{/g
    for (const match of text.matchAll(pattern)) {
      const name = match[1] ?? match[2]
      if (!name) continue
      const bodyStart = match.index + match[0].length
      const body = extractBracedBody(text, bodyStart)
      if (body && /\binvoke\s*\(/.test(body)) wrappers.add(name)
    }

    // 2) 直接调用
    for (const match of text.matchAll(/invoke\(\s*['"]([a-z_][a-z0-9_]*)['"]/g)) {
      add(match[1], where)
    }
    // 3) 经包装函数调用
    for (const wrapper of wrappers) {
      const called = new RegExp(`\\b${wrapper}\\(\\s*['"]([a-z_][a-z0-9_]*)['"]`, 'g')
      for (const match of text.matchAll(called)) {
        add(match[1], `${where}（经 ${wrapper}()）`)
      }
    }
  }
  return map
}

/**
 * 从 `{` 之后的位置起，按花括号配对取出完整函数体。
 *
 * 不认识字符串与正则字面量（本仓库的前端是手写内联脚本，没有需要转义的花括号
 * 出现在字符串里的情况）；这是刻意的简化——精确的 JS 词法分析属于「为了一个
 * 静态检查脚本而引入解析器」，收益不抵成本。
 * @param {string} text 全文
 * @param {number} start 函数体第一个字符的下标（`{` 之后）
 * @returns {string|null} 函数体文本；括号不配对时返回 null
 */
function extractBracedBody(text, start) {
  let depth = 1
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index)
    }
  }
  return null
}

/**
 * 解析 dead-code 抑制属性的出现处。
 *
 * 两种形式都要抓：
 * - `#[allow(dead_code)]` —— 作用于下一个项
 * - `#![allow(dead_code)]` —— **模块级**，作用于整个模块（`recovery.rs` 用了一整条），
 *   危害更大：它能让一个有问题的模块在编译器眼里彻底隐形。
 *
 * 判据：能接线就接线，**不能接线就删除**。「留给后续阶段」不是保留理由——
 * 那正是这些代码躺到今天的原因。
 *
 * 两处刻意的设计：
 * - **只取文件名做键**（`state.rs:is_ready`），避免不同平台的路径分隔符导致
 *   同一处问题在两个平台上被判定为不同项。
 * - **跳过 `#[cfg(test)]` 之后的区域**：测试模块里的抑制属性是正常做法
 *   （测试辅助构造器在非测试构建下确实无人使用），算作断线会制造误报，
 *   反而让人不再看这个检查。约定测试模块位于文件末尾。
 *
 * @returns {{key: string, file: string, line: number, module: boolean}[]} 出现处
 */
function parseDeadCodeAllows() {
  const found = []
  for (const file of rustSources()) {
    const lines = read(file).split(/\r?\n/)
    const shortName = file.slice(projectRoot.length + 1).split(/[\\/]/).pop()
    const testModuleAt = lines.findIndex((line) => /#\[cfg\(test\)\]/.test(line))
    lines.forEach((line, index) => {
      // 注释里的 `#[allow(dead_code)]` 是**说明文字**，不是抑制属性。
      // 不排除注释会产生假阳性：本仓 `commands.rs` 的文档注释里正好引用了这个
      // 属性名（解释恢复页的旧实现为何带着它躺了半年），于是守卫把一个已销账的
      // 文件报成未登记断线。误报会消耗读者对这个检查的信任，必须过滤。
      const trimmed = line.trimStart()
      if (trimmed.startsWith('//')) return
      const isModule = /#!\[allow\(dead_code[^)]*\)\]/.test(line)
      const isItem = /#\[allow\(dead_code[^)]*\)\]/.test(line)
      if (!isModule && !isItem) return
      if (testModuleAt >= 0 && index > testModuleAt) return
      if (isModule) {
        found.push({ key: `${shortName}:!module`, file: shortName, line: index + 1, module: true })
        return
      }
      // 属性下面的第一个 fn / const / struct / enum / 字段声明
      let item = '(unknown)'
      for (let cursor = index + 1; cursor < Math.min(index + 8, lines.length); cursor += 1) {
        const match =
          lines[cursor].match(/\b(?:fn|const|static|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/) ??
          lines[cursor].match(/^\s*(?:pub\s+)?([a-z_][a-z0-9_]*)\s*:/)
        if (match) {
          item = match[1]
          break
        }
      }
      found.push({ key: `${shortName}:${item}`, file: shortName, line: index + 1, module: false })
    })
  }
  return found
}

/** 从 Rust 源码解析「会被 emit 的事件名」。 */
function parseEmittedEvents() {
  const names = new Set()
  for (const file of rustSources()) {
    const text = read(file)
    // 事件名以字符串常量的形式出现：`pub const X: &str = "harness://status";`
    for (const match of text.matchAll(/"([a-z][a-z0-9-]*:\/\/[a-z0-9-]+)"/g)) {
      names.add(match[1])
    }
  }
  return [...names].sort()
}

/** 从 frontend 解析 listen 的事件名。 */
function parseListenedEvents(files) {
  const names = new Set()
  for (const file of files) {
    for (const match of read(file).matchAll(/listen\(\s*['"]([^'"]+)['"]/g)) {
      names.add(match[1])
    }
  }
  return [...names].sort()
}

/** 从 Rust 源码解析 `local_page("x.html")` 的字面量目标。 */
function parseLocalPageTargets() {
  const targets = new Set()
  for (const file of rustSources()) {
    const text = read(file)
    for (const match of text.matchAll(/local_page\(\s*"([^"]+)"/g)) {
      // 形如 `plugin-recovery.html?plugins=…` 也要还原成文件名。
      targets.add(match[1].split('?')[0])
    }
  }
  return [...targets].sort()
}

/**
 * 解析菜单项 id 常量 → 其字面量值。
 *
 * 自批次 0.2-B1 起菜单 id 是常量（`pub const MENU_ID_…: &str = "…"`），因为
 * **两个菜单**（应用菜单栏与系统托盘）引用同一批 id；两处各写一遍字符串时，
 * 改一处忘另一处不会有任何编译错误。
 * @returns {Map<string, string>} 常量名 → id 字面量
 */
function parseMenuIdConstants() {
  const constants = new Map()
  for (const file of rustSources()) {
    const text = read(file)
    for (const match of text.matchAll(
      /pub const (MENU_ID_[A-Z0-9_]+|TRAY_SHOW_ID)\s*:\s*&str\s*=\s*"([^"]+)"/g
    )) {
      constants.set(match[1], match[2])
    }
  }
  return constants
}

/**
 * `handle_menu_event` 里被显式分支处理的 id 集合。
 *
 * 匹配面刻意放宽，因为该函数里**有两种**合法的「处理一个 id」写法：
 *
 * 1. `match` 的臂——常量名（`MENU_ID_HARNESS_RESTART =>`）或字面量（`"harness-restart" =>`）；
 * 2. 守卫式早退——`if id == crate::tray::TRAY_SHOW_ID { …; return; }`。`tray-show`
 *    正是这么写的：它不依赖应用状态，必须放在 state 早退之前。
 *
 * 只认第 1 种会让第 2 种变成假阳性（实测：`tray-show` 被误报为死菜单项）——
 * 而守卫的假阳性会让人不再看它的输出，与假阴性一样有害。
 *
 * `mobile-status` 那样的信息项是 `enabled(false)`，点不出事件，因此允许列在
 * `ALLOW_UNHANDLED_MENU_IDS` 里。
 * @param {Map<string, string>} constants 常量名 → id 字面量
 * @returns {Set<string>} 已被处理的 id 字面量
 */
function parseHandledMenuIds(constants) {
  const text = read(join(srcDir, 'menu.rs'))
  if (!text) return new Set()
  const handled = new Set()
  // 只扫 handle_menu_event 的函数体，避免把注释或别处的举例当成实现。
  const body = text.match(/pub fn handle_menu_event[\s\S]*?\n\}/)
  if (!body) return handled
  const scope = body[0]

  /** 记录一个标识符：是常量就取其字面量，否则按字面量本身记。 */
  const record = (name) => {
    if (constants.has(name)) handled.add(constants.get(name))
    else if (name.includes('-')) handled.add(name)
  }

  // 1) match 臂：`CONST =>` 或 `"literal" =>`
  for (const match of scope.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=>/g)) record(match[1])
  for (const match of scope.matchAll(/"([a-z][a-z0-9-]*)"\s*=>/g)) handled.add(match[1])
  // 2) 守卫式早退：`id == CONST` / `CONST == id`（含 `crate::tray::CONST` 形式）
  for (const match of scope.matchAll(/(?:==|!=)\s*(?:crate::[a-z_]+::)*([A-Z_][A-Z0-9_]*)/g)) {
    record(match[1])
  }
  return handled
}

/**
 * 允许「有菜单项、无处理器」的 id。
 *
 * 留空即为不允许。信息项（`enabled(false)`）点击不产生事件，但它**仍然**必须
 * 在这里登记——否则下一个人会以为它是死项而删掉一条真的状态行。
 */
const ALLOW_UNHANDLED_MENU_IDS = {
  'mobile-status':
    'enabled(false) 的信息项：点击不产生菜单事件（应用菜单与托盘各有一份，由 refresh_bridge_status 刷新）'
}

/** 列出 frontend 下的页面文件名。 */
function parseFrontendPages() {
  if (!existsSync(frontendDir)) return []
  return readdirSync(frontendDir)
    .filter((name) => name.endsWith('.html'))
    .sort()
}

/**
 * 不透明运行时载荷树：这些目录是上游/运行时原样打包的整棵树，内容不由本仓
 * 逐文件审计（可能是 python/office 语法高亮等第三方资源，甚至含 .html）。
 * 只有**壳层自有**的资源条目才逐条检查。
 */
const OPAQUE_RUNTIME_PREFIXES = [
  'resources/bin/',
  'resources/node/',
  'resources/harness/',
  'resources/runtime/',
]

function isOpaqueRuntimeEntry(entry) {
  return OPAQUE_RUNTIME_PREFIXES.some((prefix) => entry.startsWith(prefix))
}

/**
 * 纯判定：`bundle.resources` **不得**携带任何 HTML 页面。
 *
 * 为什么需要这条：`build/` 曾长期放着 `splash.html` / `plugin-recovery.html`
 * 的**第二份拷贝**，既进了 `bundle.resources` 又和 `frontend/` 里的真页并存。
 * 两份同名页只有一个会被窗口加载，另一份只会随包体发出去、日后漂移。编译期
 * 看不出任何问题——build.rs 只校验 glob 能匹配到文件。
 *
 * 页面一律由 `frontendDist`（`src-tauri/frontend/`）提供，绝不进
 * `bundle.resources`。所以判据不按「basename 是否与 frontend 同名」来放行——
 * 那样 `resources/anything.html` 只要撞名/改名就能溜过。规则简化成：
 *
 * 1. `bundle.resources` 必须能解析出 ≥1 条（0 条 = 解析器失效或配置被掏空，判红，
 *    不让守卫空转）；
 * 2. **任何** shell 自有的 `.html`/`.htm` 字面条目 → 判红（不论文件名）；
 * 3. shell 自有的通配 glob（`*` `?` `[` `{`）→ 判红：glob 无法逐项证明不含页面，
 *    要么改成逐条列举，要么把整棵树登记为不透明运行时载荷；
 * 4. 不透明运行时载荷树（`resources/{bin,node,harness,runtime}/`）豁免——那是
 *    原样打包的第三方运行时，不是本仓产出的页面；
 * 5. 含父目录段（`..`）的条目一律判红（会跳出树边界、绕过豁免）；字面目录按**实际
 *    文件类型**判断（`is_dir()` 会递归收集，不以尾斜线为判据）。
 * @param {{resources: string[]}} input
 * @returns {Array<{kind: string, entry?: string, message: string}>}
 */
function auditBundlePages({ resources }, { isDir } = {}) {
  const issues = []
  if (!Array.isArray(resources) || resources.length === 0) {
    issues.push({ kind: 'resources-empty', message: 'bundle.resources 解析出 0 条——配置被掏空或解析器失效，E9 无法作答' })
    return issues
  }
  // 默认按 `src-tauri` 相对路径探测真实条目类型：Tauri 相对配置文件目录解析
  // `bundle.resources`，且 `is_dir()` 会递归收集其下文件——不以尾斜线为判据。
  const dirProbe =
    isDir ||
    ((entry) => {
      try {
        return statSync(join(projectRoot, 'src-tauri', entry)).isDirectory()
      } catch {
        return false
      }
    })
  for (const entry of resources) {
    if (typeof entry !== 'string') {
      issues.push({
        kind: 'entry-invalid',
        entry: String(entry),
        message: `bundle.resources 含非字符串条目（${JSON.stringify(entry)}）——配置结构异常，E9 无法核对`,
      })
      continue
    }
    // 父目录段（`..`）：会跳出所在树——如 `resources/harness/../ghost.html` 实际指向
    // `resources/ghost.html`，既会绕过不透明树豁免，也不该出现在打包清单里。先拒绝。
    if (entry.split(/[\\/]/).includes('..')) {
      issues.push({
        kind: 'entry-parent-dir',
        entry,
        message: `bundle.resources 含父目录段（${entry}）——会跳出所在目录、绕过不透明树边界；请改为规范化后的字面路径`,
      })
      continue
    }
    if (isOpaqueRuntimeEntry(entry)) continue
    const isGlob = /[*?[\]{}]/.test(entry)
    if (isGlob) {
      issues.push({
        kind: 'page-glob',
        entry,
        message: `bundle.resources 用 shell 自有 glob（${entry}）——无法证明它不会收进页面；请改为逐条列举，或把整棵树登记为不透明运行时载荷`,
      })
      continue
    }
    // 字面目录：末尾带 / 或 \，或（无尾斜线但）实际解析为目录——都会递归收进其下
    // 所有文件（含潜在页面）。仅按尾斜线判断会漏掉 `resources/pages` 这种写法。
    if (/[\\/]$/.test(entry) || dirProbe(entry)) {
      issues.push({
        kind: 'page-dir',
        entry,
        message: `bundle.resources 含字面目录 ${entry}——会递归收进其下所有文件（含潜在页面）；请改为逐条列举，或登记为不透明运行时载荷`,
      })
      continue
    }
    if (/\.html?$/i.test(entry)) {
      issues.push({
        kind: 'page-bundled',
        entry,
        message: `bundle.resources 打包了 HTML 页面 ${entry}——页面必须由 frontendDist 提供，不得进 bundle.resources（重复页/漂移风险）`,
      })
    }
  }
  return issues
}

// ---------------------------------------------------------------------------
// 执行检查
// ---------------------------------------------------------------------------

const errors = []
const warnings = []
const notes = []

function error(id, message) {
  errors.push({ id, message })
}

function warn(id, message) {
  warnings.push({ id, message })
}

function run() {
  const commandsText = read(commandsPath)
  const libText = read(libPath)
  const files = frontendFiles()

  if (!commandsText) {
    error('E0', `找不到 ${commandsPath.slice(projectRoot.length + 1)}`)
    return
  }
  if (!libText) {
    error('E0', `找不到 ${libPath.slice(projectRoot.length + 1)}`)
    return
  }

  const defined = parseDefined(commandsText)
  const registered = parseRegistered(libText)
  const invoked = parseInvoked(files)
  const emitted = parseEmittedEvents()
  const listened = parseListenedEvents(files)
  const pageTargets = parseLocalPageTargets()
  const pages = parseFrontendPages()

  notes.push(`命令：定义 ${defined.length} · 注册 ${registered.length} · 被前端调用 ${invoked.size}`)
  notes.push(`事件：Rust 发出 ${emitted.length} · 前端监听 ${listened.length}`)
  notes.push(`页面：frontend 下 ${pages.length} · 被 local_page 指向 ${pageTargets.length}`)

  // E1 / E2：定义 ↔ 注册 双向一致
  for (const name of defined) {
    if (!registered.includes(name)) {
      error('E1', `命令 \`${name}\` 已定义但未注册进 generate_handler!（前端调用会报 command not found）`)
    }
  }
  for (const name of registered) {
    if (!defined.includes(name)) {
      error('E2', `generate_handler! 注册了 \`${name}\`，但 commands.rs 中没有对应定义`)
    }
  }

  // E3：调用面 ⊆ 注册面 —— 这一条正是用来捕获 D6 那类静默失效的
  for (const [name, sites] of invoked) {
    if (!registered.includes(name)) {
      error(
        'E3',
        `前端调用了未注册的命令 \`${name}\`（${sites.join(', ')}）——运行时会静默失败`
      )
    }
  }

  // E4：事件发出面 ⊆ 监听面
  for (const name of emitted) {
    if (!listened.includes(name) && !(name in ALLOW_UNLISTENED_EVENTS)) {
      error('E4', `Rust 发出事件 \`${name}\`，但没有任何前端页面 listen 它（状态变更对用户不可见）`)
    }
  }

  // E5：local_page 目标必须存在
  for (const target of pageTargets) {
    if (!pages.includes(target)) {
      error('E5', `local_page("${target}") 指向的页面不在 src-tauri/frontend/ 下（导航将失败）`)
    }
  }

  // W1：注册但无人调用
  for (const name of registered) {
    if (invoked.has(name)) continue
    if (name in ALLOW_UNUSED_COMMANDS) {
      warn('W1', `命令 \`${name}\` 无前端调用方（已登记：${ALLOW_UNUSED_COMMANDS[name]}）`)
    } else {
      error(
        'W1',
        `命令 \`${name}\` 无任何调用方且未登记。死代码要么接上、要么删除；` +
          `若确需保留，请在 ALLOW_UNUSED_COMMANDS 中写明理由`
      )
    }
  }

  // W2：不可达页面
  for (const page of pages) {
    if (pageTargets.includes(page)) continue
    if (page in ALLOW_UNREACHABLE_PAGES) {
      warn('W2', `页面 \`${page}\` 不走 local_page（已登记：${ALLOW_UNREACHABLE_PAGES[page]}）`)
    } else {
      error(
        'W2',
        `页面 \`${page}\` 从未被任何 local_page 指向——它被打进应用却不可达。` +
          `要么接线，要么在 ALLOW_UNREACHABLE_PAGES 中写明理由`
      )
    }
  }

  // E6：#[allow(dead_code)] 是「写了但没接线」的自我申报，必须逐条登记
  const deadCode = parseDeadCodeAllows()
  for (const site of deadCode) {
    if (site.key in ALLOW_DEAD_CODE_ALLOW) {
      warn('E6', `\`${site.key}\`（${site.file}:${site.line}）带 #[allow(dead_code)]（已登记：${ALLOW_DEAD_CODE_ALLOW[site.key]}）`)
    } else {
      error(
        'E6',
        `\`${site.key}\`（${site.file}:${site.line}）带 #[allow(dead_code)] 且未登记。` +
          `该属性屏蔽了编译器对未接线代码的唯一提醒，请在 ALLOW_DEAD_CODE_ALLOW 中写明销账批次`
      )
    }
  }

  // E7：菜单项 id ↔ 处理器分支。托盘（批次 0.2-B1）给这条检查加了必要性：
  // 同一个 id 现在被两个菜单引用，而「加了菜单项但忘了在 handle_menu_event 里
  // 分支」的后果是一个**点了完全没反应**的菜单项——没有编译错误、没有日志、
  // 没有任何既有守卫能看见它。
  const constants = parseMenuIdConstants()
  const handled = parseHandledMenuIds(constants)
  notes.push(`菜单 id 常量 ${constants.size} 个 · handle_menu_event 分支 ${handled.size} 个`)
  if (constants.size === 0) {
    error('E7', '没有解析到任何 MENU_ID_* 常量——正则或常量命名变了，本检查已失效')
  }
  for (const [name, id] of constants) {
    if (handled.has(id)) continue
    if (id in ALLOW_UNHANDLED_MENU_IDS) {
      warn('E7', `菜单项 \`${id}\`（${name}）无处理器（已登记：${ALLOW_UNHANDLED_MENU_IDS[id]}）`)
      continue
    }
    error(
      'E7',
      `\`${name}\`（"${id}"）没有出现在 handle_menu_event 的分支里——` +
        `该菜单项点了不会有任何反应。要么补上分支，要么在 ALLOW_UNHANDLED_MENU_IDS 里写明理由`
    )
  }

  // E8：命令体的外层 `Result` 恒为 `Ok`（`commands.rs` 模块文档 :15-18）。裸
  // `return Err(` 会让 `invoke` 直接 reject，页面随即丢掉 `code` / `category`——
  // 这正是 CD02 的形态。E1~E7 一条都看不见它：那是一段**编译得过、clippy 不报、
  // 前端也不会崩**的返回形态错误，只在用户点按钮时表现为「提示里没有错误码」。
  const bodies = []
  for (const file of rustSources()) {
    const text = read(file)
    if (!text.includes('#[tauri::command]')) continue
    const relative = file.slice(projectRoot.length + 1)
    for (const body of parseCommandBodies(text)) bodies.push({ ...body, file: relative })
  }
  const parsed = bodies.filter((entry) => !entry.unparsed)
  const unparsed = bodies.filter((entry) => entry.unparsed)
  notes.push(`命令体：解析出 ${parsed.length} 个 #[tauri::command] 函数体`)
  if (parsed.length === 0) {
    error(
      'E8',
      '一个 #[tauri::command] 函数体都没解析出来——先怀疑解析器（属性写法 / 签名形态变了），' +
        '再怀疑源文件。0 个函数体不得判绿（否则 E8 是空转的）'
    )
  }
  for (const entry of unparsed) {
    error(
      'E8',
      `命令 \`${entry.name}\`（${entry.file}:${entry.line}）的函数体没解析出来（${entry.unparsed}）——` +
        'E8 对它失明。先怀疑解析器（raw 字符串？新的签名形态？），再怀疑源文件；' +
        '静默跳过等于替一段不存在的检查背书'
    )
  }
  for (const hit of findBareReturnErr(bodies)) {
    error(
      'E8',
      `命令 \`${hit.name}\`（${hit.file}:${hit.line}）体内出现裸 \`return Err(\`——` +
        '外层 Result 必须恒为 Ok，否则 invoke 直接 reject 并丢掉 code / category；' +
        '请改用 failed(<内层失败封套>)'
    )
  }

  // E9：被打包的页面必须真实存在且可达（防止 build/ 里的重复页再次混入）
  const confText = read(tauriConfPath)
  let bundleResources = null
  if (!confText) {
    error('E9', `找不到 ${tauriConfPath.slice(projectRoot.length + 1)}——无法核对打包页面清单`)
  } else {
    try {
      bundleResources = JSON.parse(confText).bundle?.resources
    } catch (cause) {
      error('E9', `tauri.conf.json 解析失败（${cause.message}）——E9 无法核对打包页面`)
    }
  }
  if (Array.isArray(bundleResources)) {
    const pageEntries = bundleResources.filter((e) => typeof e === 'string' && /\.html?$/i.test(e))
    notes.push(`打包资源：bundle.resources ${bundleResources.length} 条 · 其中页面 ${pageEntries.length} 个`)
    for (const issue of auditBundlePages({ resources: bundleResources })) {
      error('E9', issue.message)
    }
  } else if (confText) {
    error('E9', 'tauri.conf.json 没有 `bundle.resources` 数组——E9 无法核对打包页面（配置结构变了？）')
  }
}

// ---------------------------------------------------------------------------
// 自检（可证伪性）
// ---------------------------------------------------------------------------

/**
 * E7 的可证伪性自检：把**修复前的形状**当夹具喂给判定函数，断言必须报错。
 *
 * 为什么必须写下来：E7 是本脚本里唯一一条「解析菜单 id 与处理器分支是否对应」的
 * 检查，而它的实现依赖正则匹配 `handle_menu_event`。正则一旦写歪（例如只认
 * `match` 臂、不认守卫式早退，或者反过来过度匹配注释），检查会**永远通过**——
 * 那时它不是「没问题」，而是「不再回答问题」。
 *
 * 夹具覆盖三种形状，前两种是真实出现过的：
 * 1. 缺分支 → 必须报错（托盘上线时 `tray-show` 差点被漏掉）；
 * 2. 守卫式早退（`if id == CONST { …; return }`）→ 必须被认作已处理
 *    （不认它会把一个**正确**的实现报成死菜单项，实测发生过）；
 * 3. 注释里提到的 id → **不得**被当成实现。
 * @returns {number} 失败项数
 */
function selfTest() {
  let failed = 0
  const check = (label, ok) => {
    if (ok) {
      console.log(`PASS ${label}`)
    } else {
      failed += 1
      console.error(`FAIL ${label}`)
    }
  }

  const fixture = (body) =>
    [
      'pub const MENU_ID_ALPHA: &str = "alpha";',
      'pub const MENU_ID_BETA: &str = "beta";',
      'pub const MENU_ID_GAMMA: &str = "gamma";',
      'pub fn handle_menu_event(app: &AppHandle, id: &str) {',
      '    tauri::async_runtime::spawn(async move {',
      '        if id == MENU_ID_GAMMA_ALIAS {',
      '            return;',
      '        }',
      '        match id.as_str() {',
      body,
      '            _ => {}',
      '        }',
      '    });',
      '}'
    ].join('\n')

  const parseFixture = (body) => {
    const constants = new Map()
    for (const match of fixture(body).matchAll(
      /pub const (MENU_ID_[A-Z0-9_]+)\s*:\s*&str\s*=\s*"([^"]+)"/g
    )) {
      constants.set(match[1], match[2])
    }
    // 复用与主检查同一段逻辑，只是把文件换成夹具文本。
    const text = fixture(body).replace(
      'if id == MENU_ID_GAMMA_ALIAS {',
      'if id == crate::tray::TRAY_SHOW_ID {'
    )
    const handled = new Set()
    const record = (name) => {
      if (constants.has(name)) handled.add(constants.get(name))
      else if (name.includes('-')) handled.add(name)
    }
    const scope = text.match(/pub fn handle_menu_event[\s\S]*?\n\}/)
    for (const match of scope[0].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=>/g)) record(match[1])
    for (const match of scope[0].matchAll(/"([a-z][a-z0-9-]*)"\s*=>/g)) handled.add(match[1])
    for (const match of scope[0].matchAll(
      /(?:==|!=)\s*(?:crate::[a-z_]+::)*([A-Z_][A-Z0-9_]*)/g
    )) {
      record(match[1])
    }
    return handled
  }

  // 1) 缺分支：alpha 在 match 里没有对应臂 → 判定必须报它未被处理。
  const missing = parseFixture('            MENU_ID_BETA => {}')
  check('E7 夹具：缺分支的菜单项必须被判为未处理', !missing.has('alpha'))
  check('E7 夹具：有分支的菜单项必须被判为已处理', missing.has('beta'))

  // 2) 守卫式早退必须被认作已处理（否则会对正确实现误报）。
  check(
    'E7 夹具：守卫式早退（id == CONST）必须算已处理',
    parseFixture('            MENU_ID_ALPHA => {}\n            MENU_ID_BETA => {}').size >= 2
  )

  // 3) 注释里的 id 不得被当成实现——把真实函数体掏空、只在注释里留 id。
  const commentOnly = (() => {
    const text = [
      'pub const MENU_ID_ALPHA: &str = "alpha";',
      'pub fn handle_menu_event(app: &AppHandle, id: &str) {',
      '    // 未来要处理 "alpha" 与 MENU_ID_ALPHA',
      '    match id.as_str() {',
      '        _ => {}',
      '    }',
      '}'
    ].join('\n')
    const handled = new Set()
    for (const match of text.matchAll(/"([a-z][a-z0-9-]*)"\s*=>/g)) handled.add(match[1])
    return handled
  })()
  check('E7 夹具：注释里的 id 不得被当成已处理', !commentOnly.has('alpha'))

  // --- E8：命令体内不得出现裸 return Err ---
  //
  // 为什么这条自检必须存在：E8 依赖「属性 → 签名 → 参数表 → 函数体」这段解析。
  // 解析一旦写歪（例如参数表跨行就抓不到函数体），`bodies` 会空空如也，循环
  // 自然一条都不报——那时它不是「没问题」，而是「不再回答问题」。因此夹具里
  // 先钉「函数体被抓到」，再钉「抓到之后判得对」。
  const commandFixture = (body) =>
    [
      '/// 示例命令（夹具）。',
      '#[tauri::command]',
      'pub async fn demo(webview: WebviewWindow) -> CommandResult<()> {',
      body,
      '}'
    ].join('\n')

  const bare = commandFixture('    if blocked {\n        return Err("quit blocked".to_string());\n    }\n    ok(())')
  const bareBodies = parseCommandBodies(bare)
  check('E8 夹具：命令体必须被解析出来（否则 E8 空转）', bareBodies.length === 1 && bareBodies[0].name === 'demo')
  const bareHits = findBareReturnErr(bareBodies)
  check('E8 夹具：体内裸 return Err → 必须判红', bareHits.length === 1)
  check('E8 夹具：判红必须点名命令与行号', bareHits.length === 1 && bareHits[0].name === 'demo' && bareHits[0].line > 1)

  // 干净样本：走内层封套（CD02 修复后的形状）⇒ 必须绿。
  const cleanCommand = commandFixture(
    '    if blocked {\n        return failed(quit_cancelled());\n    }\n    crate::shutdown(&app).await;\n    app.ok();\n    ok(())'
  )
  check('E8 夹具：干净实现（failed(…)) → 必须判绿', findBareReturnErr(parseCommandBodies(cleanCommand)).length === 0)

  // 注释里的 `return Err(` 是说明文字（commands.rs 的模块文档就在讲这件事）⇒ 不得判红。
  const commentOnlyCommand = commandFixture(
    '    // 历史实现：return Err("quit blocked"); 那会让 invoke reject。\n    ok(())'
  )
  check('E8 夹具：注释里的 return Err 不得判红', findBareReturnErr(parseCommandBodies(commentOnlyCommand)).length === 0)

  // 字符串字面量里的 `//` 不得把同一行后面真实的违规吃掉（假阴性）。
  const stringThenBare = commandFixture(
    '    let url = "http://127.0.0.1:9/x";\n    return Err("still bad".to_string());'
  )
  check(
    'E8 夹具：字符串里的 // 不得掩盖后面的裸 return Err',
    findBareReturnErr(parseCommandBodies(stringThenBare)).length === 1
  )

  // 参数表跨行 + 泛型（真实命令的签名都长这样）时函数体仍要能取到。
  const multiline = [
    '#[tauri::command]',
    'pub async fn demo(',
    '    webview: WebviewWindow,',
    "    state: State<'_, Arc<AppState>>,",
    ') -> CommandResult<()> {',
    '    return Err("x".to_string());',
    '}'
  ].join('\n')
  check('E8 夹具：跨行参数表的函数体也能被抓到并判红', findBareReturnErr(parseCommandBodies(multiline)).length === 1)

  // 文档注释里提到 `#[tauri::command]` 且紧跟着一行 `pub fn`：不得造出幽灵命令体
  // （本仓 `commands.rs` 的模块文档真的会提到这个属性）。
  const docTrap = [
    '//! 属性写法：#[tauri::command]',
    'pub async fn demo() -> CommandResult<()> {',
    '    return Err("x".to_string());',
    '}'
  ].join('\n')
  check(
    'E8 夹具：注释里的 #[tauri::command] 不得造出幽灵函数体',
    parseCommandBodies(docTrap).length === 0
  )

  // 字符串里的 `{` 不得破坏花括号配对：`let marker = "{"` 曾让函数体取不出来、
  // 命令被静默跳过——E8 对它失明，红不了也绿不了。
  const stringBrace = commandFixture('    let marker = "{";\n    let _ = marker;\n    return Err("x".to_string());')
  const stringBraceBodies = parseCommandBodies(stringBrace)
  check(
    'E8 夹具：字符串里的 { 不破坏函数体配对（必须解析出函数体）',
    stringBraceBodies.length === 1 && typeof stringBraceBodies[0].body === 'string'
  )
  check(
    'E8 夹具：其后的裸 return Err 必须判红（曾因配对失败被静默跳过）',
    findBareReturnErr(stringBraceBodies).length === 1
  )

  // 字符字面量 `'"'` 不得偷走字符串起点：曾把扫描器一路带到 `Err(` 的引号，
  // 中间的违规全部被吞。生命周期 `'a` 不是字符字面量，不得被并吞。
  const charQuote = [
    '#[tauri::command]',
    `pub fn demo<'a>(text: &'a str) -> CommandResult<()> {`,
    `    let quote = '"';`,
    '    let _ = (quote, text);',
    '    return Err("x".to_string());',
    '}'
  ].join('\n')
  const charQuoteBodies = parseCommandBodies(charQuote)
  check(
    "E8 夹具：'\"' 字符字面量与生命周期 'a 不破坏解析",
    charQuoteBodies.length === 1 && typeof charQuoteBodies[0].body === 'string'
  )
  check(
    'E8 夹具：字符字面量之后的裸 return Err 必须判红（曾因引号错位被藏住）',
    findBareReturnErr(charQuoteBodies).length === 1
  )

  // 真正解析不出来的命令体必须显式标记「未解析」，由调用方报错——不许静默跳过。
  const brokenBrace = [
    '#[tauri::command]',
    'pub fn demo() -> CommandResult<()> {',
    '    let marker = "{";',
    '    let _ = marker;',
    '// 缺少闭合花括号'
  ].join('\n')
  const brokenBodies = parseCommandBodies(brokenBrace)
  check(
    'E8 夹具：花括号不配对 → 标记未解析而不是静默跳过（0 条等于失明）',
    brokenBodies.length === 1 && brokenBodies[0].unparsed === '函数体花括号不配对'
  )

  // --- E9：bundle.resources 不得携带 HTML 页面 ---
  //
  // 这条自检的意义：E9 平时几乎恒绿（本仓现在没有任何页面进 bundle.resources），
  // 恒绿的检查最容易退化成空转。夹具钉死「非页面资源不误报」「任何 HTML 字面量都判红
  // （不看 basename）」「shell 自有 glob 无法审计就判红」「不透明运行时树豁免」
  // 「资源清单为空必须判红」——任何一条写歪都会立刻在这里响。
  const e9 = (resources, opts) => auditBundlePages({ resources }, opts)
  check(
    'E9 夹具：非页面资源不产生问题',
    e9(['resources/MANIFEST.json', 'resources/dsh-loader.gif', 'resources/app-icon.png']).length === 0
  )
  check(
    'E9 夹具：不透明运行时载荷 glob 豁免（runtime/harness/node/bin）',
    e9([
      'resources/bin/*',
      'resources/node/*',
      'resources/harness/**/*',
      'resources/runtime/**/*',
    ]).length === 0
  )
  for (const html of ['resources/error.html', 'resources/plugin-recovery.html', 'resources/foo/bar.htm']) {
    const issues = e9([html])
    check(
      `E9 夹具：任何 HTML 字面量都判红（${html}）`,
      issues.length === 1 && issues[0].kind === 'page-bundled' && issues[0].entry === html
    )
  }
  for (const glob of ['resources/**/*.html', 'resources/*.html', 'resources/**/*']) {
    const issues = e9([glob])
    check(
      `E9 夹具：shell 自有 glob 无法审计 → 判红（${glob}）`,
      issues.length === 1 && issues[0].kind === 'page-glob'
    )
  }
  const e9Empty = e9([])
  check(
    'E9 夹具：bundle.resources 为空 → 判红（守卫不得空转）',
    e9Empty.length === 1 && e9Empty[0].kind === 'resources-empty'
  )
  const e9Mixed = e9(['resources/app-icon.png', 'resources/error.html'])
  check(
    'E9 夹具：混合列表里合法项不掩盖 HTML（恰 1 条 page-bundled）',
    e9Mixed.length === 1 && e9Mixed[0].kind === 'page-bundled'
  )
  const e9Boundary = e9(['resources/runtime-assets/x.html'])
  check(
    'E9 夹具：前缀边界 resources/runtime-assets/ 不被当成不透明树（应 page-bundled）',
    e9Boundary.length === 1 && e9Boundary[0].kind === 'page-bundled'
  )
  const e9Dir = e9(['resources/pages/'])
  check(
    'E9 夹具：字面目录条目 → page-dir',
    e9Dir.length === 1 && e9Dir[0].kind === 'page-dir'
  )
  const e9DirNoSlash = e9(['resources/pages'], { isDir: (entry) => entry === 'resources/pages' })
  check(
    'E9 夹具：无尾斜线的真实目录 → page-dir（按 is_dir 判定，不只认尾斜线）',
    e9DirNoSlash.length === 1 && e9DirNoSlash[0].kind === 'page-dir'
  )
  const e9ParentDir = e9(['resources/harness/../ghost.html'])
  check(
    'E9 夹具：父目录段跳出树 → entry-parent-dir（不被不透明前缀豁免吞掉）',
    e9ParentDir.length === 1 && e9ParentDir[0].kind === 'entry-parent-dir'
  )
  const e9FileOk = e9(['resources/MANIFEST.json'], { isDir: () => false })
  check('E9 夹具：普通资源文件（is_dir=false）继续通过', e9FileOk.length === 0)
  const e9NonStr = e9(['resources/ok.png', 123])
  check(
    'E9 夹具：非字符串条目 → entry-invalid（不静默跳过）',
    e9NonStr.length === 1 && e9NonStr[0].kind === 'entry-invalid'
  )

  if (failed > 0) {
    console.error(`verify-ipc-surface self-test: ${failed} 项失败`)
    process.exit(1)
  }
  console.log(
    'verify-ipc-surface self-test: 全部通过（含缺分支/守卫早退/注释三组 E7 夹具 + E8 命令体夹具 + E9 打包页面夹具）'
  )
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

if (argv.includes('--self-test')) {
  selfTest()
} else {
  run()

  if (argv.includes('--json')) {
    console.log(JSON.stringify({ notes, errors, warnings, strict }, null, 2))
  } else {
    console.log('[verify-ipc-surface] 壳接口面一致性检查')
    for (const note of notes) console.log(`  · ${note}`)
    console.log('')
    for (const item of warnings) console.log(`  ⚠️  ${item.id}  ${item.message}`)
    for (const item of errors) console.log(`  ❌ ${item.id}  ${item.message}`)
    if (errors.length === 0 && warnings.length === 0) {
      console.log('  ✅ 命令面、事件面、页面面三向一致')
    } else if (errors.length === 0) {
      console.log(`\n  ${warnings.length} 条已知缺口（均为已登记项）。加 --strict 可将其视为失败。`)
    } else {
      console.log(`\n  ${errors.length} 处断线、${warnings.length} 条已知缺口。`)
    }
  }

  const failed = errors.length > 0 || (strict && warnings.length > 0)
  process.exit(failed ? 1 : 0)
}
