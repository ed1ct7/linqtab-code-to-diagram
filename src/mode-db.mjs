import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DEFAULT_IGNORE_DIRS, LIMITS } from './constants.mjs'
import {
  cleanCommentBlock,
  extractLeadingComment,
  findFirstStringLiteral,
  findMatchingDelimiter,
  scanJs,
  splitTopLevel,
} from './scanner-js.mjs'
import { camelToSnake, relPosix, toPosix, truncate } from './utils.mjs'

function isExcludedRel(relPath, excludeList) {
  if (!excludeList || excludeList.length === 0) return false
  const norm = toPosix(relPath).replace(/^\/+|\/+$/g, '')
  const segs = norm.split('/')
  for (const pat of excludeList) {
    const clean = toPosix(pat).replace(/^\/+|\/+$/g, '')
    if (!clean) continue
    if (norm === clean || norm.startsWith(clean + '/')) return true
    if (!clean.includes('/') && segs.includes(clean)) return true
  }
  return false
}

function discoverSchemaFiles(root, config) {
  const drizzleFiles = []
  const prismaFiles = []
  const sqlFiles = []
  const excludeList = config.exclude ?? []

  const scanFile = (absPath) => {
    const rel = relPosix(root, absPath)
    if (isExcludedRel(rel, excludeList)) return
    const lower = absPath.toLowerCase()
    if (lower.endsWith('.prisma')) {
      prismaFiles.push(absPath)
      return
    }
    if (lower.endsWith('.sql')) {
      const src = readFileSync(absPath, 'utf8')
      if (/\bcreate\s+table\b/i.test(src)) {
        sqlFiles.push(absPath)
      }
      return
    }
    if (/\.(ts|js|mts|cts|mjs|cjs)$/i.test(lower) && !/\.(test|spec|d)\./i.test(lower)) {
      const src = readFileSync(absPath, 'utf8')
      if (/\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/.test(src) || /\.table\s*\(/.test(src)) {
        drizzleFiles.push(absPath)
      }
    }
  }

  const walk = (dir) => {
    if (!existsSync(dir)) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || DEFAULT_IGNORE_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      const rel = relPosix(root, full)
      if (isExcludedRel(rel, excludeList)) continue
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        scanFile(full)
      }
    }
  }

  if (config.dbPaths && config.dbPaths.length > 0) {
    for (const rawPath of config.dbPaths) {
      const abs = resolve(root, rawPath)
      if (!existsSync(abs)) continue
      const st = statSync(abs)
      if (st.isFile()) scanFile(abs)
      else if (st.isDirectory()) walk(abs)
    }
  } else {
    walk(root)
  }

  return { drizzleFiles, prismaFiles, sqlFiles }
}

// ─── Drizzle Parser ──────────────────────────────────────────────────────────

function parseDrizzleImports(src, code, fromFile) {
  const imports = new Map()
  const dir = dirname(fromFile)
  const importRe = /\bimport\s*(?:type\s+)?\{([^}]+)\}\s*from\s*(['"])([^'"]+)\2/g
  let m
  while ((m = importRe.exec(src)) !== null) {
    if (!code[m.index]) continue
    const spec = m[3]
    if (!spec.startsWith('.')) continue
    let resolved = resolve(dir, spec)
    if (resolved.endsWith('.js') && existsSync(resolved.slice(0, -3) + '.ts')) {
      resolved = resolved.slice(0, -3) + '.ts'
    } else if (!/\.(ts|js|mts|cts|mjs|cjs)$/i.test(resolved)) {
      for (const candidate of [
        resolved + '.ts',
        resolved + '.js',
        join(resolved, 'index.ts'),
        join(resolved, 'index.js'),
      ]) {
        if (existsSync(candidate)) {
          resolved = candidate
          break
        }
      }
    }
    for (const item of m[1].split(',')) {
      const cleaned = item.replace(/\btype\s+/g, '').trim()
      if (!cleaned) continue
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleaned)
      if (asMatch) {
        imports.set(asMatch[2], { absPath: resolved, exportedName: asMatch[1] })
      } else {
        imports.set(cleaned, { absPath: resolved, exportedName: cleaned })
      }
    }
  }
  return imports
}

function extractInlineReferences(expr, scan, exprOffset) {
  const refs = []
  const refRe = /\.references\s*\(/g
  let m
  while ((m = refRe.exec(expr)) !== null) {
    const globalIdx = exprOffset + m.index
    if (!scan.code[globalIdx]) continue
    const openParen = expr.indexOf('(', m.index)
    const globalClose = findMatchingDelimiter(scan.src, scan.code, exprOffset + openParen, '(', ')')
    if (globalClose === -1) continue
    const inner = scan.src.slice(exprOffset + openParen + 1, globalClose)
    const arrowMatch =
      /\([^)]*\)(?:\s*:\s*[^=]+)?\s*=>\s*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/.exec(inner)
    if (arrowMatch) {
      refs.push({ targetVar: arrowMatch[1], targetProp: arrowMatch[2] })
    }
  }
  return refs
}

function hasPrimaryKeyCall(expr, scan, exprOffset) {
  const pkRe = /\.primaryKey\s*\(/g
  let m
  while ((m = pkRe.exec(expr)) !== null) {
    if (scan.code[exprOffset + m.index]) return true
  }
  return false
}

function parseDrizzleConstraints(src, scan, startIdx, endIdx, paramName) {
  const compositePkProps = new Set()
  const compositeFks = []

  const pkRe = /\bprimaryKey\s*\(/g
  let m
  while ((m = pkRe.exec(src.slice(startIdx, endIdx))) !== null) {
    const absIdx = startIdx + m.index
    if (!scan.code[absIdx]) continue
    const openParen = src.indexOf('(', absIdx)
    const closeParen = findMatchingDelimiter(src, scan.code, openParen, '(', ')')
    if (closeParen === -1) continue
    const body = src.slice(openParen + 1, closeParen)
    const propRe = new RegExp(`\\b${paramName}\\.([A-Za-z_$][\\w$]*)`, 'g')
    let pm
    while ((pm = propRe.exec(body)) !== null) {
      compositePkProps.add(pm[1])
    }
  }

  const fkRe = /\bforeignKey\s*\(/g
  while ((m = fkRe.exec(src.slice(startIdx, endIdx))) !== null) {
    const absIdx = startIdx + m.index
    if (!scan.code[absIdx]) continue
    const openParen = src.indexOf('(', absIdx)
    const closeParen = findMatchingDelimiter(src, scan.code, openParen, '(', ')')
    if (closeParen === -1) continue
    const body = src.slice(openParen + 1, closeParen)

    const colsMatch = /\bcolumns\s*:\s*\[([^\]]+)\]/.exec(body)
    const fColsMatch = /\bforeignColumns\s*:\s*\[([^\]]+)\]/.exec(body)
    if (!colsMatch || !fColsMatch) continue

    const localCols = [
      ...colsMatch[1].matchAll(new RegExp(`\\b${paramName}\\.([A-Za-z_$][\\w$]*)`, 'g')),
    ].map((x) => x[1])
    const foreignCols = [
      ...fColsMatch[1].matchAll(/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g),
    ].map((x) => ({ targetVar: x[1], targetProp: x[2] }))

    if (localCols.length > 0 && localCols.length === foreignCols.length) {
      compositeFks.push({ localCols, foreignCols })
    }
  }

  return { compositePkProps, compositeFks }
}

function parseDrizzleFile(root, absPath) {
  const src = readFileSync(absPath, 'utf8')
  const { code, stringLiteralAt } = scanJs(src)
  const scan = { src, code, stringLiteralAt }
  const imports = parseDrizzleImports(src, code, absPath)
  const tables = []
  const groupName = toPosix(dirname(relPosix(root, absPath)))

  const tableDeclRe =
    /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:([A-Za-z_$][\w$]*)\.)?(?:pgTable|mysqlTable|sqliteTable|table)\s*\(/g
  let m
  while ((m = tableDeclRe.exec(src)) !== null) {
    if (!code[m.index]) continue
    const varName = m[1]
    const openParen = src.indexOf('(', m.index + m[0].length - 1)
    const closeParen = findMatchingDelimiter(src, code, openParen, '(', ')')
    if (closeParen === -1) continue

    const args = splitTopLevel(src, code, openParen + 1, closeParen)
    if (args.length < 2) continue

    const tableName = findFirstStringLiteral(src, scan, args[0].start, args[0].end)
    if (!tableName) continue

    const colsArg = args[1]
    const openBrace = src.indexOf('{', colsArg.start)
    if (openBrace === -1 || openBrace >= colsArg.end) continue
    const closeBrace = findMatchingDelimiter(src, code, openBrace, '{', '}')
    if (closeBrace === -1 || closeBrace > colsArg.end) continue

    const colEntries = splitTopLevel(src, code, openBrace + 1, closeBrace)
    const columns = []
    const propToCol = new Map()
    const fkRefs = []

    for (const entry of colEntries) {
      const propMatch = /^([A-Za-z_$][\w$]*)\s*:\s*/.exec(entry.text)
      if (!propMatch) continue
      const prop = propMatch[1]
      const exprOffset = entry.start + entry.text.indexOf(':') + 1
      const expr = src.slice(exprOffset, entry.end)
      const colName = findFirstStringLiteral(src, scan, exprOffset, entry.end) ?? camelToSnake(prop)
      const isPk = hasPrimaryKeyCall(expr, scan, exprOffset)
      const inlineRefs = extractInlineReferences(expr, scan, exprOffset)

      propToCol.set(prop, colName)
      columns.push({ prop, col: colName, isPk, isFk: inlineRefs.length > 0 })
      for (const r of inlineRefs) {
        fkRefs.push({
          colName,
          targetVar: r.targetVar,
          targetProp: r.targetProp,
        })
      }
    }

    if (args.length >= 3) {
      const cArg = args[2]
      const paramMatch = /^\(\s*([A-Za-z_$][\w$]*)/.exec(cArg.text)
      const paramName = paramMatch ? paramMatch[1] : 't'
      const { compositePkProps, compositeFks } = parseDrizzleConstraints(
        src,
        scan,
        cArg.start,
        cArg.end,
        paramName,
      )

      for (const col of columns) {
        if (compositePkProps.has(col.prop)) col.isPk = true
      }

      for (const fk of compositeFks) {
        for (let i = 0; i < fk.localCols.length; i += 1) {
          const localProp = fk.localCols[i]
          const target = fk.foreignCols[i]
          const colObj = columns.find((c) => c.prop === localProp)
          if (colObj) colObj.isFk = true
          if (target.targetVar === paramName) continue
          fkRefs.push({
            colName: propToCol.get(localProp) ?? camelToSnake(localProp),
            targetVar: target.targetVar,
            targetProp: target.targetProp,
          })
        }
      }
    }

    tables.push({
      dialect: 'drizzle',
      absPath,
      relPath: relPosix(root, absPath),
      groupName: groupName === '.' ? 'schema' : groupName,
      varName,
      tableName,
      description: extractLeadingComment(src, m.index),
      columns,
      propToCol,
      fkRefs,
      imports,
    })
  }

  return tables
}

// ─── Prisma Parser ───────────────────────────────────────────────────────────

function parsePrismaFile(root, absPath) {
  const src = readFileSync(absPath, 'utf8')
  const relPath = relPosix(root, absPath)
  const groupName = toPosix(dirname(relPath)) === '.' ? 'prisma' : toPosix(dirname(relPath))
  const lines = src.split(/\r?\n/)

  const modelBlocks = []
  let i = 0
  while (i < lines.length) {
    const modelMatch = /^\s*model\s+([A-Za-z_][\w]*)\s*\{/.exec(lines[i])
    if (!modelMatch) {
      i += 1
      continue
    }
    const modelName = modelMatch[1]
    const docLines = []
    let d = i - 1
    while (d >= 0 && lines[d].trim().startsWith('///')) {
      docLines.unshift(lines[d].trim().replace(/^\/\/\/\s?/, ''))
      d -= 1
    }
    const bodyLines = []
    i += 1
    while (i < lines.length && !/^\s*\}/.test(lines[i])) {
      bodyLines.push(lines[i])
      i += 1
    }
    modelBlocks.push({
      modelName,
      description: docLines.join('\n').trim(),
      bodyLines,
    })
    i += 1
  }

  const modelNames = new Set(modelBlocks.map((m) => m.modelName))
  const tables = []

  for (const mb of modelBlocks) {
    let tableName = mb.modelName
    const columns = []
    const fieldToCol = new Map()
    const compositePkFields = new Set()
    const fkRelations = [] // { localFields, targetModel, targetFields }

    for (const rawLine of mb.bodyLines) {
      const line = rawLine.replace(/\/\/[^\n]*/, '').trim()
      if (!line) continue

      const mapBlock = /^@@map\(\s*"([^"]+)"\s*\)/.exec(line)
      if (mapBlock) {
        tableName = mapBlock[1]
        continue
      }

      const idBlock = /^@@id\(\s*\[([^\]]+)\]/.exec(line)
      if (idBlock) {
        for (const f of idBlock[1].split(',')) {
          const clean = f.trim().split('(')[0].trim()
          if (clean) compositePkFields.add(clean)
        }
        continue
      }

      if (line.startsWith('@@')) continue

      const fieldMatch = /^([A-Za-z_][\w]*)\s+([A-Za-z_][\w]*)(\[\]|\?)?(.*)$/.exec(line)
      if (!fieldMatch) continue
      const fieldName = fieldMatch[1]
      const fieldType = fieldMatch[2]
      const suffix = fieldMatch[3] ?? ''
      const attrs = fieldMatch[4] ?? ''

      const relMatch = /@relation\(([^)]*)\)/.exec(attrs)
      if (relMatch) {
        const inner = relMatch[1]
        const fieldsM = /\bfields\s*:\s*\[([^\]]+)\]/.exec(inner)
        const refsM = /\breferences\s*:\s*\[([^\]]+)\]/.exec(inner)
        if (fieldsM && refsM) {
          const localFields = fieldsM[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          const targetFields = refsM[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          fkRelations.push({ localFields, targetModel: fieldType, targetFields })
        }
        continue
      }

      // Skip virtual list relations or back-relation fields referencing another model
      if (suffix === '[]' || modelNames.has(fieldType)) continue

      const colMapM = /@map\(\s*"([^"]+)"\s*\)/.exec(attrs)
      const colName = colMapM ? colMapM[1] : fieldName
      const isPk = /@id\b/.test(attrs)

      fieldToCol.set(fieldName, colName)
      columns.push({ prop: fieldName, col: colName, isPk, isFk: false })
    }

    for (const col of columns) {
      if (compositePkFields.has(col.prop)) col.isPk = true
    }

    const fkRefs = []
    for (const rel of fkRelations) {
      const len = Math.min(rel.localFields.length, rel.targetFields.length)
      for (let k = 0; k < len; k += 1) {
        const localField = rel.localFields[k]
        const targetField = rel.targetFields[k]
        const colObj = columns.find((c) => c.prop === localField)
        if (colObj) colObj.isFk = true
        fkRefs.push({
          colName: fieldToCol.get(localField) ?? localField,
          targetModel: rel.targetModel,
          targetField,
        })
      }
    }

    tables.push({
      dialect: 'prisma',
      absPath,
      relPath,
      groupName,
      varName: mb.modelName,
      tableName,
      description: mb.description,
      columns,
      propToCol: fieldToCol,
      fkRefs,
      imports: new Map(),
    })
  }

  return tables
}

// ─── SQL Parser ──────────────────────────────────────────────────────────────

function stripIdentQuotes(raw) {
  const t = raw.trim()
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith('`') && t.endsWith('`')) ||
    (t.startsWith('[') && t.endsWith(']'))
  ) {
    return t.slice(1, -1)
  }
  return t
}

function normalizeSqlTableName(raw) {
  const parts = raw.split('.').map((p) => stripIdentQuotes(p.trim()))
  return parts[parts.length - 1]
}

function maskSql(src) {
  const n = src.length
  const code = new Uint8Array(n)
  let i = 0
  while (i < n) {
    if (src[i] === '-' && src[i + 1] === '-') {
      i += 2
      while (i < n && src[i] !== '\n') i += 1
      continue
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (src[i] === "'") {
      i += 1
      while (i < n) {
        if (src[i] === "'" && src[i + 1] === "'") {
          i += 2
          continue
        }
        if (src[i] === "'") {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    code[i] = 1
    i += 1
  }
  return code
}

function splitSqlTopLevel(src, code, startIdx, endIdx) {
  const parts = []
  let paren = 0
  let partStart = startIdx
  for (let i = startIdx; i < endIdx; i += 1) {
    if (!code[i]) continue
    if (src[i] === '(') paren += 1
    else if (src[i] === ')') paren -= 1
    else if (src[i] === ',' && paren === 0) {
      const text = src.slice(partStart, i).trim()
      if (text) parts.push({ start: partStart, end: i, text })
      partStart = i + 1
    }
  }
  const tail = src.slice(partStart, endIdx).trim()
  if (tail) parts.push({ start: partStart, end: endIdx, text: tail })
  return parts
}

function extractSqlLeadingComment(src, idx) {
  const before = src.slice(0, idx)
  const lines = before.split(/\r?\n/)
  lines.pop()
  const end = lines.length - 1
  if (end < 0 || !lines[end].trim()) return ''
  if (lines[end].trim().startsWith('--')) {
    let start = end
    while (start > 0 && lines[start - 1].trim().startsWith('--')) start -= 1
    return lines
      .slice(start, end + 1)
      .map((l) => l.trim().replace(/^--\s?/, ''))
      .join('\n')
      .trim()
  }
  if (lines[end].trim().endsWith('*/')) {
    let start = end
    while (start >= 0 && !lines[start].includes('/*')) start -= 1
    if (start >= 0) return cleanCommentBlock(lines.slice(start, end + 1).join('\n'))
  }
  return ''
}

function parseSqlFile(root, absPath) {
  const src = readFileSync(absPath, 'utf8')
  const relPath = relPosix(root, absPath)
  const groupName = toPosix(dirname(relPath)) === '.' ? 'sql' : toPosix(dirname(relPath))
  const code = maskSql(src)

  let masked = ''
  for (let i = 0; i < src.length; i += 1) {
    masked += code[i] ? src[i] : src[i] === '\n' ? '\n' : ' '
  }

  const tables = []
  const byName = new Map()

  const createRe =
    /\bCREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:["`\[]?[A-Za-z_][\w]*["`\]]?\.)?["`\[]?[A-Za-z_][\w]*["`\]]?)\s*\(/gi
  let m
  while ((m = createRe.exec(masked)) !== null) {
    const tableName = normalizeSqlTableName(m[1])
    const openParen = src.indexOf('(', m.index + m[0].length - 1)
    const closeParen = findMatchingDelimiter(src, code, openParen, '(', ')')
    if (closeParen === -1) continue

    const entries = splitSqlTopLevel(src, code, openParen + 1, closeParen)
    const columns = []
    const propToCol = new Map()
    const fkRefs = []
    const tablePkCols = new Set()

    for (const entry of entries) {
      const cleanEntry = entry.text
        .replace(/--[^\n]*/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (!cleanEntry) continue

      const bodyWithoutConstraint = cleanEntry.replace(
        /^CONSTRAINT\s+(?:["`\[]?[A-Za-z_][\w]*["`\]]?)\s+/i,
        '',
      )

      const pkTableM = /^PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(bodyWithoutConstraint)
      if (pkTableM) {
        for (const c of pkTableM[1].split(',')) {
          tablePkCols.add(stripIdentQuotes(c))
        }
        continue
      }

      const fkTableM =
        /^FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:["`\[]?[A-Za-z_][\w]*["`\]]?\.)?["`\[]?[A-Za-z_][\w]*["`\]]?)(?:\s*\(([^)]+)\))?/i.exec(
          bodyWithoutConstraint,
        )
      if (fkTableM) {
        const localCols = fkTableM[1].split(',').map((c) => stripIdentQuotes(c))
        const targetTable = normalizeSqlTableName(fkTableM[2])
        const targetCols = fkTableM[3] ? fkTableM[3].split(',').map((c) => stripIdentQuotes(c)) : []
        for (let k = 0; k < localCols.length; k += 1) {
          fkRefs.push({
            colName: localCols[k],
            targetTableName: targetTable,
            targetCol: targetCols[k] ?? null,
          })
        }
        continue
      }

      if (/^(?:UNIQUE|CHECK|INDEX|KEY|EXCLUDE|LIKE|PERIOD)\b/i.test(bodyWithoutConstraint)) {
        continue
      }

      const colM = /^(["`\[][^"`\]]+["`\]]|[A-Za-z_][\w$]*)\s+(.+)$/i.exec(cleanEntry)
      if (!colM) continue
      const colName = stripIdentQuotes(colM[1])
      const rest = colM[2]
      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest)

      const refRe =
        /\bREFERENCES\s+((?:["`\[]?[A-Za-z_][\w]*["`\]]?\.)?["`\[]?[A-Za-z_][\w]*["`\]]?)(?:\s*\(\s*([^)]+?)\s*\))?/gi
      let rm
      let hasFk = false
      while ((rm = refRe.exec(rest)) !== null) {
        hasFk = true
        fkRefs.push({
          colName,
          targetTableName: normalizeSqlTableName(rm[1]),
          targetCol: rm[2] ? stripIdentQuotes(rm[2]) : null,
        })
      }

      propToCol.set(colName, colName)
      columns.push({ prop: colName, col: colName, isPk, isFk: hasFk })
    }

    const fkColSet = new Set(fkRefs.map((r) => r.colName))
    for (const col of columns) {
      if (tablePkCols.has(col.col)) col.isPk = true
      if (fkColSet.has(col.col)) col.isFk = true
    }

    const tbl = {
      dialect: 'sql',
      absPath,
      relPath,
      groupName,
      varName: tableName,
      tableName,
      description: extractSqlLeadingComment(src, m.index),
      columns,
      propToCol,
      fkRefs,
      imports: new Map(),
    }
    tables.push(tbl)
    byName.set(tableName.toLowerCase(), tbl)
  }

  // ALTER TABLE ... ADD [CONSTRAINT ...] FOREIGN KEY (...) REFERENCES ...
  const alterFkRe =
    /\bALTER\s+TABLE\s+(?:ONLY\s+)?((?:["`\[]?[A-Za-z_][\w]*["`\]]?\.)?["`\[]?[A-Za-z_][\w]*["`\]]?)\s+ADD\s+(?:CONSTRAINT\s+(?:["`\[]?[A-Za-z_][\w]*["`\]]?)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+((?:["`\[]?[A-Za-z_][\w]*["`\]]?\.)?["`\[]?[A-Za-z_][\w]*["`\]]?)(?:\s*\(([^)]+)\))?/gi
  while ((m = alterFkRe.exec(masked)) !== null) {
    const tableName = normalizeSqlTableName(m[1])
    const tbl = byName.get(tableName.toLowerCase())
    if (!tbl) continue
    const localCols = m[2].split(',').map((c) => stripIdentQuotes(c))
    const targetTable = normalizeSqlTableName(m[3])
    const targetCols = m[4] ? m[4].split(',').map((c) => stripIdentQuotes(c)) : []
    for (let k = 0; k < localCols.length; k += 1) {
      const colName = localCols[k]
      const colObj = tbl.columns.find((c) => c.col === colName)
      if (colObj) colObj.isFk = true
      tbl.fkRefs.push({
        colName,
        targetTableName: targetTable,
        targetCol: targetCols[k] ?? null,
      })
    }
  }

  return tables
}

// ─── Builder ─────────────────────────────────────────────────────────────────

export function buildDbDiagram(opts, config = {}) {
  const root = resolve(opts.root)
  const { drizzleFiles, prismaFiles, sqlFiles } = discoverSchemaFiles(root, config)

  const allTables = []
  const byFileAndVar = new Map()
  const byVarUnique = new Map()
  const byTableName = new Map()

  const registerTables = (list) => {
    for (const tbl of list) {
      allTables.push(tbl)
      byFileAndVar.set(`${tbl.absPath}::${tbl.varName}`, tbl)
      if (!byVarUnique.has(tbl.varName)) byVarUnique.set(tbl.varName, tbl)
      else byVarUnique.set(tbl.varName, null)

      const lowerName = tbl.tableName.toLowerCase()
      if (!byTableName.has(lowerName)) byTableName.set(lowerName, tbl)
      // Prefer table definitions with more columns if duplicate across migrations/files
      else if (tbl.columns.length > byTableName.get(lowerName).columns.length) {
        byTableName.set(lowerName, tbl)
      }
    }
  }

  for (const f of drizzleFiles) registerTables(parseDrizzleFile(root, f))
  for (const f of prismaFiles) registerTables(parsePrismaFile(root, f))
  for (const f of sqlFiles) registerTables(parseSqlFile(root, f))

  // Deduplicate tables with identical (relPath, tableName) or identical tableName keeping richest definition
  const dedupedTables = []
  const seenTableKeys = new Set()
  for (const tbl of allTables) {
    const k = `${tbl.relPath}::${tbl.tableName}`
    if (seenTableKeys.has(k)) continue
    seenTableKeys.add(k)
    dedupedTables.push(tbl)
  }

  const filterSet = new Set(opts.modules ?? [])
  const filtered =
    filterSet.size > 0
      ? dedupedTables.filter(
          (t) =>
            filterSet.has(t.tableName.toLowerCase()) ||
            filterSet.has(t.varName.toLowerCase()) ||
            filterSet.has(t.groupName.toLowerCase()) ||
            filterSet.has(basename(t.groupName).toLowerCase()),
        )
      : dedupedTables

  if (filtered.length === 0) {
    throw new Error(
      filterSet.size > 0
        ? `No database tables matched --module ${opts.modules.join(',')}`
        : `No Drizzle, Prisma, or SQL schemas found under ${toPosix(root)}`,
    )
  }

  const totalLimit = Math.min(opts.maxBlocks ?? LIMITS.total, LIMITS.total)
  const perDiagramLimit = Math.min(totalLimit, LIMITS.perDiagram)

  const makeTableBlock = (tbl) => {
    const sortedCols =
      tbl.columns.length <= LIMITS.maxRowsPerBlock
        ? tbl.columns
        : [
            ...tbl.columns.filter((c) => c.isPk || c.isFk),
            ...tbl.columns.filter((c) => !c.isPk && !c.isFk),
          ].slice(0, LIMITS.maxRowsPerBlock)

    const seenRows = new Set()
    const rows = []
    for (const c of sortedCols) {
      const text = truncate(c.col, LIMITS.rowTextMax)
      if (!text || seenRows.has(text)) continue
      seenRows.add(text)
      const row = { section: 'Columns', text }
      if (c.isPk) row.mark = 'PK'
      else if (c.isFk) row.mark = 'FK'
      rows.push(row)
    }

    const block = {
      source: {
        path: truncate(tbl.relPath, LIMITS.sourcePathMax),
        name: truncate(tbl.tableName, LIMITS.sourceNameMax),
      },
      title: truncate(tbl.tableName, LIMITS.titleMax),
      typeKey: 'db-table',
    }
    if (tbl.description) {
      block.description = truncate(tbl.description, LIMITS.descriptionMax)
    }
    if (rows.length > 0) {
      block.rows = rows
    }
    return { block, keptCols: seenRows }
  }

  const keptTables = new Map()
  const blocks = []

  if (filtered.length <= perDiagramLimit && totalLimit >= filtered.length) {
    for (const tbl of filtered) {
      if (blocks.length >= perDiagramLimit) break
      const { block, keptCols } = makeTableBlock(tbl)
      keptTables.set(tbl, keptCols)
      blocks.push(block)
    }
  } else {
    const byGroup = new Map()
    for (const tbl of filtered) {
      const list = byGroup.get(tbl.groupName) ?? []
      list.push(tbl)
      byGroup.set(tbl.groupName, list)
    }

    const groupEntries = [...byGroup.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    let budget = totalLimit

    for (const [grpName, grpTables] of groupEntries) {
      if (blocks.length >= perDiagramLimit || budget < 2) break
      const children = []
      const maxChildrenHere = Math.min(perDiagramLimit, budget - 1)
      for (const tbl of grpTables) {
        if (children.length >= maxChildrenHere) break
        const { block, keptCols } = makeTableBlock(tbl)
        keptTables.set(tbl, keptCols)
        children.push(block)
      }
      if (children.length === 0) continue

      blocks.push({
        source: {
          path: truncate(grpTables[0].relPath, LIMITS.sourcePathMax),
          name: truncate(`group:${grpName}`, LIMITS.sourceNameMax),
        },
        title: truncate(grpName, LIMITS.titleMax),
        description: `${children.length} table${children.length === 1 ? '' : 's'}`,
        children,
      })
      budget -= 1 + children.length
    }
  }

  const resolveRef = (fromTbl, ref) => {
    if (fromTbl.dialect === 'drizzle') {
      const target =
        byFileAndVar.get(`${fromTbl.absPath}::${ref.targetVar}`) ??
        (fromTbl.imports.has(ref.targetVar)
          ? byFileAndVar.get(
              `${fromTbl.imports.get(ref.targetVar).absPath}::${fromTbl.imports.get(ref.targetVar).exportedName}`,
            )
          : null) ??
        byVarUnique.get(ref.targetVar) ??
        null
      if (!target) return null
      const targetCol = target.propToCol.get(ref.targetProp) ?? camelToSnake(ref.targetProp)
      return { targetTbl: target, targetCol }
    }

    if (fromTbl.dialect === 'prisma') {
      const target =
        byFileAndVar.get(`${fromTbl.absPath}::${ref.targetModel}`) ??
        byVarUnique.get(ref.targetModel) ??
        null
      if (!target) return null
      const targetCol = target.propToCol.get(ref.targetField) ?? ref.targetField
      return { targetTbl: target, targetCol }
    }

    if (fromTbl.dialect === 'sql') {
      const target = byTableName.get(ref.targetTableName.toLowerCase()) ?? null
      if (!target) return null
      let targetCol = ref.targetCol
      if (!targetCol) {
        const pk = target.columns.find((c) => c.isPk)
        targetCol = pk ? pk.col : (target.columns[0]?.col ?? null)
      }
      if (!targetCol) return null
      return { targetTbl: target, targetCol }
    }

    return null
  }

  const linkKeys = new Set()
  const links = []

  for (const [fromTbl, fromKeptCols] of keptTables.entries()) {
    for (const ref of fromTbl.fkRefs) {
      const resolved = resolveRef(fromTbl, ref)
      if (!resolved) continue
      const { targetTbl, targetCol } = resolved
      if (targetTbl === fromTbl) continue
      const toKeptCols = keptTables.get(targetTbl)
      if (!toKeptCols) continue

      const fromRowText = truncate(ref.colName, LIMITS.rowTextMax)
      const toRowText = truncate(targetCol, LIMITS.rowTextMax)
      if (!fromKeptCols.has(fromRowText) || !toKeptCols.has(toRowText)) continue

      const dedupeKey = `${fromTbl.relPath}::${fromTbl.tableName}::${fromRowText}->${targetTbl.relPath}::${targetTbl.tableName}::${toRowText}`
      if (linkKeys.has(dedupeKey)) continue
      linkKeys.add(dedupeKey)

      links.push({
        from: {
          path: truncate(fromTbl.relPath, LIMITS.sourcePathMax),
          name: truncate(fromTbl.tableName, LIMITS.sourceNameMax),
        },
        to: {
          path: truncate(targetTbl.relPath, LIMITS.sourcePathMax),
          name: truncate(targetTbl.tableName, LIMITS.sourceNameMax),
        },
        kindKey: 'db-references',
        fromRow: { section: 'Columns', text: fromRowText },
        toRow: { section: 'Columns', text: toRowText },
      })
      if (links.length >= LIMITS.links) break
    }
    if (links.length >= LIMITS.links) break
  }

  const defaultName = config.name ?? 'DB Schema'
  return {
    ...(opts.diagramId !== undefined ? { diagramId: opts.diagramId } : {}),
    ...(opts.name !== undefined
      ? { name: truncate(opts.name, LIMITS.diagramNameMax) }
      : opts.diagramId === undefined
        ? { name: truncate(defaultName, LIMITS.diagramNameMax) }
        : {}),
    setKey: 'db-tables',
    blocks,
    ...(links.length > 0 ? { links } : {}),
    ...(opts.dryRun ? { dryRun: true } : {}),
  }
}
