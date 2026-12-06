#!/usr/bin/env node
/**
 * zip-entries.mjs — zip 中央目录的唯一读取器（无外部依赖）。
 *
 * ## 为什么单独成模块
 *
 * 同一个「读 zip 中央目录」的能力原先存在两份：`package-portable.mjs` 的
 * `readZipEntries()`（打包期排版校验 / 回读诊断），以及 `package-cli.mjs` 为
 * 失败诊断另抄的一小份 `zipEntryNames()`。两份都从 EOCD 与中央目录签名起步，
 * 但没有任何东西把它们绑在一起——修一处（Zip64、更严的 EOCD 匹配）另一处照旧。
 *
 * `package-cli.mjs` 当初不想 `import` 便携版打包器（Windows 独占、上千行），
 * 于是把读取器抄了一份；把它抽成这个**只依赖 `node:fs`** 的小模块后两边都可以
 * 直接引用，既没有模块图负担，也不再有两个产地。
 *
 * 布局假设：**非分卷** zip（EOCD 的条目计数与偏移字段直接可用）。分卷归档在
 * 本仓从未产出，遇到时 `readZipEntries()` 返回空数组而不是猜。
 */

import { readFileSync } from 'node:fs'

/**
 * 从文件尾部向前找 End-of-Central-Directory 记录。
 * 判据是「EOCD 长度 + 注释长度正好收在文件末尾」，避免把正文里偶然出现的
 * `0x06054b50` 当成目录。
 *
 * @param {Buffer} buf
 * @returns {number} EOCD 偏移，找不到返回 -1
 */
export function findEndOfCentralDirectory(buf) {
  const minEocd = 22
  for (let pos = buf.length - minEocd; pos >= 0; pos -= 1) {
    if (buf.readUInt32LE(pos) !== 0x06054b50) continue
    const commentLen = buf.readUInt16LE(pos + 20)
    if (pos + minEocd + commentLen === buf.length) return pos
  }
  return -1
}

/**
 * 读取 zip 中央目录条目（名字、名字区偏移、本地头偏移）。
 *
 * @param {Buffer} buf
 * @returns {{name: string, nameOffset: number, nameLength: number, localHeaderOffset: number}[]}
 */
export function readZipEntries(buf) {
  const eocd = findEndOfCentralDirectory(buf)
  if (eocd === -1) return []
  const total = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  const entries = []
  for (let i = 0; i < total; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) break
    const nameLength = buf.readUInt16LE(pos + 28)
    const extraLength = buf.readUInt16LE(pos + 30)
    const commentLength = buf.readUInt16LE(pos + 32)
    entries.push({
      name: buf.subarray(pos + 46, pos + 46 + nameLength).toString('utf8'),
      nameOffset: pos + 46,
      nameLength,
      localHeaderOffset: buf.readUInt32LE(pos + 42)
    })
    pos += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/**
 * 条目名列表（只用于诊断与回读断言，不参与打包判据）。
 *
 * @param {string} file
 * @returns {string[]}
 */
export function zipEntryNames(file) {
  return readZipEntries(readFileSync(file)).map((entry) => entry.name)
}