/**
 * Conformance: measure an existing plugin project against the standard, and
 * bring it up to it.
 *
 * `dsh_plugin_new` covers the first half of a plugin's life (there is nothing
 * yet). This covers the second: a project that already runs, written before the
 * template existed, or written by someone else. The question is not "is this
 * code good" — that is a person's judgement — but the mechanical one: *does this
 * project still carry what makes it checkable, releasable, and installable, and
 * what is the smallest set of edits that gets it there?*
 *
 * Three buckets, and only one of them writes:
 *
 * - **auto** — deterministic, idempotent, and incapable of inventing a fact:
 *   `repository` derived from the git remote, the release workflow, a `checks.json`
 *   assembled from the rules the project already passes, `.gitignore` entries,
 *   a `market.json` whose line is taken from the project's own description, and
 *   the template skeletons for files that are simply absent.
 * - **decide** — a real choice the owner has to make: which preset a tool belongs
 *   to, whether the project ships a client half, whether it is published at all.
 * - **manual** — reported because acting on it needs knowledge this tool does not
 *   have: whether a restated preset block is still current after a DSH upgrade,
 *   whether a market line that fails its rules should be rewritten.
 *
 * The one write that touches an existing generated file is the release workflow,
 * and it only fires when the file carries the template's own marker — a file this
 * tool can prove it wrote. Everything else is create-only or append-only, so
 * running this against someone else's project cannot quietly reformat their work.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { hostLevelRows, inspectBundle } from './bundle-check.js'
import { readRemote } from './market.js'
import { covers, runRules } from './rules.js'
import { scaffold } from './scaffold.js'
import { MANIFEST_ITEMS, STANDARD_VERSION, resolveEntry, standardFiles, standardRules } from './standard.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const WORKFLOW_TEMPLATE = join(packageRoot, 'templates/bundle/github-release.yml.tpl')
/** The line the template stamps into the workflow, so ownership is provable. */
const WORKFLOW_MARKER = 'dsh-plugin-creator:generated'
/** Files that may be created from the rendered template when the project lacks them. */
const SKELETON_FILES = new Set([
  'README.md',
  'icon.svg',
  'locale/en.json',
  'locale/zh.json',
  '.gitignore',
  '.gitattributes',
])

/** A working tree with uncommitted changes cannot be rolled back. */
export function workingTreeState(directory) {
  const inside = spawnSync('git rev-parse --is-inside-work-tree', {
    cwd: directory, encoding: 'utf8', shell: true, windowsHide: true,
  })
  if (inside.status !== 0 || (inside.stdout ?? '').trim() !== 'true') {
    return { git: false, clean: false, detail: 'not a git work tree' }
  }
  const status = spawnSync('git status --porcelain', {
    cwd: directory, encoding: 'utf8', shell: true, windowsHide: true,
  })
  const dirty = (status.stdout ?? '').trim().split('\n').filter(line => line.length > 0)
  return {
    git: true,
    clean: dirty.length === 0,
    detail: dirty.length === 0 ? 'clean' : `${dirty.length} uncommitted path(s)`,
    paths: dirty.map(line => line.slice(3)),
  }
}

/**
 * What kind of plugin this project is, as far as the standard cares.
 *
 * Read from files, not declared: a project that claims one shape and has another
 * is exactly the case conformance exists to find.
 */
export function detectShape(directory, manifest) {
  const patchPath = typeof manifest?.dsh?.bundle?.patch === 'string'
    ? join(directory, manifest.dsh.bundle.patch)
    : undefined
  let patch = ''
  if (patchPath !== undefined && existsSync(patchPath)) patch = readFileSync(patchPath, 'utf8')
  const rows = patch.length === 0 ? [] : hostLevelRows(patch)
  const restatesPreset = /dsh-agent-preset/.test(patch) && /^[ \t]*plugins:/m.test(patch)
  const scope = rows.length > 0 ? 'host' : restatesPreset ? 'preset' : undefined

  // The entry text decides whether a tool is registered from the Host half; the
  // entry *path* comes from the manifest, which is what the standard requires.
  const declaredEntry = resolveEntry(manifest)
  const entryText = declaredEntry !== undefined && existsSync(join(directory, declaredEntry))
    ? readFileSync(join(directory, declaredEntry), 'utf8')
    : ''
  const skillDirs = existsSync(join(directory, 'skills'))
    ? readdirSync(join(directory, 'skills'), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name)
    : []
  return {
    bundle: typeof manifest?.dsh?.bundle?.patch === 'string',
    scope,
    entry: declaredEntry,
    withTool: existsSync(join(directory, 'tools')) || /\.tools\.register\s*\(/.test(entryText),
    withSkill: skillDirs.length > 0,
    skillNames: skillDirs,
    hasZh: existsSync(join(directory, 'locale', 'zh.json')),
    client: manifest?.dsh?.client !== undefined,
  }
}

/**
 * Audit one project against the standard. Read-only.
 *
 * @returns {Promise<{directory: string, manifest: object, shape: object, bundle: object,
 *   remote: string|undefined, tree: object, items: object[], summary: object}>}
 */
export async function auditConformance(directory) {
  const target = resolve(directory)
  const manifestPath = join(target, 'package.json')
  if (!existsSync(manifestPath)) {
    // Monorepos keep the plugin in a subdirectory; say so instead of throwing ENOENT.
    throw new Error(`not a plugin package: ${target} has no package.json (a monorepo's plugin usually lives in a subdirectory such as plugin/)`)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const shape = detectShape(target, manifest)
  const bundle = await inspectBundle(target)
  const remote = readRemote(target)
  const tree = workingTreeState(target)
  const items = []

  // --- the shape itself -----------------------------------------------------
  if (!shape.bundle) {
    items.push(item('standard:bundle', 'warn',
      'package.json declares no dsh.bundle.patch, so this package is not a bundle: the file half of the standard (patch, entry, checks, workflow) describes bundles and does not apply here',
      'the standard covers a bundle; a client-only or profile package needs a different one',
      { fix: 'decide' }))
  }

  // --- the files ------------------------------------------------------------
  // Two standard paths are not fixed names: the entry module is whatever the
  // manifest exports as ".", and the checks file may be either conventional name.
  // A standard that demanded `index.js` would report a correct package as broken.
  const declared = readDeclaredRules(target)
  const entry = resolveEntry(manifest)
  const checksPath = declared.exists ? declared.path : 'checks.json'
  const present = new Set()
  if (shape.bundle) {
    for (const file of standardFiles(shape)) {
      const path = file.path === 'index.js' && entry !== undefined
        ? entry
        : file.path === 'checks.json'
          ? checksPath
          : resolveSkillPath(target, file.path, shape)
      if (existsSync(join(target, path))) {
        present.add(path)
        items.push(item(`file:${path}`, 'pass', `${path} is present`, file.why))
        if (path === '.gitignore') addMissingGitignoreEntries(target, present, items)
        continue
      }
      // checks.json and market.json are assembled from the project rather than
      // copied, because their content is a statement about this project.
      if (path === 'checks.json' || path === 'market.json') continue
      const create = SKELETON_FILES.has(path)
        ? { id: `add-${slug(path)}`, kind: 'copy-template', path, detail: `create ${path} from the template skeleton${path === 'icon.svg' ? ' (a placeholder: replace it)' : ''}`, payload: { source: 'rendered' } }
        : path === '.github/workflows/release.yml'
          ? { id: 'add-ci-workflow', kind: 'copy-template', path, detail: 'add the tag-driven release workflow (check, pack, publish, GitHub Release, verify)', payload: { source: 'workflow' } }
          : undefined
      // A project that treats `files` as an allowlist would go red the moment a
      // repo-level file appeared outside it — normalisation must not do that.
      const conflict = create === undefined ? undefined : allowlistConflict(target, manifest, path)
      items.push(item(`file:${path}`, 'fail',
        conflict ?? `${path} is missing`,
        file.why,
        create === undefined
          ? { fix: 'decide', note: `the template generates ${path}; decide whether this project should carry it` }
          : conflict === undefined
            ? { fix: 'auto', action: create }
            : { fix: 'decide', note: conflict }))
    }
    // checks.json and market.json are assembled from the project, not copied.
    if (!declared.exists) {
      const conflict = allowlistConflict(target, manifest, 'checks.json')
      items.push(item('checks:missing', 'fail', conflict ?? 'checks.json is missing, so nothing runs the project\'s own boundaries',
        'without it nothing catches a broken doc link, a drifted locale key, or a release pipeline that lost its tag trigger',
        conflict === undefined
          ? { fix: 'auto', action: { id: 'add-checks-json', kind: 'write-checks', path: 'checks.json', detail: 'create checks.json', payload: {} } }
          : { fix: 'decide', note: conflict }))
    }
    if (!existsSync(join(target, 'market.json'))) {
      const conflict = allowlistConflict(target, manifest, 'market.json')
      items.push(item('market:missing', 'fail', conflict ?? 'market.json is missing, so the marketplace entry has to be written by hand',
        'the entry is generated from this file; hand-written entries drift from the package',
        conflict === undefined
          ? { fix: 'auto', action: { id: 'add-market-json', kind: 'write-market', path: 'market.json', detail: 'create a market.json from the project\'s own description', payload: {} } }
          : { fix: 'decide', note: conflict }))
    }
  }

  // --- the release pipeline --------------------------------------------------
  if (shape.bundle && present.has('.github/workflows/release.yml')) {
    const pipeline = await runRules(target, [{ id: 'release:pipeline', type: 'release-pipeline', workflow: '.github/workflows/release.yml' }])
    const check = pipeline.checks[0]
    if (check.status === 'pass') {
      items.push(item('ci:pipeline', 'pass', check.message, 'a tag cuts nothing without this pipeline'))
    } else {
      const current = readFileSync(join(target, '.github/workflows/release.yml'), 'utf8')
      const ours = current.includes(WORKFLOW_MARKER)
      const expected = renderWorkflow(WORKFLOW_TEMPLATE)
      const staleTemplate = ours && current !== expected
      items.push(item('ci:pipeline', 'fail', check.message,
        'without the fixed pipeline a release is a sequence someone has to remember',
        staleTemplate
          ? {
              fix: 'auto',
              action: {
                id: 'update-ci-workflow',
                kind: 'replace-file',
                path: '.github/workflows/release.yml',
                detail: 'replace the workflow with the current template (the file carries this toolkit\'s marker, so it is ours to replace)',
                payload: { source: 'workflow' },
              },
            }
          : {
              fix: 'decide',
              note: ours
                ? 'the workflow carries this toolkit\'s marker but differs from the current template in ways the pipeline check does not name; read the diff before replacing it'
                : 'this workflow is not the template\'s, so replacing it would throw away whatever is in it: port the four pipeline steps into it instead',
            }))
    }
  }

  // --- the rules the project declares ---------------------------------------
  if (shape.bundle && declared.exists) {
    const wanted = standardRules(shape)
    const missing = wanted.filter(rule => !declared.ids.has(rule.id))
    if (missing.length > 0) {
      const run = await runRules(target, missing)
      const passing = run.checks.filter(check => check.status === 'pass').map(check => check.id)
      const addable = missing.filter(rule => passing.includes(rule.id))
      const failing = run.checks.filter(check => check.status !== 'pass')
      if (addable.length > 0) {
        items.push(item('checks:coverage', 'warn',
          `checks.json does not declare ${addable.length} standard rule(s) this project already passes: ${addable.map(rule => rule.id).join(', ')}`,
          'a rule the project passes today is a boundary it can enforce for free',
          {
            fix: 'auto',
            action: {
              id: 'merge-checks-rules',
              kind: 'write-checks',
              path: declared.path,
              detail: `add ${addable.length} rule(s) this project already passes, keeping every entry it declares: ${addable.map(rule => rule.id).join(', ')}`,
              payload: { rules: addable },
            },
          }))
      }
      if (failing.length > 0) {
        items.push(item('checks:failing', 'manual',
          `${failing.length} standard rule(s) fail on this project today, so they are not added: ${failing.map(check => `${check.id} (${check.message.slice(0, 160)})`).join('; ')}`,
          'normalisation must not turn a project red: fix these first, then run this again and they join checks.json',
          { fix: 'manual' }))
      }
    } else {
      items.push(item('checks:coverage', 'pass', 'checks.json declares every standard rule for this shape',
        'the standard cannot quietly erode if the project declares it'))
    }
    if (declared.version === undefined || declared.version < STANDARD_VERSION) {
      items.push(item('checks:standard', 'warn',
        declared.version === undefined
          ? `checks.json records no standard version; the current template is ${STANDARD_VERSION}`
          : `checks.json declares standard ${declared.version}; the current template is ${STANDARD_VERSION}`,
        'the number is how a later run knows this project predates a standard change',
        {
          fix: 'auto',
          action: {
            id: 'bump-checks-standard',
            kind: 'bump-standard',
            path: declared.path,
            detail: `record standard ${STANDARD_VERSION} in checks.json`,
            payload: { standard: STANDARD_VERSION },
          },
        }))
    }
  }

  // --- the manifest ---------------------------------------------------------
  for (const requirement of MANIFEST_ITEMS) {
    const verdict = manifestVerdict(requirement.id, manifest, remote)
    if (verdict === undefined) continue
    items.push(item(requirement.id, verdict.status, verdict.detail, requirement.why, verdict))
  }

  // --- what only a person can decide ---------------------------------------
  if (shape.bundle && present.has('cordis.patch.yml')) {
    const patch = readFileSync(join(target, 'cordis.patch.yml'), 'utf8')
    if (/dsh-agent-preset/.test(patch) && /^[ \t]*plugins:/m.test(patch)) {
      items.push(item('patch:drift', 'manual',
        'cordis.patch.yml overrides a shipped preset, and a patch replaces the whole config: the copied block goes stale when DSH adds a row to that preset',
        're-copy the shipped block after every DSH upgrade, then diff it',
        { fix: 'manual' }))
    }
  }
  for (const check of bundle.checks.filter(entry => entry.status === 'fail')) {
    items.push(item(`bundle:${check.id}`, 'decide', check.message,
      'this is what dsh_plugin_check reports; fixing it needs the plugin\'s intent, not a template',
      { fix: 'decide' }))
  }
  const scopeCheck = bundle.checks.find(entry => entry.id === 'patch-scope')
  if (scopeCheck !== undefined && scopeCheck.status === 'warn') {
    items.push(item('patch:scope', 'manual', scopeCheck.message,
      'the right scope is a decision about the plugin\'s purpose, and a Host row is legitimate when the plugin is deployment-wide',
      { fix: 'manual' }))
  }

  return {
    directory: target,
    manifest,
    shape,
    bundle,
    remote,
    tree,
    items,
    summary: countBy(items),
  }
}

/**
 * Turn an audit into a plan. Pure: no writes, so a dry run costs nothing.
 */
export function planConformance(audit) {
  const actions = []
  const decisions = []
  const manual = []
  for (const entry of audit.items) {
    if (entry.action !== undefined) actions.push({ id: entry.action.id, path: entry.action.path, detail: entry.action.detail, kind: entry.action.kind, payload: entry.action.payload })
    else if (entry.fix === 'decide') decisions.push({ id: entry.id, detail: entry.detail })
    else if (entry.fix === 'manual' && entry.status !== 'pass') manual.push({ id: entry.id, detail: entry.detail })
  }
  const tree = audit.tree
  return {
    directory: audit.directory,
    manifest: audit.manifest,
    shape: audit.shape,
    summary: audit.summary,
    actions,
    decisions,
    manual,
    blocked: tree.git === true && tree.clean === false
      ? `working tree is dirty (${tree.detail}): commit or stash first, or pass force`
      : undefined,
  }
}

/**
 * Apply the auto half. Every write is create-only, append-only, or an edit the
 * plan can prove: an existing file the owner wrote is never reformatted.
 */
export async function applyConformance(plan, options = {}) {
  const { directory } = plan
  if (plan.blocked !== undefined && options.force !== true) {
    throw new Error(`conform: ${plan.blocked}`)
  }
  const dryRun = options.dryRun === true
  const applied = []
  const skipped = []
  let rendered

  const renderSkeleton = async () => {
    if (rendered !== undefined) return rendered
    rendered = await renderTemplate(plan)
    return rendered
  }

  for (const action of orderedActions(plan.actions)) {
    const target = join(directory, action.path)
    // `write-checks` may edit a file that is already there, but `add-checks-json`
    // means the plan saw no file at all: one that appeared in between is not ours
    // to fill in, and the plan said it would create it.
    const editable = ['insert-field', 'append-lines', 'write-checks', 'bump-standard', 'replace-file']
    const mayEdit = editable.includes(action.kind) && action.id !== 'add-checks-json'
    if (!mayEdit && existsSync(target)) {
      skipped.push({ id: action.id, path: action.path, reason: 'already exists; not overwritten' })
      continue
    }
    if (dryRun) {
      applied.push({ id: action.id, path: action.path, dryRun: true })
      continue
    }
    switch (action.kind) {
      case 'insert-field': {
        const source = readFileSync(join(directory, 'package.json'), 'utf8')
        const manifest = JSON.parse(source)
        if (manifest.repository !== undefined) {
          skipped.push({ id: action.id, path: action.path, reason: 'repository is already declared' })
          break
        }
        writeFileSync(join(directory, 'package.json'), insertField(source, 'repository', action.payload.repository), 'utf8')
        applied.push({ id: action.id, path: action.path, detail: `repository: ${action.payload.repository.url}` })
        break
      }
      case 'copy-template': {
        const source = action.payload.source === 'workflow'
          ? renderWorkflow(WORKFLOW_TEMPLATE)
          : (await renderSkeleton()).files[action.path]
        if (source === undefined) {
          skipped.push({ id: action.id, path: action.path, reason: 'the template renders no file at this path' })
          break
        }
        ensureDirectory(target)
        writeFileSync(target, source, 'utf8')
        applied.push({ id: action.id, path: action.path, detail: 'from the template' })
        break
      }
      case 'replace-file': {
        const current = readFileSync(target, 'utf8')
        if (!current.includes(WORKFLOW_MARKER)) {
          skipped.push({ id: action.id, path: action.path, reason: 'the file does not carry this toolkit\'s marker, so it is not ours to replace' })
          break
        }
        const next = renderWorkflow(WORKFLOW_TEMPLATE)
        if (current === next) {
          skipped.push({ id: action.id, path: action.path, reason: 'already the current template' })
          break
        }
        writeFileSync(target, next, 'utf8')
        applied.push({ id: action.id, path: action.path, detail: 'replaced with the current template (the old file is in git)' })
        break
      }
      case 'write-checks': {
        const rules = action.payload.rules ?? await rulesThatPass(plan)
        const declared = readDeclaredRules(directory)
        const body = declared.exists && declared.raw !== undefined
          ? mergeChecks(declared.raw, rules, STANDARD_VERSION)
          : `${JSON.stringify({
              version: 1,
              standard: STANDARD_VERSION,
              description: `Project checks for ${String(plan.manifest?.name ?? 'this project')}. Run them with the dsh_project_check tool, or with scripts/check-project.mjs from dsh-plugin-creator. Rules are data; the rule reference is that package's docs/CHECKS.md.`,
              rules,
            }, null, 2)}\n`
        writeFileSync(target, body, 'utf8')
        applied.push({ id: action.id, path: action.path, detail: `${rules.length} rule(s) the project already passes` })
        break
      }
      case 'bump-standard': {
        const raw = existsSync(target) ? readFileSync(target, 'utf8') : undefined
        if (raw === undefined) {
          skipped.push({ id: action.id, path: action.path, reason: 'no checks.json to record it in' })
          break
        }
        writeFileSync(target, setStandardField(raw, action.payload.standard), 'utf8')
        applied.push({ id: action.id, path: action.path, detail: `standard ${action.payload.standard}` })
        break
      }
      case 'append-lines': {
        const existing = existsSync(target) ? readFileSync(target, 'utf8') : ''
        const prefix = existing.length === 0 || existing.endsWith('\n') ? '' : '\n'
        writeFileSync(target, `${existing}${prefix}${action.payload.entries.join('\n')}\n`, 'utf8')
        applied.push({ id: action.id, path: action.path, detail: action.payload.entries.join(', ') })
        break
      }
      case 'write-market': {
        const body = {
          category: 'dev',
          description: { en: marketLine(directory, plan.manifest) },
          _note: 'The marketplace reads description.en as a claim about this package. Read it before submitting, and add description.zh if you work in Chinese.',
        }
        writeFileSync(target, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
        applied.push({ id: action.id, path: action.path, detail: 'draft: read the description before submitting' })
        break
      }
      default:
        skipped.push({ id: action.id, path: action.path, reason: 'unknown action' })
    }
  }

  if (rendered !== undefined) rmSync(rendered.root, { recursive: true, force: true })
  return { directory: relative(process.cwd(), directory) || '.', applied, skipped, dryRun }
}

/** audit → plan → apply, the shape both fronts call. */
export async function conform(directory, options = {}) {
  const audit = await auditConformance(directory)
  const plan = planConformance(audit)
  if (options.planOnly === true) return { audit, plan }
  const result = await applyConformance(plan, options)
  return { audit, plan, result }
}

// --- helpers ---------------------------------------------------------------

function item(id, status, detail, why, extra = {}) {
  return { id, status, detail, why, fix: extra.fix ?? (status === 'pass' ? 'none' : 'manual'), ...(extra.note === undefined ? {} : { note: extra.note }), ...(extra.action === undefined ? {} : { action: extra.action }) }
}

function countBy(items) {
  const summary = { pass: 0, warn: 0, fail: 0 }
  for (const entry of items) {
    if (entry.status === 'pass') summary.pass += 1
    else if (entry.status === 'warn') summary.warn += 1
    else if (entry.status === 'fail') summary.fail += 1
  }
  return summary
}

function manifestVerdict(id, manifest, remote) {
  switch (id) {
    case 'manifest:repository':
      if (manifest.repository !== undefined) return { status: 'pass', detail: `repository: ${typeof manifest.repository === 'string' ? manifest.repository : manifest.repository.url}` }
      if (remote === undefined) return { status: 'manual', detail: 'package.json has no repository field, and this project has no git remote to derive one from', fix: 'manual' }
      return {
        status: 'fail',
        detail: `package.json has no repository field; it can be derived from the git remote (${remote})`,
        fix: 'auto',
        action: {
          id: 'add-repository',
          kind: 'insert-field',
          path: 'package.json',
          detail: `add repository: git+https://github.com/${remote}.git (from the git remote)`,
          payload: { repository: { type: 'git', url: `git+https://github.com/${remote}.git` } },
        },
      }
    case 'manifest:engines':
      if (manifest.engines?.dsh !== undefined) return { status: 'pass', detail: `engines.dsh: ${manifest.engines.dsh}` }
      if (manifest.dependencies?.['@deepseek-ai/dsh'] !== undefined || manifest.peerDependencies?.['@deepseek-ai/dsh'] !== undefined) {
        return { status: 'pass', detail: 'compatibility is declared through the @deepseek-ai/dsh dependency' }
      }
      return { status: 'warn', detail: 'package.json declares no engines.dsh and no @deepseek-ai/dsh dependency', fix: 'decide' }
    case 'manifest:files':
      if (Array.isArray(manifest.files)) return { status: 'pass', detail: `files lists ${manifest.files.length} entries` }
      return { status: 'warn', detail: 'package.json has no "files" whitelist', fix: 'decide' }
    case 'manifest:private':
      if (manifest.private !== true) return { status: 'pass', detail: 'not marked private' }
      return { status: 'warn', detail: 'private: true blocks npm publish, so a tag-driven release publishes nothing', fix: 'manual' }
    default:
      return undefined
  }
}

/** `skills/{skillName}/SKILL.md` resolved against what is actually in skills/. */
function resolveSkillPath(directory, path, shape) {
  if (!path.startsWith('skills/')) return path
  const name = shape.skillNames?.[0]
  return name === undefined ? path : path.replace('{skillName}', name)
}

/** A file the project declares, read leniently: a broken checks.json is reported, not thrown. */
/**
 * The checks file the project declares, read leniently: both conventional names
 * count, and a broken file is reported rather than thrown.
 */
function readDeclaredRules(directory) {
  const found = ['checks.json', 'dsh-checks.json']
    .map(name => join(directory, name))
    .find(path => existsSync(path))
  if (found === undefined) return { exists: false, ids: new Set(), version: undefined, path: 'checks.json' }
  const path = relative(directory, found).split('\\').join('/')
  let raw
  try {
    raw = readFileSync(found, 'utf8')
  } catch {
    return { exists: true, path, ids: new Set(), version: undefined }
  }
  try {
    const parsed = JSON.parse(raw)
    return {
      exists: true,
      path,
      raw,
      ids: new Set((parsed.rules ?? []).map(rule => rule.id).filter(id => typeof id === 'string')),
      version: typeof parsed.standard === 'number' ? parsed.standard : undefined,
      config: parsed,
    }
  } catch {
    return { exists: true, path, raw, ids: new Set(), version: undefined, broken: true }
  }
}



/** Rules the project passes right now, so a starter file never turns it red. */
async function rulesThatPass(plan) {
  const wanted = standardRules(plan.shape)
  const run = await runRules(plan.directory, wanted)
  const passing = new Set(run.checks.filter(check => check.status === 'pass').map(check => check.id))
  return wanted.filter(rule => passing.has(rule.id))
}

/**
 * Add rules to a `checks.json` without reformatting the rest of it.
 *
 * Text surgery rather than `JSON.stringify`: the owner's key order, indentation,
 * and comments-in-spirit (the description line) are theirs. The result is
 * re-parsed before it is written, and a file whose array cannot be located
 * textually falls back to a full re-serialisation — reported, not silent.
 */
export function mergeChecks(raw, rules, standard) {
  if (rules.length === 0) return setStandardField(raw, standard)
  const located = locateRulesArray(raw)
  if (located === undefined) {
    const parsed = JSON.parse(raw)
    parsed.standard = standard
    parsed.rules = [...(parsed.rules ?? []), ...rules]
    return `${JSON.stringify(parsed, null, 2)}\n`
  }
  const indent = located.indent
  // A one-line checks file stays one line: the owner wrote it that way on
  // purpose, and a merge should not reformat a file it is only adding to.
  const singleLine = !raw.trimEnd().includes('\n')
  const rendered = rules
    .map(rule => (singleLine ? JSON.stringify(rule) : `${indent}${JSON.stringify(rule, null, 2).split('\n').join(`\n${indent}`)}`))
    .join(singleLine ? ',' : ',\n')
  const body = located.empty
    ? `${rendered}${located.after}`
    : `${located.before}${singleLine ? ',' : ',\n'}${rendered}${located.after}`
  const merged = `${raw.slice(0, located.start)}${body}${raw.slice(located.end)}`
  JSON.parse(merged)
  return setStandardField(merged, standard)
}

/** Set (or insert) the top-level `standard` number, leaving everything else alone. */
export function setStandardField(raw, standard) {
  if (typeof standard !== 'number') return raw
  // Keep whatever spacing the owner used around the colon: this is an edit, not
  // a reformat.
  if (/"standard"\s*:\s*\d+/.test(raw)) return raw.replace(/("standard"\s*:\s*)\d+/, `$1${standard}`)
  const open = raw.indexOf('{')
  if (open < 0) return raw
  const rest = raw.slice(open + 1)
  // A one-line document stays one line; a pretty-printed one keeps its indent.
  const separator = raw.includes('\n') && rest.trimStart().startsWith('"')
    ? `\n  "standard": ${standard},`
    : `"standard": ${standard},`
  const candidate = `${raw.slice(0, open + 1)}${separator}${rest}`
  JSON.parse(candidate)
  return candidate
}

/**
 * Find the `rules` array's insertion point, respecting the file's own indent.
 * @returns {{start: number, end: number, before: string, after: string, indent: string, empty: boolean}|undefined}
 */
function locateRulesArray(raw) {
  const key = /"rules"\s*:\s*\[/.exec(raw)
  if (key === null) return undefined
  const open = raw.indexOf('[', key.index)
  const close = matchBracket(raw, open)
  if (close === undefined) return undefined
  const inner = raw.slice(open + 1, close)
  const empty = inner.trim().length === 0
  // The indent the owner already uses for an entry beats any guess: a file whose
  // array is laid out at four spaces must not gain six-space neighbours.
  const existing = /\n([ \t]+)\S/.exec(inner)
  const baseIndent = (/^[ \t]*/m.exec(raw.slice(raw.indexOf('\n') + 1)) ?? [''])[0]
  const itemIndent = existing === null ? `${baseIndent}  ` : existing[1]
  const lastItem = /[}\]]\s*$/.test(inner) ? inner.replace(/\s+$/, '') : ''
  return {
    start: open + 1,
    end: close,
    before: empty ? '' : lastItem,
    after: empty ? inner : inner.slice(lastItem.length),
    indent: itemIndent,
    empty,
  }
}

/** Index of the `]` that closes the `[` at `open`, skipping string literals. */
function matchBracket(text, open) {
  let depth = 0
  let quote
  for (let index = open; index < text.length; index += 1) {
    const character = text[index]
    if (quote !== undefined) {
      if (character === '\\') index += 1
      else if (character === quote) quote = undefined
      continue
    }
    if (character === '"') { quote = character; continue }
    if (character === '[') depth += 1
    else if (character === ']') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return undefined
}

/**
 * Render the template for this project's shape into a throwaway directory.
 *
 * The skeletons a half-written project needs (README, icon, locale, .gitignore)
 * are the template's own files, so they are rendered by the template rather than
 * written out a second time here — one source for what the standard looks like.
 */
async function renderTemplate(plan) {
  const root = mkdtempSync(join(tmpdir(), 'conform-'))
  const directory = join(root, 'project')
  const meta = readMeta(plan.directory)
  const values = {
    dest: directory,
    packageName: String(plan.manifest?.name ?? 'dsh-plugin-unnamed'),
    title: meta.title ?? String(plan.manifest?.name ?? 'Unnamed plugin'),
    description: meta.description ?? String(plan.manifest?.description ?? 'TODO: one sentence on what this plugin does.'),
    version: String(plan.manifest?.version ?? '0.1.0'),
    withTool: plan.shape.withTool,
    withSkill: plan.shape.withSkill,
    skillName: plan.shape.skillNames?.[0],
    scope: plan.shape.scope ?? 'host',
  }
  await scaffold(values)
  const files = {}
  for (const name of ['README.md', 'icon.svg', 'locale/en.json', 'locale/zh.json', '.gitignore', '.gitattributes']) {
    const path = join(directory, name)
    if (existsSync(path)) files[name] = readFileSync(path, 'utf8')
  }
  return { root, files }
}

/** Title and description as the project itself states them. */
function readMeta(directory) {
  const locals = ['en', 'zh'].map(locale => join(directory, 'locale', `${locale}.json`)).filter(path => existsSync(path))
  for (const path of locals) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (typeof parsed?.meta?.title === 'string' && parsed.meta.title.length > 0) {
        return { title: parsed.meta.title, description: parsed.meta.description }
      }
    } catch {
      // A broken dictionary is the bundle check's finding, not this function's.
    }
  }
  return {}
}

/** A one-line draft, marked as a draft: the marketplace line is a claim. */
function marketLine(directory, manifest) {
  const meta = readMeta(directory)
  const text = String(meta.description ?? manifest.description ?? '').trim()
  const first = /^.*?[.。](?=\s|$)/.exec(text)
  const line = first === null ? text : first[0]
  if (line.length === 0) return 'TODO: one sentence on what this plugin does, ending with a period.'
  return /[.。]$/.test(line) ? line : `${line}.`
}

function ensureDirectory(path) {
  execFileSync(process.execPath, ['-e', 'require("fs").mkdirSync(process.argv[1],{recursive:true})', resolve(path, '..')], { windowsHide: true })
}

/**
 * The order actions are applied in, which matters for exactly one pair: the
 * rules written into `checks.json` are the ones the project passes, so the
 * release workflow has to exist before its rule is evaluated — otherwise the
 * first run writes a rules file that is already behind, and the second run has to
 * fix it. Everything else is independent, and the sort is stable.
 */
function orderedActions(actions) {
  const rank = action => (action.kind === 'write-checks' ? 1 : 0)
  return [...actions].sort((left, right) => rank(left) - rank(right))
}

/**
 * `.gitignore` exists but does not ignore what a plugin project always produces.
 *
 * Append-only: the owner's own lines are theirs, and a line that is already
 * there is not added twice.
 */
function addMissingGitignoreEntries(directory, present, items) {
  const wanted = ['node_modules/', 'tmp/']
  const text = readFileSync(join(directory, '.gitignore'), 'utf8')
  const missing = wanted.filter(entry => !text.split(/\r?\n/).some(line => line.trim() === entry))
  if (missing.length === 0) return
  present.add('.gitignore')
  items.push(item('add-gitignore-entries', 'warn',
    `.gitignore does not ignore ${missing.join(' and ')}`,
    'a sandbox home, its model credentials, and node_modules all live under those paths',
    {
      fix: 'auto',
      action: {
        id: 'append-gitignore',
        kind: 'append-lines',
        path: '.gitignore',
        detail: `append ${missing.join(' and ')} to .gitignore`,
        payload: { entries: missing },
      },
    }))
}

/**
 * Would adding this repo-level file turn the project's own check red?
 *
 * A project that declares `files-listed` treats `package.json#files` as an
 * allowlist: every file must be covered or excluded. Writing `market.json` (or a
 * workflow, or a checks file) into such a project makes its own self-check fail,
 * which is exactly what normalisation must never do — so it becomes a decision
 * with the reason, not a write.
 */
function allowlistConflict(directory, manifest, path) {
  const declared = readDeclaredRules(directory)
  const rules = (declared.config?.rules ?? []).filter(rule => rule.type === 'files-listed')
  for (const rule of rules) {
    if ((rule.exclude ?? []).some(pattern => covers(pattern, path))) continue
    if ((manifest.files ?? []).some(pattern => covers(pattern, path))) continue
    return `checks.json's "${rule.id ?? 'files-listed'}" rule treats package.json "files" as an allowlist and ${path} is not in it, so adding the file would turn the project's own check red`
  }
  return undefined
}

function slug(path) {
  return path.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase()
}

/** Render the release workflow: the template escapes Actions contexts for the generator. */
export function renderWorkflow(templatePath = WORKFLOW_TEMPLATE) {
  return readFileSync(templatePath, 'utf8').replaceAll('$\\{{', '${{')
}

/** Insert one top-level field into a JSON document without reformatting the rest. */
export function insertField(source, key, value) {
  const close = source.lastIndexOf('}')
  const head = source.slice(0, close)
  const tail = source.slice(close)
  const trimmed = head.replace(/[\s,]+$/, '')
  const needsComma = !trimmed.endsWith('{')
  const singleLine = !head.includes('\n')
  const indent = singleLine ? '' : ((source.match(/\n([ \t]+)"/) ?? [])[1] ?? '  ')
  const rendered = singleLine
    ? JSON.stringify(value)
    : JSON.stringify(value, null, indent.length).replace(/\n/g, `\n${indent}`)
  const separator = singleLine ? '' : `\n${indent}`
  return `${trimmed}${needsComma ? ',' : ''}${separator}"${key}": ${rendered}${singleLine ? '' : '\n'}${tail}`
}