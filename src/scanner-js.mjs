/**
 * Scan JS/TS source once to compute:
 *  - `code`: Uint8Array mask (1 when index is outside comments and strings)
 *  - `stringLiteralAt`: Map from quote start index to { end, value }
 */
export function scanJs(src) {
  const n = src.length
  const code = new Uint8Array(n)
  const stringLiteralAt = new Map()

  let i = 0
  const templateBraceDepths = []

  while (i < n) {
    const ch = src[i]
    const next = src[i + 1]

    if (
      templateBraceDepths.length > 0 &&
      ch === '}' &&
      templateBraceDepths[templateBraceDepths.length - 1] === 0
    ) {
      templateBraceDepths.pop()
      i += 1
      i = consumeTemplateBody(src, i, templateBraceDepths)
      continue
    }

    if (ch === '/' && next === '/') {
      i += 2
      while (i < n && src[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    if (ch === "'" || ch === '"') {
      const start = i
      const quote = ch
      i += 1
      let val = ''
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < n) {
          val += src[i + 1]
          i += 2
        } else {
          val += src[i]
          i += 1
        }
      }
      i += 1
      stringLiteralAt.set(start, { end: i, value: val })
      continue
    }

    if (ch === '`') {
      i += 1
      i = consumeTemplateBody(src, i, templateBraceDepths)
      continue
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') templateBraceDepths[templateBraceDepths.length - 1] += 1
      else if (ch === '}') templateBraceDepths[templateBraceDepths.length - 1] -= 1
    }

    code[i] = 1
    i += 1
  }

  return { code, stringLiteralAt }
}

function consumeTemplateBody(src, start, templateBraceDepths) {
  const n = src.length
  let i = start
  while (i < n) {
    if (src[i] === '\\' && i + 1 < n) {
      i += 2
      continue
    }
    if (src[i] === '$' && src[i + 1] === '{') {
      templateBraceDepths.push(0)
      return i + 2
    }
    if (src[i] === '`') {
      return i + 1
    }
    i += 1
  }
  return n
}

export function findMatchingDelimiter(src, code, openIdx, openCh, closeCh) {
  let depth = 0
  for (let i = openIdx; i < src.length; i += 1) {
    if (!code[i]) continue
    if (src[i] === openCh) depth += 1
    else if (src[i] === closeCh) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

export function splitTopLevel(src, code, startIdx, endIdx) {
  const parts = []
  let paren = 0
  let brace = 0
  let bracket = 0
  let partStart = startIdx

  for (let i = startIdx; i < endIdx; i += 1) {
    if (!code[i]) continue
    const ch = src[i]
    if (ch === '(') paren += 1
    else if (ch === ')') paren -= 1
    else if (ch === '{') brace += 1
    else if (ch === '}') brace -= 1
    else if (ch === '[') bracket += 1
    else if (ch === ']') bracket -= 1
    else if (ch === ',' && paren === 0 && brace === 0 && bracket === 0) {
      const slice = src.slice(partStart, i).trim()
      if (slice) parts.push({ start: partStart, end: i, text: slice })
      partStart = i + 1
    }
  }

  const tail = src.slice(partStart, endIdx).trim()
  if (tail) parts.push({ start: partStart, end: endIdx, text: tail })
  return parts
}

export function findFirstStringLiteral(src, scan, startIdx, endIdx) {
  for (let i = startIdx; i < endIdx; i += 1) {
    const lit = scan.stringLiteralAt.get(i)
    if (lit && lit.end <= endIdx) return lit.value
  }
  return null
}

export function cleanCommentBlock(raw) {
  const lines = raw
    .replace(/^\/\*\*?/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*\*\s?/, '')
        .replace(/^\s*\/\/\s?/, '')
        .replace(/^\s*#\s?/, '')
        .trimEnd(),
    )
  while (lines.length > 0 && !lines[0].trim()) lines.shift()
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
  return lines.join('\n').trim()
}

export function extractLeadingComment(src, declIndex) {
  const before = src.slice(0, declIndex)
  const lines = before.split(/\r?\n/)
  lines.pop()

  const end = lines.length - 1
  if (end < 0 || !lines[end].trim()) return ''

  if (lines[end].trim().endsWith('*/')) {
    let start = end
    while (start >= 0 && !lines[start].includes('/*')) {
      start -= 1
    }
    if (start < 0) return ''
    return cleanCommentBlock(lines.slice(start, end + 1).join('\n'))
  }

  if (lines[end].trim().startsWith('//')) {
    let start = end
    while (start > 0 && lines[start - 1].trim().startsWith('//')) {
      start -= 1
    }
    return cleanCommentBlock(lines.slice(start, end + 1).join('\n'))
  }

  return ''
}

export function extractFileLeadComment(src) {
  const lines = src.split(/\r?\n/)
  const collected = []
  let inBlock = false
  for (let i = 0; i < Math.min(lines.length, 40); i += 1) {
    const t = lines[i].trim()
    if (!t) {
      if (collected.length > 0 && !inBlock) break
      continue
    }
    if (t.startsWith('#!')) continue
    if (t.startsWith('import ') || t.startsWith('export ')) {
      if (collected.length > 0 && !inBlock) break
      continue
    }
    if (!inBlock && t.startsWith('/*')) {
      inBlock = true
      collected.push(lines[i])
      if (t.endsWith('*/') && t.length > 3) {
        inBlock = false
        break
      }
      continue
    }
    if (inBlock) {
      collected.push(lines[i])
      if (t.endsWith('*/')) {
        inBlock = false
        break
      }
      continue
    }
    if (t.startsWith('//') || t.startsWith('#') || t.startsWith('///')) {
      collected.push(lines[i].replace(/^\s*\/\/\/\s?/, ''))
      continue
    }
    break
  }
  if (collected.length === 0) return ''
  return cleanCommentBlock(collected.join('\n'))
}
