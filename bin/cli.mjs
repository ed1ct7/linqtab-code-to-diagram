#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.mjs'
import { buildDbDiagram } from '../src/mode-db.mjs'
import { buildModulesDiagram } from '../src/mode-modules.mjs'
import { pushPayload } from '../src/push.mjs'
import { countStats, parsePositiveInt, toPosix, validatePayload } from '../src/utils.mjs'

const PKG_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
const VERSION = JSON.parse(readFileSync(PKG_PATH, 'utf8')).version

const HELP_TEXT = `linqtab-code-to-diagram v${VERSION}
Extract repository architecture or database schemas into Linqtab interactive diagrams.

Usage:
  linqtab-code-to-diagram [options]

Options:
  --root <dir>              Repository root directory (default: current directory)
  --mode <modules|db>       Extraction mode (default: modules)
  --config <path>           Path to .linqtab-diagram.json config
  --name <diagramName>      Diagram name (default: "Architecture Map" or "DB Schema")
  --diagram-id <id>         Existing diagram ID for in-place update
  --module <name[,name]>    Filter by module, package, directory, or table (comma-separated)
  --max-blocks <n>          Max total blocks (respects 100/diagram, 500 total)
  --out <path>              Write diagram JSON payload to file
  --dry-run                 Set dryRun: true in payload (validates without writing on server)
  --push                    Send payload to Linqtab (MCP /api/mcp or Public API /api/public/v1)
  --transport <mcp|public-api>
                            Push transport (auto-detected from LINQTAB_TOKEN / LINQTAB_API_TOKEN)
  --product-id <id>         Project ID for --push (or LINQTAB_PRODUCT_ID)
  -v, --version             Show version
  -h, --help                Show this help

Environment variables for --push:
  LINQTAB_URL               Linqtab base URL (default: https://linqtab.com)
  LINQTAB_TOKEN             Personal MCP token (from Account Settings -> AI agents)
  LINQTAB_API_TOKEN         Public API token (with diagrams:write scope)
  LINQTAB_PRODUCT_ID        Optional default project ID
`

function splitFilter(raw) {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

export function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    mode: 'modules',
    config: undefined,
    name: undefined,
    diagramId: undefined,
    modules: [],
    out: undefined,
    push: false,
    dryRun: false,
    transport: undefined,
    maxBlocks: undefined,
    productId: undefined,
    help: false,
    version: false,
  }

  const takeValue = (i, flag) => {
    const val = argv[i + 1]
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`)
    }
    return val
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true
    } else if (arg === '--root') {
      opts.root = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--root=')) {
      opts.root = arg.slice('--root='.length)
    } else if (arg === '--mode') {
      opts.mode = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length)
    } else if (arg === '--config') {
      opts.config = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--config=')) {
      opts.config = arg.slice('--config='.length)
    } else if (arg === '--name') {
      opts.name = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--name=')) {
      opts.name = arg.slice('--name='.length)
    } else if (arg === '--diagram-id') {
      opts.diagramId = parsePositiveInt(takeValue(i, arg), '--diagram-id')
      i += 1
    } else if (arg.startsWith('--diagram-id=')) {
      opts.diagramId = parsePositiveInt(arg.slice('--diagram-id='.length), '--diagram-id')
    } else if (arg === '--module') {
      opts.modules.push(...splitFilter(takeValue(i, arg)))
      i += 1
    } else if (arg.startsWith('--module=')) {
      opts.modules.push(...splitFilter(arg.slice('--module='.length)))
    } else if (arg === '--out') {
      opts.out = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length)
    } else if (arg === '--push') {
      opts.push = true
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--transport') {
      opts.transport = takeValue(i, arg)
      i += 1
    } else if (arg.startsWith('--transport=')) {
      opts.transport = arg.slice('--transport='.length)
    } else if (arg === '--max-blocks') {
      opts.maxBlocks = parsePositiveInt(takeValue(i, arg), '--max-blocks')
      i += 1
    } else if (arg.startsWith('--max-blocks=')) {
      opts.maxBlocks = parsePositiveInt(arg.slice('--max-blocks='.length), '--max-blocks')
    } else if (arg === '--product-id') {
      opts.productId = parsePositiveInt(takeValue(i, arg), '--product-id')
      i += 1
    } else if (arg.startsWith('--product-id=')) {
      opts.productId = parsePositiveInt(arg.slice('--product-id='.length), '--product-id')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  if (opts.mode !== 'db' && opts.mode !== 'modules') {
    throw new Error(`Invalid --mode "${opts.mode}" (expected "modules" or "db")`)
  }
  if (opts.transport !== undefined && opts.transport !== 'mcp' && opts.transport !== 'public-api') {
    throw new Error(`Invalid --transport "${opts.transport}" (expected "mcp" or "public-api")`)
  }
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.version) {
    console.log(VERSION)
    return
  }
  if (opts.help) {
    console.log(HELP_TEXT)
    return
  }

  const absRoot = resolve(process.cwd(), opts.root)
  if (!existsSync(absRoot) || !statSync(absRoot).isDirectory()) {
    throw new Error(`Root directory does not exist: ${toPosix(absRoot)}`)
  }
  opts.root = absRoot

  const config = loadConfig(absRoot, opts.config)
  const payload =
    opts.mode === 'db' ? buildDbDiagram(opts, config) : buildModulesDiagram(opts, config)

  const check = validatePayload(payload)
  if (!check.valid) {
    throw new Error(`Generated payload failed validation:\n- ${check.errors.join('\n- ')}`)
  }

  const stats = countStats(payload)

  if (opts.out) {
    const outPath = resolve(process.cwd(), opts.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    console.log(
      `Wrote ${toPosix(outPath)} (${opts.mode}: ${stats.topBlocks} top-level, ${stats.totalBlocks} total blocks, depth ${stats.maxDepth}, ${stats.totalRows} rows, ${stats.links} links)`,
    )
  }

  if (opts.push) {
    const res = await pushPayload(payload, opts)
    console.log(JSON.stringify(res, null, 2))
  } else if (!opts.out) {
    console.log(
      `Summary (${opts.mode}): ${stats.topBlocks} top-level blocks, ${stats.totalBlocks} total blocks, depth ${stats.maxDepth}, ${stats.totalRows} rows, ${stats.links} links` +
        (opts.dryRun ? ' [dryRun]' : ''),
    )
    console.log(
      'Hint: pass --out <path> to save JSON, or --push with LINQTAB_TOKEN (MCP) / LINQTAB_API_TOKEN (Public API) to upload.',
    )
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
