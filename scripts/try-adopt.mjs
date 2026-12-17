// Tests for lib/adopt.js — the front the tool and the CLI call.
//
//   node scripts/try-adopt.mjs
//
// What is tested here is the *contract*: the shape `auditProject` returns, the
// three buckets a plan is split into, and the five refusals that keep
// normalisation from doing damage (no overwrite, no reformat, no write outside
// git, no write over uncommitted work, no invention). The engine behind it —
// which standard rule is added, when a workflow may be replaced — is
// `scripts/try-conform.mjs`.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyAdoption, auditProject, planAdoption, workingTreeState } from '../lib/adopt.js'
import { scaffold } from '../lib/scaffold.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'dsh-adopt-'))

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

function commit(root, name = 'init') {
  git(root, 'init', '-q')
  git(root, 'remote', 'add', 'origin', `https://github.com/owner/${name}.git`)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', name)
}

/** Write files into a directory, then make it a committed git repository. */
function makeRepo(name, files) {
  const root = join(work, name)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  commit(root, name)
  return root
}

/** A project that already meets the standard: whatever the template produces. */
async function makeComplete(name) {
  const root = join(work, name)
  await scaffold({
    dest: root,
    packageName: `dsh-plugin-${name}`,
    title: 'Complete',
    description: 'A fixture that already meets the standard, generated from the template.',
  })
  // The template knows nothing about where the project will live, so the one
  // field that comes from the repository is added here.
  const manifest = JSON.parse(read(root, 'package.json'))
  manifest.repository = { type: 'git', url: `git+https://github.com/owner/${name}.git` }
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  commit(root, name)
  return root
}

/** A project that runs but carries nothing else. */
function makeBare(name) {
  return makeRepo(name, {
    'package.json': `${JSON.stringify({
      name: `dsh-plugin-${name}`,
      version: '1.0.0',
      description: 'A bare fixture with no standard files at all.',
      exports: { '.': './index.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2)}\n`,
    'index.js': 'export default {}\n',
    'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: 'dsh-plugin-${name}'\n`,
  })
}

try {
  console.log('\na project that already meets the standard')
  const complete = await makeComplete('complete')
  const completeAudit = await auditProject(complete)
  check('the audit reports every standard file as present', completeAudit.missing.length === 0,
    JSON.stringify(completeAudit.missing.map(entry => entry.path)))
  check('the audit carries the bundle verdict', completeAudit.bundle.ok === true,
    JSON.stringify(completeAudit.bundle.checks.filter(entry => entry.status === 'fail')))
  check('the audit reports the git state', completeAudit.tree.git === true && completeAudit.tree.clean === true)
  const completePlan = await planAdoption(complete, completeAudit)
  check('it plans no writes', completePlan.actions.length === 0, JSON.stringify(ids(completePlan)))
  check('it is not blocked', completePlan.blocked === undefined)
  const noop = await applyAdoption(complete, completePlan)
  check('applying writes nothing', noop.applied.length === 0 && noop.skipped.length === 0,
    JSON.stringify({ applied: noop.applied, skipped: noop.skipped }))

  console.log('\na project with no standard files')
  const bare = makeBare('bare')
  const barePlan = await planAdoption(bare)
  check('it plans one action per standard file it lacks', JSON.stringify(ids(barePlan)) === JSON.stringify([
    'add-checks-json', 'add-ci-workflow', 'add-gitignore', 'add-icon-svg', 'add-locale-en-json',
    'add-market-json', 'add-readme-md', 'add-repository',
  ]), JSON.stringify(ids(barePlan)))
  check('patch drift is reported, not acted on',
    barePlan.manual.some(entry => entry.id === 'patch:scope'), JSON.stringify(barePlan.manual.map(entry => entry.id)))

  const dry = await applyAdoption(bare, barePlan, { dryRun: true })
  check('a dry run reports the writes', dry.applied.length === 8 && dry.dryRun === true, String(dry.applied.length))
  check('a dry run writes nothing', !existsSync(join(bare, 'checks.json')) && !existsSync(join(bare, 'market.json')))

  const applied = await applyAdoption(bare, barePlan)
  check('apply performs every action', applied.applied.length === 8, JSON.stringify(applied.skipped))

  const after = await planAdoption(bare)
  check('a second run plans nothing', after.actions.length === 0, JSON.stringify(ids(after)))
  check('the repository comes from the git remote',
    JSON.parse(read(bare, 'package.json')).repository?.url === 'git+https://github.com/owner/bare.git')
  check('the workflow is the real one', read(bare, '.github/workflows/release.yml').includes("tags: ['v*']"))
  check('gitignore gained both entries',
    read(bare, '.gitignore').includes('node_modules/') && read(bare, '.gitignore').includes('tmp/'))

  console.log('\nmanifest formatting')
  const formatted = makeBare('formatted')
  // A hand-written manifest: 4-space indent, keys in an order the owner chose.
  const handWritten = `${JSON.stringify({
    name: 'dsh-plugin-formatted',
    version: '1.0.0',
    description: 'A bare fixture with no standard files at all.',
    exports: { '.': './index.js' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 4)}\n`
  writeFileSync(join(formatted, 'package.json'), handWritten)
  git(formatted, 'add', '-A')
  git(formatted, 'commit', '-q', '-m', 'reformat')
  await applyAdoption(formatted, await planAdoption(formatted))
  const formattedAfter = read(formatted, 'package.json')
  check('the 4-space indent survives', formattedAfter.startsWith('{\n    "name"'), JSON.stringify(formattedAfter.slice(0, 20)))
  check('the original text is still a prefix of the new file',
    formattedAfter.startsWith(handWritten.trimEnd().replace(/}$/, '').trimEnd()))
  check('the added field is the only new key',
    Object.keys(JSON.parse(formattedAfter)).length === Object.keys(JSON.parse(handWritten)).length + 1)
  check('the result still parses and keeps the version', JSON.parse(formattedAfter).version === '1.0.0')

  console.log('\na project whose checks allow only listed files')
  const strict = makeBare('strict')
  const strictManifest = JSON.parse(read(strict, 'package.json'))
  strictManifest.files = ['index.js', 'cordis.patch.yml']
  writeFileSync(join(strict, 'package.json'), `${JSON.stringify(strictManifest, null, 2)}\n`)
  writeFileSync(join(strict, 'checks.json'), `${JSON.stringify({
    version: 1,
    rules: [{ id: 'bundle:files-listed', type: 'files-listed', manifest: 'package.json', exclude: ['.gitignore', 'checks.json'] }],
  }, null, 2)}\n`)
  git(strict, 'add', '-A')
  git(strict, 'commit', '-q', '-m', 'strict files list')
  const strictPlan = await planAdoption(strict)
  check('market.json is not planned when the allowlist would reject it',
    strictPlan.actions.every(action => action.id !== 'add-market-json'), JSON.stringify(ids(strictPlan)))
  check('it becomes a decision with the reason',
    strictPlan.decisions.some(entry => entry.id === 'market:missing' && /allowlist/.test(entry.detail)),
    JSON.stringify(strictPlan.decisions.map(entry => entry.id)))
  await applyAdoption(strict, strictPlan)
  const { runRules } = await import('../lib/rules.js')
  const strictRules = JSON.parse(read(strict, 'checks.json')).rules
  const strictResult = await runRules(strict, strictRules)
  check('the project\'s own rules still pass after adopt', strictResult.ok === true,
    JSON.stringify(strictResult.checks.filter(entry => entry.status !== 'pass')))

  console.log('\nnot overwriting')
  const custom = makeBare('custom')
  const customChecks = '{"version":1,"standard":2,"rules":[],"mine":true}\n'
  writeFileSync(join(custom, 'checks.json'), customChecks)
  git(custom, 'add', '-A')
  git(custom, 'commit', '-q', '-m', 'custom checks')
  await applyAdoption(custom, await planAdoption(custom))
  const customAfter = read(custom, 'checks.json')
  check('an existing checks.json keeps its own key', JSON.parse(customAfter).mine === true, customAfter.slice(0, 80))
  check('and stays on one line, because that is how it was written', !customAfter.trimEnd().includes('\n'), customAfter.slice(0, 80))

  // The plan says "add checks.json"; then the file appears before apply runs.
  // The only thing standing between that race and a destroyed file is the skip.
  const raced = makeBare('raced')
  const racedPlan = await planAdoption(raced)
  const racedChecks = '{"version":1,"rules":[],"mine":true}\n'
  writeFileSync(join(raced, 'checks.json'), racedChecks)
  const racedResult = await applyAdoption(raced, racedPlan, { force: true })
  check('a file that appeared after planning is skipped',
    racedResult.skipped.some(entry => entry.id === 'add-checks-json'), JSON.stringify(racedResult.skipped))
  check('and left byte-identical', read(raced, 'checks.json') === racedChecks)

  console.log('\nrefusing to write over uncommitted work')
  const dirty = makeBare('dirty')
  writeFileSync(join(dirty, 'index.js'), 'export default { changed: true }\n')
  const dirtyPlan = await planAdoption(dirty)
  check('a dirty tree blocks the plan', typeof dirtyPlan.blocked === 'string', String(dirtyPlan.blocked))
  let refused = ''
  try {
    await applyAdoption(dirty, dirtyPlan)
  } catch (error) {
    refused = error.message
  }
  check('applying refuses', /dirty/.test(refused), refused)
  check('nothing was written', !existsSync(join(dirty, 'checks.json')))
  const forced = await applyAdoption(dirty, dirtyPlan, { force: true })
  check('force writes anyway', forced.applied.length > 0)

  console.log('\noutside git')
  // Outside the repository on purpose: a subdirectory of a work tree is still
  // inside one, so "not in git" has to mean a directory outside any work tree.
  const loose = mkdtempSync(join(tmpdir(), 'adopt-loose-'))
  writeFileSync(join(loose, 'package.json'), `${JSON.stringify({
    name: 'dsh-plugin-loose',
    version: '1.0.0',
    description: 'Not in git at all, so nothing could be rolled back.',
    exports: { '.': './index.js' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2)}\n`)
  writeFileSync(join(loose, 'index.js'), 'export default {}\n')
  writeFileSync(join(loose, 'cordis.patch.yml'), '- insert:\n    - id: loose\n      name: \'dsh-plugin-loose\'\n')
  check('a directory outside git is recognised', workingTreeState(loose).git === false)
  const loosePlan = await planAdoption(loose)
  check('no repository action without a remote', loosePlan.actions.every(action => action.id !== 'add-repository'),
    JSON.stringify(ids(loosePlan)))
  check('and the missing remote is reported instead',
    loosePlan.manual.some(entry => entry.id === 'manifest:repository'), JSON.stringify(loosePlan.manual.map(entry => entry.id)))
  rmSync(loose, { recursive: true, force: true })

  console.log('\nnot a plugin package')
  const notPackage = join(work, 'not-a-package')
  mkdirSync(notPackage, { recursive: true })
  writeFileSync(join(notPackage, 'README.md'), '# not a package\n')
  let refusal = ''
  try {
    await auditProject(notPackage)
  } catch (error) {
    refusal = error.message
  }
  check('a directory without package.json is refused clearly', /no package\.json/.test(refusal), refusal)
  check('the message names the monorepo case', /subdirectory/.test(refusal), refusal)

  console.log('\nthis repository')
  const own = await auditProject(repo)
  check('this repository passes its own bundle check', own.bundle.ok === true,
    JSON.stringify(own.bundle.checks.filter(entry => entry.status === 'fail')))
  check('it has every standard file', own.missing.length === 0, JSON.stringify(own.missing.map(entry => entry.path)))
  check('it has nothing an automatic pass would change', own.gaps.filter(entry => entry.id.startsWith('file:')).length === 0,
    JSON.stringify(own.gaps.map(entry => entry.id)))
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nADOPT TEST FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\nadopt ok')
}