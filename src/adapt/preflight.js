/**
 * Minimal PE import-table reader.
 *
 * Purpose: before blaming QQ's loader, answer one concrete question — which
 * imported DLLs of a native module cannot be resolved from its own directory or
 * System32? That turns "The specified module could not be found" into a list.
 */

import fs from 'node:fs'
import path from 'node:path'

function readUInt32(buffer, offset) {
  return buffer.readUInt32LE(offset)
}

function readUInt16(buffer, offset) {
  return buffer.readUInt16LE(offset)
}

function rvaToOffset(sections, rva) {
  for (const section of sections) {
    const start = section.virtualAddress
    const end = start + Math.max(section.virtualSize, section.rawSize)
    if (rva >= start && rva < end) return section.rawPointer + (rva - start)
  }
  return rva
}

function readCString(buffer, offset, limit = 260) {
  let end = offset
  while (end < buffer.length && end - offset < limit && buffer[end] !== 0) end += 1
  return buffer.toString('ascii', offset, end)
}

/** @returns {{machine: string, imports: string[], delayImports: string[]}} */
export function readPeImports(file) {
  const buffer = fs.readFileSync(file)
  if (buffer.toString('ascii', 0, 2) !== 'MZ') throw new Error('不是 PE 文件')
  const peOffset = readUInt32(buffer, 0x3c)
  if (buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') throw new Error('PE 签名不对')

  const coff = peOffset + 4
  const machine = readUInt16(buffer, coff)
  const sectionCount = readUInt16(buffer, coff + 2)
  const optionalSize = readUInt16(buffer, coff + 16)
  const optional = coff + 20
  const magic = readUInt16(buffer, optional)
  const pe32Plus = magic === 0x20b
  const dataDirectory = optional + (pe32Plus ? 112 : 96)
  const sectionTable = optional + optionalSize

  const sections = []
  for (let index = 0; index < sectionCount; index += 1) {
    const entry = sectionTable + index * 40
    sections.push({
      virtualSize: readUInt32(buffer, entry + 8),
      virtualAddress: readUInt32(buffer, entry + 12),
      rawSize: readUInt32(buffer, entry + 16),
      rawPointer: readUInt32(buffer, entry + 20),
    })
  }

  const readImportTable = (directoryIndex) => {
    const directory = dataDirectory + directoryIndex * 8
    const rva = readUInt32(buffer, directory)
    if (!rva) return []
    let offset = rvaToOffset(sections, rva)
    const names = []
    while (offset + 20 <= buffer.length) {
      const nameRva = readUInt32(buffer, offset + 12)
      if (!nameRva) break
      names.push(readCString(buffer, rvaToOffset(sections, nameRva)))
      offset += 20
    }
    return names
  }

  return {
    machine: machine === 0x8664 ? 'x64' : machine === 0x14c ? 'x86' : `0x${machine.toString(16)}`,
    imports: readImportTable(1),
    delayImports: readImportTable(13),
  }
}

/** Read the export name table of a PE file. */
export function readPeExports(file) {
  const buffer = fs.readFileSync(file)
  if (buffer.toString('ascii', 0, 2) !== 'MZ') throw new Error('不是 PE 文件')
  const peOffset = readUInt32(buffer, 0x3c)
  if (buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') throw new Error('PE 签名不对')

  const coff = peOffset + 4
  const sectionCount = readUInt16(buffer, coff + 2)
  const optionalSize = readUInt16(buffer, coff + 16)
  const optional = coff + 20
  const magic = readUInt16(buffer, optional)
  const pe32Plus = magic === 0x20b
  const dataDirectory = optional + (pe32Plus ? 112 : 96)
  const sectionTable = optional + optionalSize

  const sections = []
  for (let index = 0; index < sectionCount; index += 1) {
    const entry = sectionTable + index * 40
    sections.push({
      virtualSize: readUInt32(buffer, entry + 8),
      virtualAddress: readUInt32(buffer, entry + 12),
      rawSize: readUInt32(buffer, entry + 16),
      rawPointer: readUInt32(buffer, entry + 20),
    })
  }

  const exportRva = readUInt32(buffer, dataDirectory)
  if (!exportRva) return []
  const exportOffset = rvaToOffset(sections, exportRva)
  const numberOfNames = readUInt32(buffer, exportOffset + 24)
  const namesRva = readUInt32(buffer, exportOffset + 32)
  const namesOffset = rvaToOffset(sections, namesRva)

  const names = []
  for (let index = 0; index < numberOfNames; index += 1) {
    const nameRva = readUInt32(buffer, namesOffset + index * 4)
    names.push(readCString(buffer, rvaToOffset(sections, nameRva), 512))
  }
  return names
}

/** Check each imported DLL against the module's directory, System32 and PATH. */
export function checkDependencies(file, { extraPaths = [] } = {}) {
  const parsed = readPeImports(file)
  const moduleDir = path.dirname(file)
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const searchDirs = [moduleDir, path.join(systemRoot, 'System32'), ...extraPaths]

  const resolve = (name) => {
    for (const dir of searchDirs) {
      const candidate = path.join(dir, name)
      if (fs.existsSync(candidate)) return candidate
    }
    return null
  }

  const all = [...new Set([...parsed.imports, ...parsed.delayImports])]
  const missing = []
  for (const name of all) {
    if (!resolve(name)) missing.push(name)
  }
  return { ...parsed, moduleDir, missing, resolved: all.length - missing.length, total: all.length }
}
