import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validatePayload } from '../src/utils.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = join(__dirname, '..')
const CLI_PATH = join(PKG_ROOT, 'bin', 'cli.mjs')
const TS_MONOREPO = join(__dirname, 'fixtures', 'ts-monorepo')
const DB_FIXTURES = join(__dirname, 'fixtures', 'db-schemas')

test('CLI --help prints usage without network calls', () => {
  const out = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' })
  assert.match(out, /linqtab-code-to-diagram/)
  assert.match(out, /--mode <modules\|db>/)
})

test('CLI smoke run with --root, --mode modules, --out, and --dry-run writes valid JSON', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'linqtab-c2d-'))
  try {
    const outFile = join(tmp, 'out', 'modules.json')
    const stdout = execFileSync(
      process.execPath,
      [CLI_PATH, '--root', TS_MONOREPO, '--mode', 'modules', '--out', outFile, '--dry-run'],
      { encoding: 'utf8' },
    )
    assert.match(stdout, /Wrote /)
    const parsed = JSON.parse(readFileSync(outFile, 'utf8'))
    assert.equal(parsed.dryRun, true)
    const check = validatePayload(parsed)
    assert.equal(check.valid, true, check.errors.join('; '))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI smoke run on real package directory with --mode modules --dry-run', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'linqtab-self-'))
  try {
    const outFile = join(tmp, 'self.json')
    execFileSync(
      process.execPath,
      [CLI_PATH, '--root', PKG_ROOT, '--mode', 'modules', '--out', outFile, '--dry-run'],
      { encoding: 'utf8' },
    )
    const parsed = JSON.parse(readFileSync(outFile, 'utf8'))
    assert.equal(parsed.dryRun, true)
    const check = validatePayload(parsed)
    assert.equal(check.valid, true, check.errors.join('; '))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('CLI smoke run with --mode db --out writes valid DB schema JSON', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'linqtab-db-'))
  try {
    const outFile = join(tmp, 'db.json')
    execFileSync(
      process.execPath,
      [CLI_PATH, '--root', DB_FIXTURES, '--mode', 'db', '--out', outFile],
      { encoding: 'utf8' },
    )
    const parsed = JSON.parse(readFileSync(outFile, 'utf8'))
    assert.equal(parsed.setKey, 'db-tables')
    const check = validatePayload(parsed)
    assert.equal(check.valid, true, check.errors.join('; '))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('published example JSON files pass payload validation', () => {
  for (const name of ['modules-architecture.json', 'db-schema.json']) {
    const raw = JSON.parse(readFileSync(join(PKG_ROOT, 'examples', name), 'utf8'))
    const check = validatePayload(raw)
    assert.equal(check.valid, true, `${name}: ${check.errors.join('; ')}`)
  }
})
