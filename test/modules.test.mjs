import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.mjs'
import { LIMITS } from '../src/constants.mjs'
import { buildModulesDiagram } from '../src/mode-modules.mjs'
import { countStats, validatePayload } from '../src/utils.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TS_MONOREPO = join(__dirname, 'fixtures', 'ts-monorepo')
const POLYGLOT = join(__dirname, 'fixtures', 'polyglot-repo')

test('modules mode extracts TS monorepo with .linqtab-diagram.json subsystems and workspace imports', () => {
  const config = loadConfig(TS_MONOREPO)
  const payload = buildModulesDiagram({ root: TS_MONOREPO, modules: [] }, config)

  assert.equal(payload.name, 'Acme Architecture')
  const check = validatePayload(payload)
  assert.equal(check.valid, true, check.errors.join('; '))

  const stats = countStats(payload)
  assert.ok(stats.totalBlocks <= LIMITS.total)
  assert.ok(stats.maxDepth <= LIMITS.depth)
  assert.ok(stats.links >= 3, `Expected >= 3 cross-module links, got ${stats.links}`)

  // Verify type-only import (`UserId` in auth) did NOT produce spurious runtime label or broken link
  const ordersToCore = payload.links.find(
    (l) => l.from.name.endsWith('orders') && l.to.name.endsWith('core'),
  )
  assert.ok(ordersToCore, 'orders -> core link should exist')
  assert.equal(ordersToCore.label, 'assertPositive')

  const ordersToAuth = payload.links.find(
    (l) => l.from.name.endsWith('orders') && l.to.name.endsWith('auth'),
  )
  assert.ok(ordersToAuth, 'orders -> auth link should exist')
  assert.equal(ordersToAuth.label, 'verifyToken')
})

test('modules mode works without config and respects --module and --max-blocks', () => {
  const payload = buildModulesDiagram({
    root: TS_MONOREPO,
    modules: ['auth', 'orders'],
    maxBlocks: 2,
    name: 'Filtered Modules',
  })

  assert.equal(payload.name, 'Filtered Modules')
  const check = validatePayload(payload)
  assert.equal(check.valid, true, check.errors.join('; '))

  const stats = countStats(payload)
  assert.ok(stats.totalBlocks <= 2)
})

test('modules mode extracts Go, Python, Rust, C#, and GDScript imports with valid payload', () => {
  const payload = buildModulesDiagram({ root: POLYGLOT, modules: [], dryRun: true })

  assert.equal(payload.dryRun, true)
  const check = validatePayload(payload)
  assert.equal(check.valid, true, check.errors.join('; '))

  const pairs = new Set((payload.links ?? []).map((l) => `${l.from.name}->${l.to.name}`))
  assert.ok(pairs.has('modules:orders->modules:auth'), 'Go orders -> auth link expected')
  assert.ok(
    pairs.has('modules:billing->modules:notifications'),
    'Python billing -> notifications link expected',
  )
  assert.ok(
    pairs.has('modules:crafting->modules:inventory'),
    'Rust crafting -> inventory link expected',
  )
  assert.ok(pairs.has('modules:combat->modules:gameplay'), 'C# combat -> gameplay link expected')
  assert.ok(pairs.has('modules:hud->modules:inventory'), 'GDScript hud -> inventory link expected')
})
