// Tests for the generic template engine (lib/generate.js) and the declarative
// rule runner (lib/rules.js), using a throwaway scheme — the engine must not know
// anything about plugins.
//
//   node scripts/try-generate.mjs
//
// Also asserts the real bundle scheme still produces the file sets it promises,
// with and without a tool and a skill, and that its own rules pass.

import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildValues, generate, loadRecipe, render, test } from '../lib/generate.js'
import { covers, runRules, walk } from '../lib/rules.js'
import { scaffold } from '../lib/scaffold.js'
import { runProjectChecks } from '../lib/checks.js'
import { satisfies } from '../lib/release.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = join(repo, 'tmp', 'test-generate')
const scheme = join(work, 'scheme')

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

async function expectError(label, body, pattern) {
  try {
    await body()
    failures.push(`${label}: expected an error, got none`)
    console.log(`  FAIL ${label} — expected an error`)
  } catch (error) {
    const matched = pattern.test(error.message)
    check(label, matched, matched ? undefined : `message was: ${error.message}`)
  }
}

rmSync(work, { recursive: true, force: true })
mkdirSync(scheme, { recursive: true })

writeFileSync(join(scheme, 'recipe.json'), JSON.stringify({
  name: 'test',
  variables: [
    { name: 'flag', type: 'boolean', default: true },
    { name: 'name', required: true, transform: 'trim' },
    { name: 'slug', derive: 'slug' },
    { name: 'long', required: true, minLength: 3 },
  ],
  files: [
    { from: 'main.txt.tpl', to: '{{slug}}.txt' },
    { from: 'json.tpl', to: 'data.json' },
    { from: 'extra.txt.tpl', to: 'extra.txt', when: 'flag' },
    { from: 'min.txt.tpl', to: 'extra.txt', when: '!flag' },
    { from: 'local.txt', to: '.local', package: false },
  ],
  rules: [
    { type: 'placeholder-free' },
    { type: 'file-exists', path: 'data.json' },
    { type: 'json-field', path: 'data.json', field: 'ok', equals: true },
    { type: 'files-listed', manifest: 'data.json' },
  ],
}, null, 2))

writeFileSync(join(scheme, 'main.txt.tpl'), '---\nname: {{slug}}\n---\nhello {{name}}\n')
writeFileSync(join(scheme, 'json.tpl'), '{"ok": true, "files": ["*.txt", "data.json"], "name": {{name|json}}}')
writeFileSync(join(scheme, 'extra.txt.tpl'), 'extra\n')
writeFileSync(join(scheme, 'min.txt.tpl'), 'min\n')
writeFileSync(join(scheme, 'local.txt'), 'local\n')

const derivations = {
  slug: values => String(values.name ?? '').toLowerCase().replace(/\s+/g, '-'),
}

try {
  console.log('\nrecipe loading')
  const recipe = await loadRecipe(scheme)
  check('loads a recipe', recipe.name === 'test')
  await expectError('a missing recipe is an error', () => loadRecipe(join(work, 'nope')), /no recipe\.json/)
  mkdirSync(join(work, 'broken'), { recursive: true })
  writeFileSync(join(work, 'broken', 'recipe.json'), '{')
  await expectError('invalid JSON is an error', () => loadRecipe(join(work, 'broken')), /not valid JSON/)

  console.log('\nthe when grammar')
  check('a truthy name', test('flag', { flag: true }))
  check('a negated name', test('!flag', { flag: false }))
  check('either side of ||', test('nope || flag', { flag: true }))
  check('false when nothing matches', test('nope', { flag: true }) === false)
  check('an empty array is falsy', test('list', { list: [] }) === false)
  check('a conjunction needs every term', test('a && b', { a: true, b: true }) && !test('a && b', { a: true, b: false }))
  check('a conjunction of a negation', test('!a && b', { a: false, b: true }))
  check('|| branches hold their own conjunctions', test('x || a && b', { a: true, b: true }) && !test('a && b || x', { a: true, b: false }))

  console.log('\nrendering')
  check('a scalar', render('a{{x}}b', { x: 'X' }) === 'aXb')
  check('a JSON filter escapes quotes', render('{{x|json}}', { x: 'a"b' }) === '"a\\"b"')
  // A value is data, not template: DSH's shipped Creator-mode preset carries a
  // `{{model}}` persona token, and a bundle that restates that preset has to
  // reproduce it instead of failing generation.
  check('a value may carry braces of its own', render('a{{x}}b', { x: '{{model}}' }) === 'a{{model}}b')
  await expectError('an unresolved placeholder is fatal', async () => render('{{nope}}', {}), /unresolved placeholders/)
  await expectError('an unknown filter is fatal', async () => render('{{x|bogus}}', { x: 1 }), /unknown filter/)

  console.log('\nvariable resolution')
  const out = join(work, 'out')
  const first = await generate({ recipe, dest: out, values: { name: '  Hello World  ', long: 'abc' }, derivations })
  check('a transform trims', readFileSync(join(out, 'hello-world.txt'), 'utf8').includes('hello Hello World'))
  check('a derive feeds the path', existsSync(join(out, 'hello-world.txt')))
  check('a boolean default applies', existsSync(join(out, 'extra.txt')) && readFileSync(join(out, 'extra.txt'), 'utf8').trim() === 'extra')
  check('the json filter produced valid JSON', JSON.parse(readFileSync(join(out, 'data.json'), 'utf8')).name === 'Hello World')
  check('rules ran', first.checks.ok === true, JSON.stringify(first.checks?.checks))
  check('the local-only file is ignored by files-listed', first.checks.checks.every(item => item.status === 'pass'), JSON.stringify(first.checks.checks))

  await expectError('a required variable is required',
    () => generate({ recipe, dest: join(work, 'x1'), values: { long: 'abc' }, derivations }), /name is required/)
  await expectError('minLength is enforced',
    () => generate({ recipe, dest: join(work, 'x2'), values: { name: 'a', long: 'ab' }, derivations }), /at least 3 characters/)
  await expectError('a non-empty destination needs force',
    () => generate({ recipe, dest: out, values: { name: 'again', long: 'abc' }, derivations }), /not empty/)

  // A boolean the caller sent as text: the tool is called by a model, and a CLI
  // takes strings. "false" must not become true — that inverts the user's
  // request (e.g. generate a tool they asked not to have).
  for (const [given, expected] of [['false', false], ['true', true], ['no', false], ['yes', true], ['0', false], ['1', true], [false, false], [true, true], ['FALSE', false]]) {
    const { values } = buildValues(recipe, { name: 'x y', long: 'abc', flag: given }, derivations)
    check(`boolean ${JSON.stringify(given)} resolves to ${expected}`, values.flag === expected, `got ${JSON.stringify(values.flag)}`)
  }
  await expectError('an unparseable boolean is refused',
    () => buildValues(recipe, { name: 'x y', long: 'abc', flag: 'maybe' }, derivations), /flag/)

  const forced = await generate({ recipe, dest: out, values: { name: 'again', long: 'abc' }, derivations, force: true })
  check('force writes anyway', forced.files.length > 0)

  const dry = join(work, 'dry')
  const planned = await generate({ recipe, dest: dry, values: { name: 'dry run', long: 'abc' }, derivations, dryRun: true })
  check('dry run lists files', planned.files.includes('dry-run.txt'))
  check('dry run writes nothing', !existsSync(dry))
  check('dry run runs no rules', planned.checks === undefined)

  console.log('\nrule types')
  const rulesDir = join(work, 'rules')
  mkdirSync(rulesDir, { recursive: true })
  writeFileSync(join(rulesDir, 'a.txt'), '{{leftover}}\n')
  writeFileSync(join(rulesDir, 'SKILL.md'), '---\nname: real\n---\nbody\n')
  const ruleRun = await runRules(rulesDir, [
    { id: 'ph', type: 'placeholder-free' },
    { id: 'fe', type: 'file-exists', path: 'a.txt' },
    { id: 'fa', type: 'file-absent', path: 'nope.txt' },
    { id: 'fm', type: 'frontmatter-name', path: 'SKILL.md', equals: 'expected' },
    { id: 'fm-ok', type: 'frontmatter-name', path: 'SKILL.md', equals: 'real' },
    { id: 'unknown', type: 'nonsense' },
  ])
  const status = id => ruleRun.checks.find(item => item.id === id)?.status
  check('a leftover placeholder fails', status('ph') === 'fail')
  check('file-exists passes', status('fe') === 'pass')
  check('file-absent passes', status('fa') === 'pass')
  check('a wrong frontmatter name fails', status('fm') === 'fail')
  check('a matching frontmatter name passes', status('fm-ok') === 'pass')
  check('an unknown rule type fails without throwing', status('unknown') === 'fail')
  check('the summary counts every check', ruleRun.summary.fail + ruleRun.summary.pass === 6)

  console.log('\nwhitelist matching')
  check('an exact file', covers('index.js', 'index.js'))
  check('a directory prefix', covers('tools', 'tools/example.js'))
  check('a single-level glob', covers('locale/*.json', 'locale/en.json'))
  check('a glob does not cross a slash', covers('locale/*.json', 'locale/deep/en.json') === false)
  check('an unlisted file is not covered', covers('index.js', 'other.js') === false)

  console.log('\nthe bundle scheme')
  for (const [label, values, expected] of [
    ['tool only', { packageName: 'dsh-plugin-a', title: 'A', description: 'A test plugin for the engine.' }, ['index.js', 'tools/example.js', 'cordis.patch.yml', 'locale/en.json', 'package.json', 'README.md', 'icon.svg', '.gitignore', '.gitattributes', 'checks.json', '.github/workflows/release.yml']],
    ['no tool, with skill', { packageName: '@scope/b', title: 'B', description: 'Another test plugin here.', withTool: false, withSkill: true, titleZh: '乙' }, ['index.js', 'skills/b/SKILL.md', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'package.json', 'checks.json', '.github/workflows/release.yml']],
  ]) {
    const dest = join(work, label.replace(/[^a-z]+/g, '-'))
    const result = await scaffold({ ...values, dest })
    check(`${label}: expected files present`, expected.every(file => result.files.includes(file)), JSON.stringify(result.files))
    check(`${label}: checks pass`, result.checks.ok === true, JSON.stringify(result.checks.checks.filter(item => item.status !== 'pass')))
    // The generated patch must not mount at Host level: that loads in every
    // session whatever its preset. A bundle's tools belong to whoever mounts it.
    check(`${label}: the generated patch mounts at Host level (and says so)`,
      result.checks.checks.find(item => item.id === 'patch-scope')?.status === 'warn')
    check(`${label}: no tool means no tools dir`, values.withTool === false ? !result.files.includes('tools/example.js') : true)
    check(`${label}: skill frontmatter matches`, values.withSkill === true
      ? readFileSync(join(dest, 'skills', values.packageName.split('/').pop(), 'SKILL.md'), 'utf8').includes(`name: ${values.packageName.split('/').pop()}`)
      : true)
    // The starter checks file must actually pass on the project it ships with.
    const starter = await runProjectChecks(dest)
    check(`${label}: the starter checks pass`, starter.ok === true, JSON.stringify(starter.checks.filter(item => item.status !== 'pass')))
    // Without `engines.dsh`, DSH cannot refuse an install it will not run, so a
    // mismatch only surfaces later as a plugin that does not activate. Assert the
    // manifest carries one, and that the release check's own semver logic accepts
    // the DSH line this toolkit targets.
    const manifest = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'))
    check(`${label}: the manifest declares engines.dsh`, typeof manifest.engines?.dsh === 'string', JSON.stringify(manifest.engines))
    check(`${label}: the declared range accepts DSH 0.3.0-rc.3`, satisfies('0.3.0-rc.3', manifest.engines?.dsh ?? '') === true, String(manifest.engines?.dsh))
    // 10 shared rules plus tools:module-shape, which ships in every build
    // because checks.json is data with no recipe values at check time; a Chinese
    // locale adds locale:parity on top.
    const shared = 11
    check(`${label}: the zh variant declares locale parity`,
      values.titleZh === undefined ? starter.ran === shared : starter.ran === shared + 1, `${starter.ran} rules ran`)
    // The module-shape guard ships in every build and stays silent until the
    // project grows a tools/index.js, so a fresh project is never nagged.
    check(`${label}: the module-shape rule always ships and tolerates a missing entry`,
      JSON.parse(readFileSync(join(dest, 'checks.json'), 'utf8')).rules
        .some(rule => rule.type === 'module-shape' && rule.required === false))
    // The release standard has to arrive with the project, not live only in the
    // toolkit: the four steps, and a pipeline that stores no registry token.
    const readme = readFileSync(join(dest, 'README.md'), 'utf8')
    check(`${label}: the README carries the four release steps`,
      ['git tag v', 'git push origin', 'Trusted Publisher', 'release.yml'].every(marker => readme.includes(marker)),
      readme.slice(readme.indexOf('## Releasing'), readme.indexOf('## Next steps')).slice(0, 200))
    // A Trusted Publisher can only be attached to a package that already exists,
    // so the README has to say the first publish is local — otherwise a new
    // project's first tag fails authentication with no explanation.
    check(`${label}: the README explains the first local publish`,
      /first publish has to be local/i.test(readme) && /npm login/.test(readme))
    const workflow = readFileSync(join(dest, '.github', 'workflows', 'release.yml'), 'utf8')
    // A token is allowed, requiring one is not: a step gated on the secret would
    // silently stop publishing for anyone who never configured it.
    check(`${label}: the shipped workflow never gates publishing on a token`,
      !/^\s*if:.*(?:NPM_TOKEN|NODE_AUTH_TOKEN)/m.test(workflow), workflow.split('\n').filter(line => /if:/.test(line)).join(' | '))
    check(`${label}: the shipped workflow is tag-triggered with OIDC`,
      /tags: \['v\*'\]/.test(workflow) && /id-token: write/.test(workflow))
    check(`${label}: the shipped workflow does not pipe npm publish`,
      !/(?:npm|pnpm)\s+publish[^\n]*\|[^\n]*/.test(workflow.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')))
  }

  console.log('\nthe preset-scoped variant')
  const presetDest = join(work, 'preset-scope')
  const preset = await scaffold({
    dest: presetDest,
    packageName: '@scope/preset',
    title: 'P',
    description: 'A preset-scoped fixture generated for the engine tests.',
    scope: 'preset',
  })
  const presetManifest = JSON.parse(readFileSync(join(presetDest, 'package.json'), 'utf8'))
  check('it exports the tools subpath the preset row names', presetManifest.exports['./tools'] === './tools/index.js',
    JSON.stringify(presetManifest.exports))
  check('the generated patch mounts nothing at Host level',
    preset.checks.checks.find(item => item.id === 'patch-scope')?.status === 'pass',
    JSON.stringify(preset.checks.checks.find(item => item.id === 'patch-scope')))
  check('index.js exists but registers nothing', readFileSync(join(presetDest, 'index.js'), 'utf8').includes('void ctx'))
  check('tools/index.js is what the preset mounts', existsSync(join(presetDest, 'tools/index.js')))
  const presetPatch = readFileSync(join(presetDest, 'cordis.patch.yml'), 'utf8')
  check('the patch restates the preset it overrides',
    presetPatch.includes('- id: preset-cordis') && presetPatch.includes("name: '@scope/preset/tools'"))
  check('the shipped persona token survives byte for byte', presetPatch.includes('{{model}}'))
  check('every shipped row is still there',
    ['tool-plugin-market', 'excludedSkills', 'command-goal', 'workflow-ptc'].every(marker => presetPatch.includes(marker)))
  check('the preset variant passes its own checks', preset.checks.ok === true,
    JSON.stringify(preset.checks.checks.filter(item => item.status === 'fail')))
  check('a generated project is publishable, not private', presetManifest.private === undefined)

  const walked = await walk(join(work, 'out'))
  check('walk lists generated files', walked.includes('data.json') && walked.includes('hello-world.txt'))
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nGENERATE TEST FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\ngenerate ok')
}
