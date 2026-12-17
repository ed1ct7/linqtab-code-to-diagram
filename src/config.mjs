import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

const DEFAULT_CONFIG_NAME = '.linqtab-diagram.json'

function assertStringArray(val, fieldName) {
  if (val === undefined) return undefined
  if (!Array.isArray(val) || !val.every((x) => typeof x === 'string' && x.trim().length > 0)) {
    throw new Error(`Config field "${fieldName}" must be an array of non-empty strings`)
  }
  return val.map((s) => s.trim())
}

function validateSubsystems(val) {
  if (val === undefined) return undefined
  if (!Array.isArray(val)) {
    throw new Error('Config field "subsystems" must be an array')
  }
  return val.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Config subsystems[${idx}] must be an object`)
    }
    if (typeof item.title !== 'string' || !item.title.trim()) {
      throw new Error(`Config subsystems[${idx}].title must be a non-empty string`)
    }
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : item.title
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || `group-${idx + 1}`
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    const modules = assertStringArray(item.modules, `subsystems[${idx}].modules`)
    if (!modules || modules.length === 0) {
      throw new Error(`Config subsystems[${idx}].modules must contain at least one module name`)
    }
    return { id, title: item.title.trim(), description, modules }
  })
}

export function loadConfig(root, explicitPath) {
  const configPath = explicitPath
    ? isAbsolute(explicitPath)
      ? explicitPath
      : resolve(root, explicitPath)
    : join(root, DEFAULT_CONFIG_NAME)

  if (!existsSync(configPath)) {
    if (explicitPath) {
      throw new Error(`Config file not found: ${configPath}`)
    }
    return {}
  }

  let parsed
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch (err) {
    throw new Error(
      `Failed to parse ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Config in ${configPath} must be a JSON object`)
  }

  if (parsed.name !== undefined && (typeof parsed.name !== 'string' || !parsed.name.trim())) {
    throw new Error('Config field "name" must be a non-empty string')
  }

  return {
    name: parsed.name?.trim(),
    exclude: assertStringArray(parsed.exclude, 'exclude'),
    include: assertStringArray(parsed.include, 'include'),
    roots: assertStringArray(parsed.roots, 'roots'),
    dbPaths: assertStringArray(parsed.dbPaths, 'dbPaths'),
    subsystems: validateSubsystems(parsed.subsystems),
  }
}
