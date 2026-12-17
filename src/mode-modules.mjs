import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  DEFAULT_IGNORE_DIRS,
  LIMITS,
  MODULE_EDGE_DESC_MAX,
  MODULE_EDGE_LABEL_MAX,
} from './constants.mjs'
import { extractFileLeadComment, scanJs } from './scanner-js.mjs'
import { relPosix, toPosix, truncate } from './utils.mjs'

const JS_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const CODE_EXTS = new Map([
  ['.ts', 'TypeScript'],
  ['.tsx', 'TypeScript'],
  ['.js', 'JavaScript'],
  ['.jsx', 'JavaScript'],
  ['.mjs', 'JavaScript'],
  ['.cjs', 'JavaScript'],
  ['.py', 'Python'],
  ['.go', 'Go'],
  ['.rs', 'Rust'],
  ['.cs', 'C#'],
  ['.gd', 'GDScript'],
])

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

function isIncludedRel(relPath, includeList) {
  if (!includeList || includeList.length === 0) return true
  const norm = toPosix(relPath).replace(/^\/+|\/+$/g, '')
  for (const pat of includeList) {
    const clean = toPosix(pat).replace(/^\/+|\/+$/g, '')
    if (!clean) continue
    if (norm === clean || norm.startsWith(clean + '/') || clean.startsWith(norm + '/')) return true
  }
  return false
}

function isCodeFileName(name) {
  const dot = name.lastIndexOf('.')
  if (dot === -1) return false
  const ext = name.slice(dot).toLowerCase()
  if (!CODE_EXTS.has(ext)) return false
  if (JS_EXTS.has(ext) && /\.(test|spec|d)\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(name)) return false
  if (ext === '.py' && (/^test_.*\.py$/i.test(name) || /_test\.py$/i.test(name))) return false
  if (ext === '.go' && /_test\.go$/i.test(name)) return false
  return true
}

function walkCodeFiles(dir, root, excludeList, out = []) {
  if (!existsSync(dir)) return out
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || DEFAULT_IGNORE_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    const rel = relPosix(root, full)
    if (isExcludedRel(rel, excludeList)) continue
    if (entry.isDirectory()) {
      walkCodeFiles(full, root, excludeList, out)
    } else if (entry.isFile() && isCodeFileName(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function directCodeFiles(dir) {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && isCodeFileName(e.name))
      .map((e) => join(dir, e.name))
      .sort()
  } catch {
    return []
  }
}

function titleFromPath(relDir) {
  const parts = relDir.split('/').filter(Boolean)
  const last = parts[parts.length - 1] ?? relDir
  return last.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

const KNOWN_LAYER_PATTERNS = [
  { rel: 'packages', title: 'Packages', desc: 'Workspace packages' },
  { rel: 'apps', title: 'Apps', desc: 'Applications' },
  { rel: 'services', title: 'Services', desc: 'Services' },
  { rel: 'libs', title: 'Libraries', desc: 'Shared libraries' },
  { rel: 'crates', title: 'Crates', desc: 'Rust crates' },
  { rel: 'modules', title: 'Modules', desc: 'Modules' },
  { rel: 'features', title: 'Features', desc: 'Features' },
  { rel: 'plugins', title: 'Plugins', desc: 'Plugins' },
  { rel: 'server/src/modules', title: 'Server Modules', desc: 'Backend modules' },
  { rel: 'server/modules', title: 'Server Modules', desc: 'Backend modules' },
  { rel: 'backend/src/modules', title: 'Backend Modules', desc: 'Backend modules' },
  { rel: 'client/src/features', title: 'Client Features', desc: 'Frontend features' },
  { rel: 'frontend/src/features', title: 'Frontend Features', desc: 'Frontend features' },
  { rel: 'web/src/features', title: 'Web Features', desc: 'Frontend features' },
  { rel: 'src/modules', title: 'Modules', desc: 'Application modules' },
  { rel: 'src/features', title: 'Features', desc: 'Application features' },
  { rel: 'src/services', title: 'Services', desc: 'Application services' },
  { rel: 'src/apps', title: 'Apps', desc: 'Application entrypoints' },
  { rel: 'src/packages', title: 'Packages', desc: 'Internal packages' },
]

function discoverUnits(root, config) {
  const excludeList = config.exclude ?? []
  const includeList = config.include ?? []
  const layers = [] // { id, title, desc, relPath, units: [...] }
  const claimedDirs = new Set()

  const addUnitFromDir = (layerUnits, absDir, layerId) => {
    const relDir = relPosix(root, absDir)
    if (isExcludedRel(relDir, excludeList) || !isIncludedRel(relDir, includeList)) return
    const files = walkCodeFiles(absDir, root, excludeList)
    if (files.length === 0) return
    const name = basename(absDir)
    const pkgInfo = readPackageMeta(absDir)
    const langs = summarizeLanguages(files)
    const doc = extractUnitDescription(absDir, name, pkgInfo)
    const summaryLine = `${files.length} file${files.length === 1 ? '' : 's'} (${langs.join(', ')})`
    const description = truncate(
      doc ? `${doc}\n\n${summaryLine}` : summaryLine,
      LIMITS.descriptionMax,
    )

    layerUnits.push({
      key: `${layerId}:${relDir}`,
      name,
      relDir,
      absDir,
      packageName: pkgInfo?.name ?? null,
      description,
      files,
    })
    claimedDirs.add(relDir)
  }

  if (config.roots && config.roots.length > 0) {
    for (const rawRoot of config.roots) {
      const cleanRel = toPosix(rawRoot).replace(/^\/+|\/+$/g, '')
      const absBase = resolve(root, cleanRel)
      if (!existsSync(absBase) || !statSync(absBase).isDirectory()) continue
      const layerUnits = []
      const subdirs = readdirSync(absBase, { withFileTypes: true })
        .filter(
          (e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name),
        )
        .sort((a, b) => a.name.localeCompare(b.name))
      for (const sub of subdirs) {
        addUnitFromDir(layerUnits, join(absBase, sub.name), cleanRel)
      }
      if (layerUnits.length === 0) {
        addUnitFromDir(layerUnits, absBase, 'root')
      }
      if (layerUnits.length > 0) {
        layers.push({
          id: cleanRel,
          title: titleFromPath(cleanRel),
          desc: `Modules under \`${cleanRel}\``,
          relPath: cleanRel,
          units: layerUnits,
        })
      }
    }
    return layers
  }

  // First check nested modular layers like `apps/<app>/src/modules` or `services/<svc>/src/modules`
  for (const parentRel of ['apps', 'services', 'packages']) {
    const parentAbs = join(root, parentRel)
    if (!existsSync(parentAbs) || !statSync(parentAbs).isDirectory()) continue
    if (isExcludedRel(parentRel, excludeList)) continue
    const children = readdirSync(parentAbs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const ch of children) {
      for (const subKind of ['src/modules', 'src/features', 'modules', 'features']) {
        const layerRel = `${parentRel}/${ch.name}/${subKind}`
        const layerAbs = join(root, layerRel)
        if (!existsSync(layerAbs) || !statSync(layerAbs).isDirectory()) continue
        if (isExcludedRel(layerRel, excludeList)) continue
        const subdirs = readdirSync(layerAbs, { withFileTypes: true })
          .filter(
            (e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
        const layerUnits = []
        for (const sub of subdirs) {
          const subRel = relPosix(root, join(layerAbs, sub.name))
          if (isAlreadyClaimed(subRel, claimedDirs)) continue
          addUnitFromDir(layerUnits, join(layerAbs, sub.name), layerRel)
        }
        if (layerUnits.length > 0) {
          layers.push({
            id: layerRel,
            title: `${titleFromPath(ch.name)} ${titleFromPath(subKind)}`,
            desc: `Modules under \`${layerRel}/*\``,
            relPath: layerRel,
            units: layerUnits,
          })
        }
      }
    }
  }

  for (const pat of KNOWN_LAYER_PATTERNS) {
    const absBase = join(root, pat.rel)
    if (!existsSync(absBase) || !statSync(absBase).isDirectory()) continue
    if (isExcludedRel(pat.rel, excludeList)) continue
    const subdirs = readdirSync(absBase, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    const layerUnits = []
    for (const sub of subdirs) {
      const subRel = relPosix(root, join(absBase, sub.name))
      if (isAlreadyClaimed(subRel, claimedDirs)) continue
      if ([...claimedDirs].some((c) => c.startsWith(subRel + '/'))) continue
      addUnitFromDir(layerUnits, join(absBase, sub.name), pat.rel)
    }
    if (layerUnits.length > 0) {
      layers.push({
        id: pat.rel,
        title: pat.title,
        desc: `${pat.desc} (\`${pat.rel}/*\`)`,
        relPath: pat.rel,
        units: layerUnits,
      })
    }
  }

  // Scan top-level directories (including `src/*` if `src` was not fully claimed)
  const topEntries = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  const topUnits = []
  for (const entry of topEntries) {
    const rel = entry.name
    if (isExcludedRel(rel, excludeList) || !isIncludedRel(rel, includeList)) continue
    if (isAlreadyClaimed(rel, claimedDirs)) continue
    const absDir = join(root, rel)

    // If this is a container like `src` or `app` that has child dirs with code, prefer its subdirs
    const subdirs = readdirSync(absDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))

    const hasClaimedInside = [...claimedDirs].some((c) => c.startsWith(rel + '/'))
    if (rel === 'src' && subdirs.length > 0 && !hasClaimedInside) {
      const srcUnits = []
      for (const sub of subdirs) {
        addUnitFromDir(srcUnits, join(absDir, sub.name), 'src')
      }
      const rootSrcFiles = directCodeFiles(absDir)
      if (rootSrcFiles.length > 0) {
        srcUnits.push(buildSyntheticUnit(root, absDir, 'src:core', 'core', rootSrcFiles))
      }
      if (srcUnits.length > 0) {
        layers.push({
          id: 'src',
          title: 'Source Modules',
          desc: 'Application modules (`src/*`)',
          relPath: 'src',
          units: srcUnits,
        })
        continue
      }
    }

    if (hasClaimedInside) {
      // Check unclaimed subdirs inside e.g. `apps/` or `server/`
      const extraUnits = []
      const walkContainerSubdirs = (baseAbs, baseRel) => {
        const children = readdirSync(baseAbs, { withFileTypes: true })
          .filter(
            (e) => e.isDirectory() && !e.name.startsWith('.') && !DEFAULT_IGNORE_DIRS.has(e.name),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
        for (const ch of children) {
          const chRel = `${baseRel}/${ch.name}`
          if (isAlreadyClaimed(chRel, claimedDirs)) continue
          if ([...claimedDirs].some((c) => c.startsWith(chRel + '/'))) {
            walkContainerSubdirs(join(baseAbs, ch.name), chRel)
          } else if (ch.name !== 'src') {
            addUnitFromDir(extraUnits, join(baseAbs, ch.name), rel)
          } else {
            walkContainerSubdirs(join(baseAbs, ch.name), chRel)
          }
        }
      }
      walkContainerSubdirs(absDir, rel)
      if (extraUnits.length > 0) {
        layers.push({
          id: rel,
          title: titleFromPath(rel),
          desc: `Modules under \`${rel}\``,
          relPath: rel,
          units: extraUnits,
        })
      }
      continue
    }

    // If this top-level dir is a monorepo wrapper (has package.json workspace children or sub-projects)
    const files = walkCodeFiles(absDir, root, excludeList)
    if (files.length === 0) continue
    addUnitFromDir(topUnits, absDir, 'modules')
  }

  if (topUnits.length > 0) {
    layers.push({
      id: 'modules',
      title: 'Modules',
      desc: 'Top-level repository modules',
      relPath: '',
      units: topUnits,
    })
  }

  // Fallback for flat repositories with code files directly in root
  if (layers.length === 0) {
    const rootFiles = directCodeFiles(root).filter((f) => {
      const rel = relPosix(root, f)
      return !isExcludedRel(rel, excludeList) && isIncludedRel(rel, includeList)
    })
    if (rootFiles.length > 0) {
      const fileUnits = rootFiles.map((f) => {
        const rel = relPosix(root, f)
        const base = basename(f).replace(/\.[^.]+$/, '')
        const lead = extractFileLeadComment(readFileSync(f, 'utf8'))
        const langs = summarizeLanguages([f])
        return {
          key: `root:${rel}`,
          name: base,
          relDir: rel,
          absDir: dirname(f),
          singleFile: f,
          packageName: null,
          description: truncate(
            lead ? `${lead}\n\n${langs.join(', ')}` : langs.join(', '),
            LIMITS.descriptionMax,
          ),
          files: [f],
        }
      })
      layers.push({
        id: 'root',
        title: 'Files',
        desc: 'Top-level source files',
        relPath: '',
        units: fileUnits,
      })
    }
  }

  return layers
}

function isAlreadyClaimed(relPath, claimedDirs) {
  if (claimedDirs.has(relPath)) return true
  for (const c of claimedDirs) {
    if (relPath.startsWith(c + '/')) return true
  }
  return false
}

function buildSyntheticUnit(root, absDir, key, name, files) {
  const relDir = relPosix(root, absDir)
  const langs = summarizeLanguages(files)
  return {
    key,
    name,
    relDir,
    absDir,
    packageName: null,
    description: `${files.length} file${files.length === 1 ? '' : 's'} (${langs.join(', ')})`,
    files,
  }
}

function summarizeLanguages(files) {
  const counts = new Map()
  for (const f of files) {
    const dot = f.lastIndexOf('.')
    const ext = dot === -1 ? '' : f.slice(dot).toLowerCase()
    const lang = CODE_EXTS.get(ext)
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

function readPackageMeta(dir) {
  const pkgPath = join(dir, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      return {
        name: typeof pkg.name === 'string' ? pkg.name : null,
        description: typeof pkg.description === 'string' ? pkg.description.trim() : '',
      }
    } catch {
      return null
    }
  }
  const cargoPath = join(dir, 'Cargo.toml')
  if (existsSync(cargoPath)) {
    const raw = readFileSync(cargoPath, 'utf8')
    const nameM = /^\s*name\s*=\s*"([^"]+)"/m.exec(raw)
    const descM = /^\s*description\s*=\s*"([^"]+)"/m.exec(raw)
    return { name: nameM?.[1] ?? null, description: descM?.[1]?.trim() ?? '' }
  }
  const pyPath = join(dir, 'pyproject.toml')
  if (existsSync(pyPath)) {
    const raw = readFileSync(pyPath, 'utf8')
    const nameM = /^\s*name\s*=\s*"([^"]+)"/m.exec(raw)
    const descM = /^\s*description\s*=\s*"([^"]+)"/m.exec(raw)
    return { name: nameM?.[1] ?? null, description: descM?.[1]?.trim() ?? '' }
  }
  return null
}

function extractUnitDescription(dir, name, pkgMeta) {
  if (pkgMeta?.description) return pkgMeta.description

  const candidates = [
    'module.ts',
    `${name}.service.ts`,
    `${name}.router.ts`,
    'src/index.ts',
    'src/index.js',
    'index.ts',
    'index.js',
    'src/lib.rs',
    'src/main.rs',
    'mod.rs',
    '__init__.py',
    `${name}.go`,
    `${name}.gd`,
  ]
  for (const rel of candidates) {
    const p = join(dir, rel)
    if (!existsSync(p) || !statSync(p).isFile()) continue
    const comment = extractFileLeadComment(readFileSync(p, 'utf8'))
    if (comment) return comment
  }

  const readmePath = join(dir, 'README.md')
  if (existsSync(readmePath)) {
    const lines = readFileSync(readmePath, 'utf8').split(/\r?\n/)
    const para = []
    for (const line of lines) {
      const t = line.trim()
      if (!t) {
        if (para.length > 0) break
        continue
      }
      if (t.startsWith('#') || t.startsWith('![')) continue
      para.push(t)
    }
    if (para.length > 0) return para.join(' ')
  }

  return ''
}

// ─── Multi-Language Import Extractors ────────────────────────────────────────

function extractJsRuntimeImports(src) {
  const { code, stringLiteralAt } = scanJs(src)
  const n = src.length
  let masked = ''
  for (let i = 0; i < n; i += 1) {
    masked += code[i] ? src[i] : src[i] === '\n' ? '\n' : ' '
  }

  const skipWsAndComments = (idx) => {
    while (idx < n && !stringLiteralAt.has(idx) && (!code[idx] || /\s/.test(src[idx]))) {
      idx += 1
    }
    return idx
  }
  const prevNonWs = (idx) => {
    let i = idx - 1
    while (i >= 0 && (!code[i] || /\s/.test(src[i]))) i -= 1
    return i >= 0 ? src[i] : ''
  }
  const isStmtStart = (idx) => {
    let i = idx - 1
    while (i >= 0 && (!code[i] || src[i] === ' ' || src[i] === '\t' || src[i] === '\r')) {
      i -= 1
    }
    return i < 0 || src[i] === '\n' || src[i] === ';' || src[i] === '}'
  }

  const results = []
  const kwRe = /\b(import|export|require)\b/g
  let m
  while ((m = kwRe.exec(masked)) !== null) {
    const kw = m[1]
    const start = m.index
    if (prevNonWs(start) === '.') continue
    const p = skipWsAndComments(start + kw.length)
    if (p >= n) continue

    if (kw === 'require') {
      if (masked[p] !== '(') continue
      const argStart = skipWsAndComments(p + 1)
      const lit = stringLiteralAt.get(argStart)
      if (lit) results.push({ specifier: lit.value, symbols: [] })
      continue
    }

    if (kw === 'import') {
      if (masked[p] === '.') continue
      if (masked[p] === '(') {
        const before = masked.slice(Math.max(0, start - 20), start)
        if (/\btypeof\s*$/.test(before)) continue
        const argStart = skipWsAndComments(p + 1)
        const lit = stringLiteralAt.get(argStart)
        if (lit) results.push({ specifier: lit.value, symbols: [] })
        continue
      }
      if (!isStmtStart(start)) continue

      const directLit = stringLiteralAt.get(p)
      if (directLit) {
        results.push({ specifier: directLit.value, symbols: [] })
        continue
      }

      if (masked.slice(p, p + 4) === 'type' && (p + 4 >= n || !/[\w$]/.test(masked[p + 4]))) {
        const afterType = skipWsAndComments(p + 4)
        if (
          masked.slice(afterType, afterType + 4) !== 'from' ||
          /[\w$]/.test(masked[afterType + 4] ?? '')
        ) {
          continue
        }
      }
    } else {
      if (!isStmtStart(start)) continue
      if (masked[p] !== '{' && masked[p] !== '*') continue
    }

    let brace = 0
    let fromQuoteIdx = -1
    let clauseEnd = -1
    for (let i = p; i < n; i += 1) {
      if (stringLiteralAt.has(i)) {
        i = stringLiteralAt.get(i).end - 1
        continue
      }
      const ch = masked[i]
      if (ch === '{') {
        brace += 1
      } else if (ch === '}') {
        brace = Math.max(0, brace - 1)
        if (brace === 0) {
          const afterBrace = skipWsAndComments(i + 1)
          if (
            masked.slice(afterBrace, afterBrace + 4) === 'from' &&
            !/[\w$]/.test(masked[afterBrace + 4] ?? '')
          ) {
            const q = skipWsAndComments(afterBrace + 4)
            if (stringLiteralAt.has(q)) {
              clauseEnd = afterBrace
              fromQuoteIdx = q
            }
          }
          break
        }
      } else if (ch === ';' && brace === 0) {
        break
      } else if (brace === 0 && ch === 'f' && masked.slice(i, i + 4) === 'from') {
        const beforeF = i === 0 ? '' : masked[i - 1]
        const afterM = i + 4 >= n ? '' : masked[i + 4]
        if (!/[\w$]/.test(beforeF) && !/[\w$]/.test(afterM)) {
          const q = skipWsAndComments(i + 4)
          if (stringLiteralAt.has(q)) {
            clauseEnd = i
            fromQuoteIdx = q
            break
          }
        }
      }
      if (i - p > 4000) break
    }

    if (fromQuoteIdx === -1) continue
    const spec = stringLiteralAt.get(fromQuoteIdx).value
    const clause = masked.slice(p, clauseEnd).trim()
    const symbols = []

    const braceStart = clause.indexOf('{')
    const braceEnd = clause.lastIndexOf('}')
    const outside =
      braceStart === -1 ? clause : `${clause.slice(0, braceStart)} ${clause.slice(braceEnd + 1)}`
    for (const part of outside.split(',')) {
      const t = part.trim()
      if (!t) continue
      const starAs = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(t)
      if (starAs) {
        symbols.push(starAs[1])
        continue
      }
      if (t === '*') {
        symbols.push('*')
        continue
      }
      if (/^[A-Za-z_$][\w$]*$/.test(t)) symbols.push(t)
    }

    if (braceStart !== -1 && braceEnd > braceStart) {
      const inner = clause.slice(braceStart + 1, braceEnd)
      for (const rawItem of inner.split(',')) {
        const item = rawItem.trim()
        if (!item || /^type\s+(?!as\b)/.test(item)) continue
        const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(item)
        if (asMatch) {
          symbols.push(asMatch[1] === 'default' ? asMatch[2] : asMatch[1])
        } else if (/^[A-Za-z_$][\w$]*$/.test(item)) {
          symbols.push(item)
        }
      }
    }

    if (symbols.length === 0) continue
    results.push({ specifier: spec, symbols })
  }
  return results
}

function extractPythonImports(src) {
  const results = []
  const cleaned = src.replace(/#[^\n]*/g, '')
  const fromRe = /^\s*from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z_][A-Za-z0-9_.]*)\s+import\s+([^\n]+)/gm
  let m
  while ((m = fromRe.exec(cleaned)) !== null) {
    const mod = m[1].trim()
    const syms = m[2]
      .replace(/[()\\]/g, '')
      .split(',')
      .map((s) =>
        s
          .trim()
          .split(/\s+as\s+/)[0]
          .trim(),
      )
      .filter((s) => s && s !== '*')
    results.push({ lang: 'py', specifier: mod, symbols: syms })
  }
  const impRe = /^\s*import\s+([A-Za-z_][A-Za-z0-9_.,\s]+)/gm
  while ((m = impRe.exec(cleaned)) !== null) {
    for (const part of m[1].split(',')) {
      const mod = part
        .trim()
        .split(/\s+as\s+/)[0]
        .trim()
      if (mod) results.push({ lang: 'py', specifier: mod, symbols: [] })
    }
  }
  return results
}

function extractGoImports(src) {
  const results = []
  const cleaned = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const blockRe = /\bimport\s*\(([\s\S]*?)\)/g
  let m
  while ((m = blockRe.exec(cleaned)) !== null) {
    const strRe = /"([^"]+)"/g
    let sm
    while ((sm = strRe.exec(m[1])) !== null) {
      results.push({ lang: 'go', specifier: sm[1], symbols: [] })
    }
  }
  const singleRe = /\bimport\s+(?:[A-Za-z_][\w]*\s+)?"([^"]+)"/g
  while ((m = singleRe.exec(cleaned)) !== null) {
    results.push({ lang: 'go', specifier: m[1], symbols: [] })
  }
  return results
}

function extractRustImports(src) {
  const results = []
  const cleaned = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const useRe = /^\s*(?:pub\s+)?use\s+([^;]+);/gm
  let m
  while ((m = useRe.exec(cleaned)) !== null) {
    const stmt = m[1].trim()
    const segs = stmt.split('::').map((s) => s.trim())
    const targetSeg =
      segs[0] === 'crate' || segs[0] === 'self' || segs[0] === 'super' ? segs[1] : segs[0]
    if (!targetSeg) continue
    const last = segs[segs.length - 1]
    const syms = last.startsWith('{')
      ? last
          .slice(1, -1)
          .split(',')
          .map((s) =>
            s
              .trim()
              .split(/\s+as\s+/)[0]
              .trim(),
          )
          .filter(Boolean)
      : [last]
    results.push({ lang: 'rs', specifier: targetSeg, fullPath: stmt, symbols: syms })
  }
  const externRe = /^\s*extern\s+crate\s+([A-Za-z_][\w]*)/gm
  while ((m = externRe.exec(cleaned)) !== null) {
    results.push({ lang: 'rs', specifier: m[1], symbols: [] })
  }
  return results
}

function extractCSharpImports(src) {
  const results = []
  const cleaned = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const usingRe = /^\s*(?:global\s+)?using\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/gm
  let m
  while ((m = usingRe.exec(cleaned)) !== null) {
    results.push({ lang: 'cs', specifier: m[1], symbols: [] })
  }
  return results
}

function extractGdScriptImports(src) {
  const results = []
  const cleaned = src.replace(/#[^\n]*/g, '')
  const resRe = /\b(?:preload|load)\s*\(\s*["']([^"']+)["']\s*\)/g
  let m
  while ((m = resRe.exec(cleaned)) !== null) {
    results.push({ lang: 'gd', specifier: m[1], symbols: [] })
  }
  const extRe = /^\s*extends\s+["']([^"']+)["']/gm
  while ((m = extRe.exec(cleaned)) !== null) {
    results.push({ lang: 'gd', specifier: m[1], symbols: [] })
  }
  return results
}

function readGoModuleName(root) {
  const goModPath = join(root, 'go.mod')
  if (!existsSync(goModPath)) return null
  const m = /^\s*module\s+(\S+)/m.exec(readFileSync(goModPath, 'utf8'))
  return m ? m[1] : null
}

function resolveFileOnDisk(absBase) {
  const tryExt = (base) => {
    for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.gd', '.cs', '.rs']) {
      if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext
    }
    return null
  }
  if (existsSync(absBase)) {
    const st = statSync(absBase)
    if (st.isFile()) return absBase
    if (st.isDirectory()) {
      const idx = tryExt(join(absBase, 'index')) ?? tryExt(join(absBase, '__init__'))
      if (idx) return idx
    }
  }
  const direct = tryExt(absBase)
  if (direct) return direct
  if (absBase.endsWith('.js')) {
    const tsMapped = tryExt(absBase.slice(0, -3))
    if (tsMapped) return tsMapped
  }
  return absBase
}

function createTargetResolver(root, keptUnits) {
  const goModule = readGoModuleName(root)
  const unitsList = [...keptUnits.values()]

  const byPkgName = new Map()
  const byDirNorm = new Map()
  const bySimpleName = new Map()

  for (const u of unitsList) {
    if (u.packageName) byPkgName.set(u.packageName, u)
    byDirNorm.set(u.relDir.toLowerCase(), u)
    const normName = u.name.toLowerCase().replace(/-/g, '_')
    if (!bySimpleName.has(normName)) bySimpleName.set(normName, u)
    else bySimpleName.set(normName, null) // ambiguous simple name
  }

  const findUnitForAbsPath = (absPath) => {
    const rel = toPosix(relative(root, absPath))
    let best = null
    for (const u of unitsList) {
      if (u.singleFile) {
        if (rel === u.relDir) return { unit: u, targetFile: basename(u.singleFile) }
        continue
      }
      if (rel === u.relDir || rel.startsWith(u.relDir + '/')) {
        if (!best || u.relDir.length > best.relDir.length) best = u
      }
    }
    if (!best) return null
    const targetFile = toPosix(relative(best.absDir, absPath)) || 'index'
    return { unit: best, targetFile }
  }

  return (imp, fromFile, fromUnit) => {
    const spec = imp.specifier

    // GDScript res://
    if (imp.lang === 'gd') {
      if (spec.startsWith('res://')) {
        const absCandidate = resolve(root, spec.slice('res://'.length))
        const hit = findUnitForAbsPath(absCandidate)
        if (hit && hit.unit.key !== fromUnit.key) {
          return { key: hit.unit.key, targetFile: hit.targetFile }
        }
      } else if (spec.startsWith('.')) {
        const absCandidate = resolve(dirname(fromFile), spec)
        const hit = findUnitForAbsPath(absCandidate)
        if (hit && hit.unit.key !== fromUnit.key) {
          return { key: hit.unit.key, targetFile: hit.targetFile }
        }
      }
      return null
    }

    // Go module path
    if (imp.lang === 'go') {
      if (goModule && spec.startsWith(goModule + '/')) {
        const relSub = spec.slice(goModule.length + 1).toLowerCase()
        const hit = findUnitForAbsPath(resolve(root, relSub))
        if (hit && hit.unit.key !== fromUnit.key) {
          return { key: hit.unit.key, targetFile: hit.targetFile }
        }
      }
      return null
    }

    // Python imports
    if (imp.lang === 'py') {
      if (spec.startsWith('.')) {
        const dots = spec.match(/^\.+/)?.[0].length ?? 1
        let base = dirname(fromFile)
        for (let d = 1; d < dots; d += 1) base = dirname(base)
        const modPart = spec.slice(dots).replace(/\./g, '/')
        const absCandidate = resolveFileOnDisk(join(base, modPart))
        const hit = findUnitForAbsPath(absCandidate)
        if (hit && hit.unit.key !== fromUnit.key) {
          return { key: hit.unit.key, targetFile: hit.targetFile }
        }
        return null
      }
      const parts = spec.split('.')
      for (let len = parts.length; len >= 1; len -= 1) {
        const prefix = parts.slice(0, len).join('/').toLowerCase()
        const u = byDirNorm.get(prefix) ?? byDirNorm.get(`src/${prefix}`)
        if (u && u.key !== fromUnit.key) {
          const rest = parts.slice(len).join('/')
          return { key: u.key, targetFile: rest ? `${rest}.py` : '__init__.py' }
        }
      }
      const simple = bySimpleName.get(parts[0].toLowerCase())
      if (simple && simple.key !== fromUnit.key) {
        return { key: simple.key, targetFile: parts.slice(1).join('/') || '__init__.py' }
      }
      return null
    }

    // Rust imports
    if (imp.lang === 'rs') {
      const norm = spec.toLowerCase().replace(/-/g, '_')
      const simple = bySimpleName.get(norm)
      if (simple && simple.key !== fromUnit.key) {
        return { key: simple.key, targetFile: 'lib.rs' }
      }
      return null
    }

    // C# using
    if (imp.lang === 'cs') {
      const segs = spec.split('.')
      for (let i = segs.length - 1; i >= 0; i -= 1) {
        const u = bySimpleName.get(segs[i].toLowerCase())
        if (u && u.key !== fromUnit.key) {
          return { key: u.key, targetFile: `${segs[i]}.cs` }
        }
      }
      return null
    }

    // JS/TS imports
    if (spec.startsWith('.')) {
      const absResolved = resolveFileOnDisk(resolve(dirname(fromFile), spec))
      const hit = findUnitForAbsPath(absResolved)
      if (hit && hit.unit.key !== fromUnit.key) {
        return { key: hit.unit.key, targetFile: hit.targetFile }
      }
      return null
    }

    if (spec.startsWith('@/') || spec.startsWith('~/')) {
      const sub = spec.slice(2)
      const fromRel = toPosix(relative(root, fromFile))
      const srcIdx = fromRel.indexOf('/src/')
      const srcRoot =
        srcIdx !== -1 ? resolve(root, fromRel.slice(0, srcIdx + 4)) : resolve(root, 'src')
      const absResolved = resolveFileOnDisk(join(srcRoot, sub))
      const hit = findUnitForAbsPath(absResolved)
      if (hit && hit.unit.key !== fromUnit.key) {
        return { key: hit.unit.key, targetFile: hit.targetFile }
      }
      return null
    }

    // Match package.json `name` (exact or scoped subpath)
    for (const [pkgName, unit] of byPkgName.entries()) {
      if (unit.key === fromUnit.key) continue
      if (spec === pkgName || spec.startsWith(pkgName + '/')) {
        const sub = spec.slice(pkgName.length).replace(/^\/+/, '')
        if (!sub) return { key: unit.key, targetFile: 'index' }
        const inSrc = resolveFileOnDisk(join(unit.absDir, 'src', sub))
        if (existsSync(inSrc) && statSync(inSrc).isFile()) {
          return { key: unit.key, targetFile: toPosix(relative(unit.absDir, inSrc)) }
        }
        return { key: unit.key, targetFile: sub }
      }
    }

    return null
  }
}

function extractFileImports(filePath) {
  const dot = filePath.lastIndexOf('.')
  const ext = dot === -1 ? '' : filePath.slice(dot).toLowerCase()
  const src = readFileSync(filePath, 'utf8')
  if (JS_EXTS.has(ext)) return extractJsRuntimeImports(src)
  if (ext === '.py') return extractPythonImports(src)
  if (ext === '.go') return extractGoImports(src)
  if (ext === '.rs') return extractRustImports(src)
  if (ext === '.cs') return extractCSharpImports(src)
  if (ext === '.gd') return extractGdScriptImports(src)
  return []
}

function formatEdgeLabel(entries) {
  const symCounts = new Map()
  const fileCounts = new Map()
  for (const e of entries) {
    fileCounts.set(e.targetFile, (fileCounts.get(e.targetFile) ?? 0) + 1)
    for (const sym of e.symbols) {
      if (sym === '*') continue
      symCounts.set(sym, (symCounts.get(sym) ?? 0) + 1)
    }
  }

  const rankedSyms = [...symCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )
  if (rankedSyms.length > 0) {
    const primary = rankedSyms[0][0]
    if (rankedSyms.length === 1) return truncate(primary, MODULE_EDGE_LABEL_MAX)
    const suffix = ` +${rankedSyms.length - 1}`
    const headMax = Math.max(8, MODULE_EDGE_LABEL_MAX - suffix.length)
    return `${truncate(primary, headMax)}${suffix}`
  }

  const rankedFiles = [...fileCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )
  const primaryFile = rankedFiles[0]?.[0].split('/').pop() ?? ''
  if (!primaryFile) return ''
  if (rankedFiles.length === 1) return truncate(primaryFile, MODULE_EDGE_LABEL_MAX)
  const suffix = ` +${rankedFiles.length - 1}`
  const headMax = Math.max(8, MODULE_EDGE_LABEL_MAX - suffix.length)
  return `${truncate(primaryFile, headMax)}${suffix}`
}

function formatEdgeDescription(entries) {
  const sorted = [...entries].sort(
    (a, b) => a.fromFile.localeCompare(b.fromFile) || a.targetFile.localeCompare(b.targetFile),
  )
  const header = `**Imports (${sorted.length}):**`
  const lines = [header]
  const footerReserve = 24
  let usedLen = header.length

  for (let i = 0; i < sorted.length; i += 1) {
    const e = sorted[i]
    let symPart = ''
    if (e.symbols.length > 0) {
      const shown = e.symbols.slice(0, 5).map((s) => `\`${s}\``)
      if (e.symbols.length > 5) shown.push(`+${e.symbols.length - 5}`)
      symPart = ` (${shown.join(', ')})`
    }
    const line = `- \`${e.fromFile}\` → \`${e.targetFile}\`${symPart}`
    const nextLen = usedLen + 1 + line.length
    const hasMoreAfter = i < sorted.length - 1
    if (nextLen + (hasMoreAfter ? footerReserve : 0) > MODULE_EDGE_DESC_MAX) {
      lines.push(`- … and ${sorted.length - i} more`)
      break
    }
    lines.push(line)
    usedLen = nextLen
  }

  return truncate(lines.join('\n'), LIMITS.descriptionMax)
}

export function buildModulesDiagram(opts, config = {}) {
  const root = resolve(opts.root)
  let layers = discoverUnits(root, config)

  const filterSet = new Set(opts.modules ?? [])
  if (filterSet.size > 0) {
    layers = layers
      .map((l) => ({
        ...l,
        units: l.units.filter(
          (u) =>
            filterSet.has(u.name.toLowerCase()) ||
            filterSet.has(u.relDir.toLowerCase()) ||
            filterSet.has(l.id.toLowerCase()),
        ),
      }))
      .filter((l) => l.units.length > 0)
  }

  const totalUnits = layers.reduce((acc, l) => acc + l.units.length, 0)
  if (totalUnits === 0) {
    throw new Error(
      filterSet.size > 0
        ? `No modules matched --module ${opts.modules.join(',')}`
        : `No source modules found under ${toPosix(root)}`,
    )
  }

  const totalLimit = Math.min(opts.maxBlocks ?? LIMITS.total, LIMITS.total)
  const perDiagramLimit = Math.min(totalLimit, LIMITS.perDiagram)
  const keptUnits = new Map()
  let budget = totalLimit

  const makeUnitBlock = (u) => ({
    source: {
      path: truncate(u.relDir, LIMITS.sourcePathMax),
      name: truncate(u.key, LIMITS.sourceNameMax),
    },
    title: truncate(u.name, LIMITS.titleMax),
    ...(u.description ? { description: u.description } : {}),
  })

  const buildGroupedBySubsystems = (units, containerPath) => {
    const subsystemMap = new Map()
    for (const s of config.subsystems) {
      for (const m of s.modules) subsystemMap.set(m.toLowerCase(), s)
    }
    const buckets = new Map()
    for (const s of config.subsystems) buckets.set(s.id, { meta: s, units: [] })
    const otherMeta = { id: 'other', title: 'Other', description: 'Other modules' }
    buckets.set('other', { meta: otherMeta, units: [] })

    for (const u of units) {
      const sub =
        subsystemMap.get(u.name.toLowerCase()) ??
        subsystemMap.get(u.relDir.toLowerCase()) ??
        otherMeta
      buckets.get(sub.id).units.push(u)
    }

    const groups = []
    for (const { meta, units: subUnits } of buckets.values()) {
      if (subUnits.length === 0) continue
      if (groups.length >= perDiagramLimit || budget < 2) break
      const maxHere = Math.min(perDiagramLimit, budget - 1)
      const subChildren = []
      for (const u of subUnits) {
        if (subChildren.length >= maxHere) break
        keptUnits.set(u.key, u)
        subChildren.push(makeUnitBlock(u))
      }
      if (subChildren.length === 0) continue
      groups.push({
        source: {
          path: truncate(containerPath, LIMITS.sourcePathMax),
          name: truncate(`subsystem:${meta.id}`, LIMITS.sourceNameMax),
        },
        title: truncate(meta.title, LIMITS.titleMax),
        description: truncate(
          meta.description
            ? `${meta.description} (${subChildren.length} modules)`
            : `${subChildren.length} modules`,
          LIMITS.descriptionMax,
        ),
        children: subChildren,
      })
      budget -= 1 + subChildren.length
    }
    return groups
  }

  let blocks = []
  const hasSubsystems = Array.isArray(config.subsystems) && config.subsystems.length > 0

  if (layers.length === 1) {
    const onlyLayer = layers[0]
    if (hasSubsystems) {
      blocks = buildGroupedBySubsystems(onlyLayer.units, onlyLayer.relPath)
    } else {
      for (const u of onlyLayer.units) {
        if (blocks.length >= perDiagramLimit || budget < 1) break
        keptUnits.set(u.key, u)
        blocks.push(makeUnitBlock(u))
        budget -= 1
      }
    }
  } else {
    for (const layer of layers) {
      if (blocks.length >= perDiagramLimit || budget < 2) break
      if (hasSubsystems && layer.units.length > 1) {
        const remBefore = budget
        budget -= 1 // reserve 1 for layer block
        const subGroups = buildGroupedBySubsystems(layer.units, layer.relPath)
        if (subGroups.length === 0) {
          budget = remBefore
          continue
        }
        blocks.push({
          source: {
            path: truncate(layer.relPath, LIMITS.sourcePathMax),
            name: truncate(`layer:${layer.id}`, LIMITS.sourceNameMax),
          },
          title: truncate(layer.title, LIMITS.titleMax),
          description: truncate(layer.desc, LIMITS.descriptionMax),
          children: subGroups,
        })
        continue
      }

      const maxChildrenHere = Math.min(perDiagramLimit, budget - 1)
      const children = []
      for (const u of layer.units) {
        if (children.length >= maxChildrenHere) break
        keptUnits.set(u.key, u)
        children.push(makeUnitBlock(u))
      }
      if (children.length === 0) continue

      blocks.push({
        source: {
          path: truncate(layer.relPath, LIMITS.sourcePathMax),
          name: truncate(`layer:${layer.id}`, LIMITS.sourceNameMax),
        },
        title: truncate(layer.title, LIMITS.titleMax),
        description: truncate(layer.desc, LIMITS.descriptionMax),
        children,
      })
      budget -= 1 + children.length
    }
  }

  // Extract cross-module imports
  const resolveTarget = createTargetResolver(root, keptUnits)
  const edgeDetails = new Map()

  for (const u of keptUnits.values()) {
    for (const file of u.files) {
      const fromFileRel = u.singleFile
        ? basename(file)
        : toPosix(relative(u.absDir, file)) || basename(file)
      const imports = extractFileImports(file)
      for (const imp of imports) {
        const target = resolveTarget(imp, file, u)
        if (!target || target.key === u.key || !keptUnits.has(target.key)) continue

        const edgeKey = `${u.key}=>${target.key}`
        let filePairs = edgeDetails.get(edgeKey)
        if (!filePairs) {
          filePairs = new Map()
          edgeDetails.set(edgeKey, filePairs)
        }
        const pairKey = `${fromFileRel}=>${target.targetFile}`
        let pairEntry = filePairs.get(pairKey)
        if (!pairEntry) {
          pairEntry = { fromFile: fromFileRel, targetFile: target.targetFile, symbols: new Set() }
          filePairs.set(pairKey, pairEntry)
        }
        for (const sym of imp.symbols) {
          pairEntry.symbols.add(sym)
        }
      }
    }
  }

  const rawEdges = [...edgeDetails.entries()].map(([edgeKey, filePairs]) => {
    const [fromKey, toKey] = edgeKey.split('=>')
    const entries = [...filePairs.values()].map((e) => ({
      fromFile: e.fromFile,
      targetFile: e.targetFile,
      symbols: [...e.symbols],
    }))
    return { fromKey, toKey, entries, count: entries.length }
  })
  rawEdges.sort(
    (a, b) =>
      b.count - a.count || a.fromKey.localeCompare(b.fromKey) || a.toKey.localeCompare(b.toKey),
  )

  const links = rawEdges.slice(0, LIMITS.links).map(({ fromKey, toKey, entries }) => {
    const fromUnit = keptUnits.get(fromKey)
    const toUnit = keptUnits.get(toKey)
    const label = formatEdgeLabel(entries)
    const description = formatEdgeDescription(entries)
    return {
      from: {
        path: truncate(fromUnit.relDir, LIMITS.sourcePathMax),
        name: truncate(fromUnit.key, LIMITS.sourceNameMax),
      },
      to: {
        path: truncate(toUnit.relDir, LIMITS.sourcePathMax),
        name: truncate(toUnit.key, LIMITS.sourceNameMax),
      },
      ...(label ? { label: truncate(label, LIMITS.linkLabelMax) } : {}),
      ...(description ? { description } : {}),
    }
  })

  const defaultName = config.name ?? 'Architecture Map'
  return {
    ...(opts.diagramId !== undefined ? { diagramId: opts.diagramId } : {}),
    ...(opts.name !== undefined
      ? { name: truncate(opts.name, LIMITS.diagramNameMax) }
      : opts.diagramId === undefined
        ? { name: truncate(defaultName, LIMITS.diagramNameMax) }
        : {}),
    blocks,
    ...(links.length > 0 ? { links } : {}),
    ...(opts.dryRun ? { dryRun: true } : {}),
  }
}
