// Structural check of the bundle patch: parse it with the same YAML library DSH
// uses, then compare our Creator-mode override with the shipped declaration.
// Run with plain node; `yaml` resolves from the DSH installation.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const installDir = process.env.DSH_INSTALL_DIR
const packagesDir = join(installDir, '..')
const modulesDir = join(packagesDir, '..')
const require = createRequire(join(modulesDir, 'noop.js'))
const YAML = require('yaml')

const repo = process.argv[2]
const shippedPath = join(packagesDir, 'dsh-web-app/presets/cordis.patch.yml')

const jsTag = { tag: '!!js', resolve: (value) => ({ __js: value }) }
const options = { customTags: [jsTag] }

const shipped = YAML.parse(readFileSync(shippedPath, 'utf8'), options)
const ours = YAML.parse(readFileSync(join(repo, 'cordis.patch.yml'), 'utf8'), options)

const shippedRow = shipped[0].insert.find((row) => row.id === 'preset-cordis')
const oursRow = ours.find((row) => row.id === 'preset-cordis')
const inserted = ours.flatMap((row) => (Array.isArray(row?.insert) ? row.insert : []))

const problems = []
if (shippedRow === undefined) problems.push('shipped patch has no preset-cordis row')
if (oursRow === undefined) problems.push('our patch has no preset-cordis override')

// The bundle must mount only inside a preset. A Host-level insert row loads in
// every session whatever its preset, so it is a scope leak even when the row
// registers nothing today — `index.js` is then loaded everywhere and any later
// change to it silently reaches every mode. Identity does not need a Host row:
// the host recognises an installed bundle by `dsh.bundle.patch` in package.json.
if (inserted.length > 0) {
  problems.push(`Host-level insert rows mount in every preset: ${inserted.map((row) => row.id ?? '(no id)').join(', ')}`)
}

if (shippedRow && oursRow) {
  if (oursRow.config.id !== shippedRow.config.id) problems.push('preset id differs')
  if (oursRow.config.order !== shippedRow.config.order) problems.push('preset order differs')
  const shippedIds = shippedRow.config.plugins.map((row) => row.id)
  const ourIds = oursRow.config.plugins.map((row) => row.id)
  const added = ourIds.filter((id) => !shippedIds.includes(id))
  const lost = shippedIds.filter((id) => !ourIds.includes(id))
  if (lost.length > 0) problems.push(`dropped shipped rows: ${lost.join(', ')}`)
  if (added.join(',') !== 'creator-tools,creator-skills') {
    problems.push(`unexpected added rows: ${added.join(', ') || '(none)'}`)
  }
  // Order of the shipped rows must be preserved.
  const keptOrder = ourIds.filter((id) => shippedIds.includes(id))
  if (keptOrder.join(',') !== shippedIds.join(',')) problems.push('shipped row order changed')
  console.log(`shipped plugins: ${shippedIds.length}`)
  console.log(`our plugins:     ${ourIds.length}`)
  console.log(`added:           ${added.join(', ')}`)
  console.log(`host rows:       ${inserted.length === 0 ? 'none' : inserted.map((row) => row.id ?? '(no id)').join(', ')}`)

  // The deep plan-mode section must survive byte-for-byte.
  const shippedSection = shippedRow.config.plugins.find((row) => row.id === 'planning')
    ?.config?.[0]?.config?.section
  const ourSection = oursRow.config.plugins.find((row) => row.id === 'planning')
    ?.config?.[0]?.config?.section
  if (shippedSection !== ourSection) problems.push('plan-mode section text differs from the shipped one')
  else console.log('plan-mode section: identical')
}

console.log(problems.length === 0 ? 'PATCH OK' : `PROBLEMS:\n- ${problems.join('\n- ')}`)

// --- the generated preset-scoped patch -------------------------------------
//
// The template can produce a preset-scoped bundle: it restates this very block
// and appends its own rows inside the preset. That output is generated, not
// hand-written, so it needs a check of its own — a wrong indent there is a patch
// that installs and mounts nothing, and nothing else in the suite parses YAML.

const { mkdtempSync, rmSync } = await import('node:fs')
const { tmpdir } = await import('node:os')
const { scaffold } = await import('../lib/scaffold.js')

const generated = mkdtempSync(`${tmpdir()}\\patch-`)
const generatedProblems = []
try {
  await scaffold({
    dest: `${generated}\\plugin`,
    packageName: '@example/preset-scope',
    title: 'Preset scope',
    description: 'A fixture generated to check the preset-scoped patch output.',
    scope: 'preset',
    withSkill: true,
  })
  const text = readFileSync(`${generated}\\plugin\\cordis.patch.yml`, 'utf8')
  const rows = YAML.parse(text, options)
  const inserted = rows.flatMap((row) => (Array.isArray(row?.insert) ? row.insert : []))
  const override = rows.find((row) => row.id === 'preset-cordis')
  if (!Array.isArray(rows) || rows.length !== 1) generatedProblems.push(`expected exactly one top-level row, got ${rows?.length}`)
  if (inserted.length > 0) generatedProblems.push(`generated patch inserts at Host level: ${inserted.map((row) => row.id).join(', ')}`)
  if (override === undefined) generatedProblems.push('generated patch has no preset-cordis override')
  if (override !== undefined && shippedRow !== undefined) {
    const shippedIds = shippedRow.config.plugins.map((row) => row.id)
    const generatedIds = override.config.plugins.map((row) => row.id)
    const lost = shippedIds.filter((id) => !generatedIds.includes(id))
    const added = generatedIds.filter((id) => !shippedIds.includes(id))
    if (lost.length > 0) generatedProblems.push(`generated patch dropped shipped rows: ${lost.join(', ')}`)
    if (added.join(',') !== 'preset-scope-tools,preset-scope-skills') {
      generatedProblems.push(`generated patch added ${added.join(', ') || '(none)'}, expected the bundle's own two rows`)
    }
    const persona = override.config.plugins.find((row) => row.id === 'persona')?.config?.prefix
    if (!String(persona ?? '').includes('{{model}}')) {
      generatedProblems.push('the shipped persona token {{model}} did not survive generation')
    }
  }
  console.log(generatedProblems.length === 0
    ? 'GENERATED PRESET PATCH OK'
    : `GENERATED PRESET PATCH PROBLEMS:\n- ${generatedProblems.join('\n- ')}`)
} finally {
  rmSync(generated, { recursive: true, force: true })
}

if (problems.length > 0 || generatedProblems.length > 0) process.exitCode = 1
