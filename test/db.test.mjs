import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../src/constants.mjs'
import { buildDbDiagram } from '../src/mode-db.mjs'
import { countStats, validatePayload } from '../src/utils.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DB_FIXTURES = join(__dirname, 'fixtures', 'db-schemas')

test('db mode parses Drizzle, Prisma, and SQL schemas with PK/FK rows and valid links', () => {
  const payload = buildDbDiagram({ root: DB_FIXTURES, modules: [] })

  assert.equal(payload.setKey, 'db-tables')
  const check = validatePayload(payload)
  assert.equal(check.valid, true, check.errors.join('; '))

  const stats = countStats(payload)
  assert.ok(stats.totalBlocks <= LIMITS.total)
  assert.ok(stats.links <= LIMITS.links)

  const byName = new Map(payload.blocks.map((b) => [b.title, b]))
  for (const expected of [
    'users',
    'orders',
    'order_members',
    'organizations',
    'projects',
    'accounts',
    'invoices',
    'invoice_items',
  ]) {
    assert.ok(byName.has(expected), `Expected table block "${expected}"`)
    assert.equal(byName.get(expected).typeKey, 'db-table')
  }

  // Composite PK in Drizzle order_members
  const orderMembersRows = byName.get('order_members').rows
  assert.equal(orderMembersRows.find((r) => r.text === 'order_id')?.mark, 'PK')
  assert.equal(orderMembersRows.find((r) => r.text === 'user_id')?.mark, 'PK')

  // Prisma mapped column & FK
  const projectRows = byName.get('projects').rows
  assert.equal(projectRows.find((r) => r.text === 'org_id')?.mark, 'FK')

  // SQL ALTER TABLE FK + inline REFERENCES
  const linkPairs = new Set(
    (payload.links ?? []).map(
      (l) => `${l.from.name}.${l.fromRow.text}->${l.to.name}.${l.toRow.text}`,
    ),
  )
  assert.ok(linkPairs.has('orders.user_id->users.id'), 'Drizzle orders -> users FK expected')
  assert.ok(
    linkPairs.has('projects.org_id->organizations.id'),
    'Prisma projects -> organizations FK expected',
  )
  assert.ok(
    linkPairs.has('invoices.account_id->accounts.id'),
    'SQL invoices -> accounts FK expected',
  )
  assert.ok(
    linkPairs.has('invoice_items.invoice_id->invoices.id'),
    'SQL ALTER TABLE invoice_items -> invoices FK expected',
  )
})

test('db mode supports --module filtering and --max-blocks', () => {
  const payload = buildDbDiagram({
    root: DB_FIXTURES,
    modules: ['users', 'orders'],
    maxBlocks: 2,
    diagramId: 42,
    dryRun: true,
  })

  assert.equal(payload.diagramId, 42)
  assert.equal(payload.dryRun, true)
  const check = validatePayload(payload)
  assert.equal(check.valid, true, check.errors.join('; '))
  assert.equal(payload.blocks.length, 2)
  assert.equal(payload.links?.length ?? 0, 1)
})
