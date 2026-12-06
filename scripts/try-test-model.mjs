// The global test model: capture it out of a configured sandbox, copy it into
// new ones, and behave when it is ambiguous or already there.
//
//   node scripts/try-test-model.mjs
//
// Everything runs on fixtures — no DSH home is touched.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyTestModel,
  captureTestModel,
  clearTestModel,
  credentialFor,
  listProviders,
  readTestModel,
  writeTestModel,
} from '../lib/test-model.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = join(repo, 'tmp', 'test-test-model')

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`  ok   ${label}`)
  else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const SETTINGS = `llm-pi-ai:
  providers:
    magpie:
      baseUrl: http://127.0.0.1:3425/v1
      models:
        cheap-model:
          displayName: Cheap
        other-model:
          displayName: Other
    magpie-anthropic:
      baseUrl: https://api.example/v1
      models:
        big-model:
          displayName: Big
theme: dark
`

const CREDENTIALS_REFS = `version: 1

records:
  client-connection/browser-session:
    kind: grant
    payload:
      secret: abc

refs:
  MAGPIE_API_KEY: sk-test-value
`

const CREDENTIALS_RECORDS = `version: 1

records:
  magpie/default:
    kind: api-key
    key: sk-from-record

refs:
  OTHER: something
`

// `undefined` would trigger the destructuring defaults; null means "write nothing",
// which is how a freshly created sandbox home looks.
function home(name, { settings = SETTINGS, credentials = CREDENTIALS_REFS } = {}) {
  const dir = join(work, name)
  mkdirSync(dir, { recursive: true })
  if (settings !== null) writeFileSync(join(dir, 'settings.yaml'), settings)
  if (credentials !== null) writeFileSync(join(dir, '.credentials.yaml'), credentials)
  return dir
}

rmSync(work, { recursive: true, force: true })

try {
  console.log('\nreading providers')
  const providers = listProviders(SETTINGS)
  check('finds both providers', providers.map(p => p.name).join(',') === 'magpie,magpie-anthropic', providers.map(p => p.name).join(','))
  check('a provider block keeps its own models', providers[0].lines.some(line => line.includes('cheap-model')))

  console.log('\ncredentials, both shapes')
  check('a refs entry is found', credentialFor(CREDENTIALS_REFS, 'magpie')?.section === 'refs')
  check('an api-key record is found', credentialFor(CREDENTIALS_RECORDS, 'magpie')?.section === 'records')
  check('a missing key is not invented', credentialFor('version: 1\n', 'magpie') === undefined)

  console.log('\ncapture')
  const source = home('source', { credentials: CREDENTIALS_REFS })
  const model = captureTestModel({ home: source, name: 'source' }, { provider: 'magpie' })
  check('the provider is recorded', model.provider === 'magpie', model.provider)
  check('the captured block is de-indented', model.providerBlock[0] === 'magpie:', JSON.stringify(model.providerBlock[0]))
  check('the models come along', model.providerBlock.some(line => line.includes('cheap-model')))
  check('the credential comes along', model.credential.lines[0].startsWith('MAGPIE_API_KEY:'), JSON.stringify(model.credential.lines[0]))
  check('the source sandbox is recorded', model.capturedFrom === 'source')

  const ambiguous = home('ambiguous', {
    credentials: `version: 1\n\nrefs:\n  MAGPIE_API_KEY: a\n  MAGPIE_ANTHROPIC_API_KEY: b\n`,
  })
  let refusal = ''
  try {
    captureTestModel({ home: ambiguous, name: 'ambiguous' })
  } catch (error) {
    refusal = error.message
  }
  check('two providers with keys is refused, not guessed', /say which one/.test(refusal), refusal)
  check('the refusal names both', /magpie, magpie-anthropic/.test(refusal), refusal)

  let noModel = ''
  try {
    captureTestModel({ home: home('empty', { settings: 'theme: dark\n', credentials: CREDENTIALS_REFS }), name: 'empty' })
  } catch (error) {
    noModel = error.message
  }
  check('a sandbox without a provider says so', /add a model in Settings/.test(noModel), noModel)

  console.log('\napply into a fresh sandbox')
  const target = home('target', { settings: null, credentials: null })
  const applied = applyTestModel(target, model)
  check('settings.yaml is created', applied.settings === 'created', applied.settings)
  check('credentials are created', applied.credentials === 'created', applied.credentials)
  const written = readFileSync(join(target, 'settings.yaml'), 'utf8')
  check('the nesting is llm-pi-ai > providers > provider', /^llm-pi-ai:\n {2}providers:\n {4}magpie:\n/.test(written), written.slice(0, 80))
  check('models keep their own indentation', /^ {6}models:$/m.test(written), written)
  const creds = readFileSync(join(target, '.credentials.yaml'), 'utf8')
  check('the credential lands under refs', /^refs:\n {2}MAGPIE_API_KEY: sk-test-value$/m.test(creds.trimEnd()), creds)
  check('no browser-session row is invented', !creds.includes('browser-session'), creds)
  check('the refs entry is the last line of the file', creds.trimEnd().endsWith('refs:\n  MAGPIE_API_KEY: sk-test-value'), JSON.stringify(creds))

  console.log('\napply twice, and over an existing provider')
  const again = applyTestModel(target, model)
  check('a second apply is skipped', again.settings === 'skipped' && again.credentials === 'skipped', JSON.stringify(again))

  const occupied = home('occupied', { credentials: CREDENTIALS_REFS })
  const over = applyTestModel(occupied, model)
  check('an existing provider in the sandbox wins', over.settings === 'skipped', over.settings)

  console.log('\nmerge into a settings file that has other keys')
  const mixed = home('mixed', {
    settings: 'theme: dark\nllm-pi-ai:\n  providers:\n    existing:\n      models:\n        x:\n          displayName: X\n',
    credentials: CREDENTIALS_REFS,
  })
  applyTestModel(mixed, model)
  const merged = readFileSync(join(mixed, 'settings.yaml'), 'utf8')
  check('the unrelated key survives', merged.includes('theme: dark'))
  check('the existing provider survives', merged.includes('existing:'))
  check('the new provider is added beside it', /^ {4}magpie:$/m.test(merged), merged)

  console.log('\nsaving and forgetting the global source')
  const store = join(work, 'store.json')
  writeTestModel(model, store)
  const saved = readTestModel(store)
  check('it round-trips', saved?.provider === 'magpie' && saved?.version === 1, JSON.stringify(saved?.provider))
  check('the key is kept in the file', readFileSync(store, 'utf8').includes('sk-test-value'))
  clearTestModel(store)
  check('clearing leaves nothing readable', readTestModel(store) === undefined)
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nTEST-MODEL FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\ntest-model ok')
}