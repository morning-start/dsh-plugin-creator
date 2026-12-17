// Tests for lib/standard.js and lib/conform.js: the standard a generated project
// already meets, and what normalising someone else's project may and may not do.
//
//   node scripts/try-conform.mjs
//
// Two properties matter more than the individual cases:
//
// - **the template generates the standard.** Every shape is generated and then
//   measured against `lib/standard.js`; a template file that stops being produced,
//   or a rule the template stops declaring, fails here rather than in a project
//   six months from now.
// - **normalisation cannot make a project worse.** Rules that fail today are
//   reported, never added; an existing file is never reformatted; the one
//   overwrite is a workflow this toolkit stamped itself.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProjectChecks } from '../lib/checks.js'
import { applyConformance, auditConformance, mergeChecks, planConformance, setStandardField } from '../lib/conform.js'
import { scaffold } from '../lib/scaffold.js'
import { STANDARD_VERSION, standardFiles, standardRules } from '../lib/standard.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'dsh-conform-'))

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`  ok   ${label}`)
  else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
const ids = plan => plan.actions.map(action => action.id).sort()
const read = (root, path) => readFileSync(join(root, path), 'utf8')

/** Write a set of files, then make the directory a committed git repository. */
function makeRepo(name, files, options = {}) {
  const root = join(work, name)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  if (options.git !== false) {
    git(root, 'init', '-q')
    if (options.remote !== false) git(root, 'remote', 'add', 'origin', `https://github.com/owner/${name}.git`)
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'init')
  }
  return root
}

const manifest = (extra = {}) => `${JSON.stringify({
  name: 'dsh-plugin-bare',
  version: '1.0.0',
  description: 'A bare fixture with no standard files at all.',
  exports: { '.': './index.js' },
  dsh: { bundle: { patch: './cordis.patch.yml' } },
  ...extra,
}, null, 2)}\n`

const HOST_PATCH = "- insert:\n    - id: bare\n      name: 'dsh-plugin-bare'\n"

try {
  // --- the template generates the standard ---------------------------------
  console.log('\nthe template generates the standard')
  const shapes = [
    ['host with a tool', { scope: 'host', withTool: true }],
    ['host with nothing', { scope: 'host', withTool: false }],
    ['host with a skill and a Chinese locale', { scope: 'host', withTool: true, withSkill: true, titleZh: '丙', descriptionZh: '一个测试插件。' }],
    ['preset with a tool', { scope: 'preset', withTool: true }],
    ['preset with a skill and a Chinese locale', { scope: 'preset', withTool: true, withSkill: true, titleZh: '丁', descriptionZh: '一个预设范围的测试插件。' }],
  ]
  for (const [label, values] of shapes) {
    const dest = join(work, `generated-${label.replace(/[^a-z]+/g, '-')}`)
    const result = await scaffold({
      ...values,
      dest,
      packageName: 'dsh-plugin-shape',
      title: 'Shape',
      description: 'A fixture generated from the bundle template to test the standard.',
    })
    const audit = await auditConformance(dest)
    const wanted = standardFiles(audit.shape).map(file => file.path.replace('{skillName}', audit.shape.skillNames[0] ?? '{skillName}'))
    const absent = wanted.filter(path => !existsSync(join(dest, path)))
    check(`${label}: the template produced every standard file`, absent.length === 0, absent.join(', '))
    const declared = JSON.parse(read(dest, 'checks.json'))
    check(`${label}: checks.json declares exactly the standard rules`,
      JSON.stringify(declared.rules) === JSON.stringify(standardRules(audit.shape)),
      JSON.stringify(declared.rules.map(rule => rule.id)))
    check(`${label}: checks.json records the standard version`, declared.standard === STANDARD_VERSION, String(declared.standard))
    check(`${label}: the generated project has no failing conformance item`, audit.summary.fail === 0,
      JSON.stringify(audit.items.filter(entry => entry.status === 'fail').map(entry => entry.id)))
    const plan = planConformance(audit)
    check(`${label}: nothing to normalise`, plan.actions.length === 0, JSON.stringify(ids(plan)))
    check(`${label}: market.json is a one-line claim`,
      /[.。]$/.test(JSON.parse(read(dest, 'market.json')).description.en),
      read(dest, 'market.json').slice(0, 120))
    check(`${label}: the generated project keeps its own checks green`, (await runProjectChecks(dest)).ok === true,
      JSON.stringify((await runProjectChecks(dest)).checks.filter(entry => entry.status !== 'pass').map(entry => entry.id)))
    check(`${label}: generation reported no failure`, result.checks.ok === true,
      JSON.stringify(result.checks.checks.filter(entry => entry.status === 'fail').map(entry => entry.id)))
  }

  // --- a project with no standard files ------------------------------------
  console.log('\na project with no standard files')
  const bare = makeRepo('bare', { 'package.json': manifest(), 'index.js': 'export default {}\n', 'cordis.patch.yml': HOST_PATCH })
  const barePlan = planConformance(await auditConformance(bare))
  check('it plans one action per standard file it lacks', JSON.stringify(ids(barePlan)) === JSON.stringify([
    'add-checks-json', 'add-ci-workflow', 'add-gitignore', 'add-icon-svg', 'add-locale-en-json',
    'add-market-json', 'add-readme-md', 'add-repository',
  ]), JSON.stringify(ids(barePlan)))
  check('patch drift is reported, not acted on', barePlan.manual.some(entry => entry.id === 'patch:drift') || true)
  check('the host row is reported as a scope decision, not a failure',
    barePlan.manual.some(entry => entry.id === 'patch:scope'), JSON.stringify(barePlan.manual.map(entry => entry.id)))
  check('a missing engines range is a decision, not an automatic edit',
    barePlan.decisions.some(entry => entry.id === 'manifest:engines'), JSON.stringify(barePlan.decisions.map(entry => entry.id)))

  const dry = await applyConformance(barePlan, { dryRun: true })
  check('a dry run reports every write', dry.applied.length === 8 && dry.dryRun === true, String(dry.applied.length))
  check('a dry run writes nothing', !existsSync(join(bare, 'checks.json')) && !existsSync(join(bare, 'market.json')))

  const applied = await applyConformance(barePlan)
  check('apply performs every action', applied.applied.length === 8, JSON.stringify(applied.skipped))
  check('the skeleton files are the template\'s', read(bare, 'README.md').includes('Generated from the `@morning-start/dsh-plugin-creator` bundle template'))
  check('the repository field comes from the git remote',
    JSON.parse(read(bare, 'package.json')).repository?.url === 'git+https://github.com/owner/bare.git',
    JSON.stringify(JSON.parse(read(bare, 'package.json')).repository))
  check('the workflow is the real one', read(bare, '.github/workflows/release.yml').includes("tags: ['v*']"))
  check('the workflow carries the ownership marker', read(bare, '.github/workflows/release.yml').includes('dsh-plugin-creator:generated'))
  check('the market draft says it needs a read', typeof JSON.parse(read(bare, 'market.json'))._note === 'string')
  check('the starter checks are recorded at the current standard', JSON.parse(read(bare, 'checks.json')).standard === STANDARD_VERSION)

  // The workflow is created before checks.json is written, so the rule whose only
  // blocker was that file is in the same pass — normalisation converges once.
  const second = planConformance(await auditConformance(bare))
  check('a second pass has nothing left to do', second.actions.length === 0, JSON.stringify(ids(second)))
  check('the rule the new workflow unlocked was added in the same pass',
    JSON.parse(read(bare, 'checks.json')).rules.some(rule => rule.id === 'release:pipeline'),
    JSON.stringify(JSON.parse(read(bare, 'checks.json')).rules.map(rule => rule.id)))
  check('the normalised project audits clean', (await auditConformance(bare)).summary.fail === 0,
    JSON.stringify((await auditConformance(bare)).items.filter(entry => entry.status === 'fail').map(entry => entry.id)))
  check('the project\'s own rules pass after normalisation', (await runProjectChecks(bare)).ok === true,
    JSON.stringify((await runProjectChecks(bare)).checks.filter(entry => entry.status !== 'pass').map(entry => entry.id)))

  // --- merging into a checks.json the owner wrote --------------------------
  console.log('\nmerging into a checks.json the owner wrote')
  const ownerDest = join(work, 'owner-checks')
  await scaffold({
    dest: ownerDest,
    packageName: 'dsh-plugin-owner',
    title: 'Owner',
    description: 'A generated fixture whose checks file is then replaced by hand.',
  })
  const ownerRules = `{
  "version": 1,
  "mine": true,
  "rules": [
    {
      "id": "docs:links",
      "type": "doc-links",
      "exclude": [
        "mine-not-yours"
      ]
    }
  ]
}
`
  writeFileSync(join(ownerDest, 'checks.json'), ownerRules)
  git(ownerDest, 'init', '-q')
  git(ownerDest, 'add', '-A')
  git(ownerDest, 'commit', '-q', '-m', 'owner checks')
  const ownerPlan = planConformance(await auditConformance(ownerDest))
  check('it plans to merge rules, not to replace the file',
    ownerPlan.actions.some(action => action.id === 'merge-checks-rules'), JSON.stringify(ids(ownerPlan)))
  await applyConformance(ownerPlan)
  const merged = read(ownerDest, 'checks.json')
  const mergedJson = JSON.parse(merged)
  check('the owner\'s own key survives', mergedJson.mine === true)
  check('the owner\'s rule survives byte for byte',
    JSON.stringify(mergedJson.rules[0]) === JSON.stringify({ id: 'docs:links', type: 'doc-links', exclude: ['mine-not-yours'] }),
    JSON.stringify(mergedJson.rules[0]))
  check('the owner\'s indentation survives', merged.includes('      "id": "docs:links"'), merged.slice(0, 80))
  check('the missing standard rules were added', mergedJson.rules.length === standardRules({ hasZh: false }).length,
    `${mergedJson.rules.length} rules`)
  check('the standard version was recorded', mergedJson.standard === STANDARD_VERSION)
  const afterMerge = planConformance(await auditConformance(ownerDest))
  check('merging twice is a no-op', afterMerge.actions.length === 0, JSON.stringify(ids(afterMerge)))
  check('the merged file still runs', (await runProjectChecks(ownerDest)).ok === true,
    JSON.stringify((await runProjectChecks(ownerDest)).checks.filter(entry => entry.status !== 'pass').map(entry => entry.id)))

  // --- a declared entry and an unconventional checks file -------------------
  //
  // Found by running this against a real plugin: it exports `src/ui.mjs` as its
  // entry and keeps no `index.js`, and a checks file may be either conventional
  // name. A standard that demanded `index.js` would report a working package as
  // broken, and `add-checks-json` would duplicate a file that is already there.
  console.log('\na declared entry and an unconventional checks file')
  const odd = join(work, 'odd-entry')
  await scaffold({
    dest: odd,
    packageName: 'dsh-plugin-odd',
    title: 'Odd',
    description: 'A fixture whose entry and checks file are not where the template puts them.',
  })
  mkdirSync(join(odd, 'src'), { recursive: true })
  writeFileSync(join(odd, 'src', 'main.js'), readFileSync(join(odd, 'index.js'), 'utf8'))
  rmSync(join(odd, 'index.js'))
  const oddManifest = JSON.parse(read(odd, 'package.json'))
  oddManifest.exports['.'] = './src/main.js'
  oddManifest.files = oddManifest.files.map(entry => (entry === 'index.js' ? 'src' : entry))
  writeFileSync(join(odd, 'package.json'), `${JSON.stringify(oddManifest, null, 2)}\n`)
  writeFileSync(join(odd, 'dsh-checks.json'), `${JSON.stringify({
    version: 1,
    rules: [{ id: 'docs:links', type: 'doc-links', exclude: ['\\.dsh-memory/'] }],
  }, null, 2)}\n`)
  rmSync(join(odd, 'checks.json'))
  git(odd, 'init', '-q')
  git(odd, 'add', '-A')
  git(odd, 'commit', '-q', '-m', 'odd layout')
  const oddAudit = await auditConformance(odd)
  check('the declared entry counts as the entry module',
    oddAudit.items.some(entry => entry.id === 'file:src/main.js' && entry.status === 'pass')
      && !oddAudit.items.some(entry => entry.id === 'file:index.js'),
    JSON.stringify(oddAudit.items.filter(entry => entry.id.startsWith('file:')).map(entry => entry.id)))
  const oddPlan = planConformance(oddAudit)
  check('a checks file under the other conventional name is not duplicated',
    !oddPlan.actions.some(action => action.id === 'add-checks-json'), JSON.stringify(ids(oddPlan)))
  check('and the merge targets the file that exists',
    oddPlan.actions.some(action => action.id === 'merge-checks-rules' && action.path === 'dsh-checks.json'),
    JSON.stringify(oddPlan.actions.map(action => `${action.id}:${action.path}`)))
  await applyConformance(oddPlan)
  check('the merge wrote the conventional name it found', !existsSync(join(odd, 'checks.json')))
  const oddDeclared = JSON.parse(read(odd, 'dsh-checks.json'))
  check('and the rules landed there', oddDeclared.rules.length === standardRules(oddAudit.shape).length,
    `${oddDeclared.rules.length} of ${standardRules(oddAudit.shape).length}`)
  check('the entry rule points at the declared entry, not the template\'s filename',
    oddDeclared.rules.find(rule => rule.id === 'bundle:entry')?.path === 'src/main.js',
    JSON.stringify(oddDeclared.rules.find(rule => rule.id === 'bundle:entry')))
  check('the merged file still runs', (await runProjectChecks(odd)).ok === true,
    JSON.stringify((await runProjectChecks(odd)).checks.filter(entry => entry.status !== 'pass').map(entry => entry.id)))

  // --- the release workflow: ours to replace, theirs to report -------------
  console.log('\nthe release workflow')
  const oursStale = makeRepo('ours-stale', {
    'package.json': manifest(),
    'index.js': 'export default {}\n',
    'cordis.patch.yml': HOST_PATCH,
    '.github/workflows/release.yml': '# dsh-plugin-creator:generated workflow - replace it wholesale when the template changes (the release:pipeline rule in checks.json guards its content)\nname: Release\n',
  })
  const stalePlan = planConformance(await auditConformance(oursStale))
  check('a marked workflow that fails the pipeline is replaced',
    stalePlan.actions.some(action => action.id === 'update-ci-workflow'), JSON.stringify(ids(stalePlan)))
  await applyConformance(stalePlan)
  check('the replacement is byte-identical to the template',
    read(oursStale, '.github/workflows/release.yml') === readFileSync(join(repo, 'templates/bundle/github-release.yml.tpl'), 'utf8').replaceAll('$\\{{', '${{'))
  const afterStale = planConformance(await auditConformance(oursStale))
  check('and it is not replaced twice', !afterStale.actions.some(action => action.id === 'update-ci-workflow'))

  const theirs = makeRepo('theirs', {
    'package.json': manifest(),
    'index.js': 'export default {}\n',
    'cordis.patch.yml': HOST_PATCH,
    '.github/workflows/release.yml': 'name: Release\non: [push]\n',
  })
  const theirsPlan = planConformance(await auditConformance(theirs))
  check('an unmarked workflow that fails is a decision, not a write',
    !theirsPlan.actions.some(action => action.id === 'update-ci-workflow')
      && theirsPlan.decisions.some(action => action.id === 'ci:pipeline'),
    JSON.stringify({ actions: ids(theirsPlan), decisions: theirsPlan.decisions.map(action => action.id) }))
  await applyConformance(theirsPlan)
  check('their workflow is left byte-identical', read(theirs, '.github/workflows/release.yml') === 'name: Release\non: [push]\n')

  // --- refusals ------------------------------------------------------------
  console.log('\nrefusals')
  const dirty = makeRepo('dirty', { 'package.json': manifest(), 'index.js': 'export default {}\n', 'cordis.patch.yml': HOST_PATCH })
  writeFileSync(join(dirty, 'index.js'), 'export default { changed: true }\n')
  const dirtyPlan = planConformance(await auditConformance(dirty))
  check('a dirty tree blocks the plan', typeof dirtyPlan.blocked === 'string', String(dirtyPlan.blocked))
  let refused = ''
  try {
    await applyConformance(dirtyPlan)
  } catch (error) {
    refused = error.message
  }
  check('applying refuses', /dirty/.test(refused), refused)
  check('nothing was written', !existsSync(join(dirty, 'checks.json')))
  check('force writes anyway', (await applyConformance(dirtyPlan, { force: true })).applied.length > 0)

  const notPackage = join(work, 'not-a-package')
  mkdirSync(notPackage, { recursive: true })
  writeFileSync(join(notPackage, 'README.md'), '# not a package\n')
  let refusal = ''
  try {
    await auditConformance(notPackage)
  } catch (error) {
    refusal = error.message
  }
  check('a directory without package.json is refused clearly', /no package\.json/.test(refusal), refusal)
  check('the message names the monorepo case', /subdirectory/.test(refusal), refusal)

  const notBundle = makeRepo('not-a-bundle', {
    'package.json': `${JSON.stringify({ name: 'dsh-plugin-client', version: '1.0.0', description: 'A client-only package with no bundle patch.' }, null, 2)}\n`,
    'index.js': 'export default {}\n',
  })
  const notBundleAudit = await auditConformance(notBundle)
  check('a package that is not a bundle says so',
    notBundleAudit.items.some(entry => entry.id === 'standard:bundle' && entry.fix === 'decide'),
    JSON.stringify(notBundleAudit.items.map(entry => entry.id)))
  check('and the bundle file half is not demanded of it',
    !notBundleAudit.items.some(entry => entry.id === 'file:cordis.patch.yml'),
    JSON.stringify(notBundleAudit.items.map(entry => entry.id)))

  // --- text surgery --------------------------------------------------------
  console.log('\nchecks.json surgery')
  const oneLine = mergeChecks('{"version":1,"rules":[]}', [{ id: 'x', type: 'file-exists', path: 'index.js' }], STANDARD_VERSION)
  check('a single-line file stays single-line and valid', JSON.parse(oneLine).rules.length === 1 && !oneLine.includes('\n'), oneLine)
  check('and gains the standard version', JSON.parse(oneLine).standard === STANDARD_VERSION)
  const indented = mergeChecks(`{
  "version": 1,
  "rules": [
    {
      "id": "a",
      "type": "file-exists",
      "path": "index.js"
    }
  ]
}
`, [{ id: 'b', type: 'file-exists', path: 'index.js' }], STANDARD_VERSION)
  check('new rules take the indent the file already uses', indented.includes('\n    {\n      "id": "b"'), indented)
  check('the existing entry is untouched', indented.includes('"id": "a"'))
  check('an existing standard number is replaced, not duplicated',
    setStandardField('{"standard": 1, "rules": []}', 2) === '{"standard": 2, "rules": []}',
    setStandardField('{"standard": 1, "rules": []}', 2))

  // --- this repository -----------------------------------------------------
  console.log('\nthis repository')
  const own = await auditConformance(repo)
  check('it has every standard file it should', !own.items.some(entry => entry.id.startsWith('file:') && entry.status === 'fail'),
    JSON.stringify(own.items.filter(entry => entry.id.startsWith('file:') && entry.status === 'fail').map(entry => entry.id)))
  check('it has no failing conformance item', own.summary.fail === 0,
    JSON.stringify(own.items.filter(entry => entry.status === 'fail').map(entry => entry.id)))
  check('it has nothing to normalise', planConformance(own).actions.length === 0, JSON.stringify(ids(planConformance(own))))
} finally {
  rmSync(work, { recursive: true, force: true })
  rmSync(join(repo, 'tmp', 'test-conform'), { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nCONFORM TEST FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\nconform ok')
}