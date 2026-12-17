import { relative } from 'node:path'
import { LIMITS } from './constants.mjs'

export function toPosix(p) {
  return String(p).replace(/\\/g, '/')
}

export function relPosix(root, absPath) {
  const rel = toPosix(relative(root, absPath))
  return rel || '.'
}

export function truncate(text, max) {
  if (!text) return ''
  const trimmed = String(text).trim()
  if (trimmed.length <= max) return trimmed
  if (max <= 1) return trimmed.slice(0, max)
  return trimmed.slice(0, max - 1).trimEnd() + '…'
}

export function camelToSnake(str) {
  return String(str)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}

export function parsePositiveInt(raw, flag) {
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${flag} value "${raw}" (expected positive integer)`)
  }
  return n
}

export function countStats(payload) {
  let totalBlocks = 0
  let totalRows = 0
  let maxDepth = 0
  const walk = (list, depth) => {
    if (list.length > 0 && depth > maxDepth) maxDepth = depth
    for (const b of list) {
      totalBlocks += 1
      totalRows += b.rows?.length ?? 0
      if (b.children?.length) walk(b.children, depth + 1)
    }
  }
  walk(payload.blocks ?? [], 1)
  return {
    topBlocks: (payload.blocks ?? []).length,
    totalBlocks,
    totalRows,
    maxDepth,
    links: payload.links?.length ?? 0,
  }
}

export function sourceKeyString(key) {
  return `${key?.path ?? ''}::${key?.name ?? ''}`
}

export function validatePayload(payload) {
  const errors = []

  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload must be an object'] }
  }

  if (payload.diagramId === undefined && (!payload.name || !String(payload.name).trim())) {
    errors.push('Either diagramId or name is required')
  }

  if (payload.name !== undefined && String(payload.name).trim().length > LIMITS.diagramNameMax) {
    errors.push(`Diagram name exceeds ${LIMITS.diagramNameMax} chars`)
  }

  if (!Array.isArray(payload.blocks) || payload.blocks.length === 0) {
    errors.push('Payload must contain at least 1 top-level block')
    return { valid: false, errors }
  }

  if (payload.blocks.length > LIMITS.perDiagram) {
    errors.push(`Top-level blocks (${payload.blocks.length}) exceed ${LIMITS.perDiagram}`)
  }

  let totalBlocks = 0
  const blockMap = new Map()

  const visit = (list, depth, trail) => {
    if (depth > LIMITS.depth) {
      errors.push(`Depth ${depth} at ${trail} exceeds limit ${LIMITS.depth}`)
    }
    if (list.length > LIMITS.perDiagram) {
      errors.push(
        `Blocks at ${trail} (${list.length}) exceed perDiagram limit ${LIMITS.perDiagram}`,
      )
    }
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i]
      totalBlocks += 1
      const label = `${trail}[${i}]`

      if (!b || typeof b !== 'object') {
        errors.push(`Block at ${label} is not an object`)
        continue
      }

      const src = b.source
      if (!src || typeof src.name !== 'string' || !src.name.trim()) {
        errors.push(`Block at ${label} missing source.name`)
      } else {
        const srcPath = src.path ?? ''
        if (srcPath.length > LIMITS.sourcePathMax) {
          errors.push(`Block ${src.name} source.path exceeds ${LIMITS.sourcePathMax}`)
        }
        if (src.name.length > LIMITS.sourceNameMax) {
          errors.push(`Block ${src.name} source.name exceeds ${LIMITS.sourceNameMax}`)
        }
        const key = sourceKeyString(src)
        if (blockMap.has(key)) {
          errors.push(`Duplicate block source key: ${key}`)
        } else {
          blockMap.set(key, b)
        }
      }

      if (typeof b.title !== 'string' || !b.title.trim()) {
        errors.push(`Block at ${label} missing title`)
      } else if (b.title.trim().length > LIMITS.titleMax) {
        errors.push(`Block ${b.title} title exceeds ${LIMITS.titleMax}`)
      }

      if (b.description !== undefined && String(b.description).length > LIMITS.descriptionMax) {
        errors.push(`Block ${b.title ?? label} description exceeds ${LIMITS.descriptionMax}`)
      }

      if (b.rows !== undefined) {
        if (!Array.isArray(b.rows)) {
          errors.push(`Block ${b.title ?? label} rows must be an array`)
        } else {
          if (b.rows.length > LIMITS.maxRowsPerBlock) {
            errors.push(
              `Block ${b.title ?? label} rows (${b.rows.length}) exceed ${LIMITS.maxRowsPerBlock}`,
            )
          }
          for (const row of b.rows) {
            if (!row || typeof row.text !== 'string' || !row.text.trim()) {
              errors.push(`Block ${b.title ?? label} has row missing text`)
              continue
            }
            if (row.text.trim().length > LIMITS.rowTextMax) {
              errors.push(`Row "${row.text}" exceeds ${LIMITS.rowTextMax}`)
            }
            if (
              row.mark !== undefined &&
              row.mark !== null &&
              String(row.mark).length > LIMITS.rowMarkMax
            ) {
              errors.push(`Row mark "${row.mark}" exceeds ${LIMITS.rowMarkMax}`)
            }
          }
        }
      }

      if (b.children !== undefined) {
        if (!Array.isArray(b.children)) {
          errors.push(`Block ${b.title ?? label} children must be an array`)
        } else {
          visit(b.children, depth + 1, `${label}.children`)
        }
      }
    }
  }

  visit(payload.blocks, 1, 'blocks')

  if (totalBlocks > LIMITS.total) {
    errors.push(`Total blocks (${totalBlocks}) exceed limit ${LIMITS.total}`)
  }

  if (payload.links !== undefined) {
    if (!Array.isArray(payload.links)) {
      errors.push('links must be an array')
    } else {
      if (payload.links.length > LIMITS.links) {
        errors.push(`Links (${payload.links.length}) exceed limit ${LIMITS.links}`)
      }
      for (let i = 0; i < payload.links.length; i += 1) {
        const link = payload.links[i]
        const fromKey = sourceKeyString(link.from)
        const toKey = sourceKeyString(link.to)
        const fromBlock = blockMap.get(fromKey)
        const toBlock = blockMap.get(toKey)
        if (!fromBlock) {
          errors.push(`Link[${i}] broken from reference: ${fromKey}`)
        }
        if (!toBlock) {
          errors.push(`Link[${i}] broken to reference: ${toKey}`)
        }
        if (fromKey === toKey) {
          errors.push(`Link[${i}] is a self-link on ${fromKey}`)
        }
        if (link.label && String(link.label).trim().length > LIMITS.linkLabelMax) {
          errors.push(`Link[${i}] label exceeds ${LIMITS.linkLabelMax}`)
        }
        if (link.description && String(link.description).length > LIMITS.descriptionMax) {
          errors.push(`Link[${i}] description exceeds ${LIMITS.descriptionMax}`)
        }
        if (link.fromRow && fromBlock) {
          const match = (fromBlock.rows ?? []).some(
            (r) =>
              r.text === link.fromRow.text &&
              (!link.fromRow.section || r.section === link.fromRow.section),
          )
          if (!match) {
            errors.push(`Link[${i}] fromRow "${link.fromRow.text}" not found on ${fromKey}`)
          }
        }
        if (link.toRow && toBlock) {
          const match = (toBlock.rows ?? []).some(
            (r) =>
              r.text === link.toRow.text &&
              (!link.toRow.section || r.section === link.toRow.section),
          )
          if (!match) {
            errors.push(`Link[${i}] toRow "${link.toRow.text}" not found on ${toKey}`)
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors }
}
