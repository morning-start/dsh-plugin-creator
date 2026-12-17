/**
 * Read-only structural check of a DSH bundle directory.
 *
 * Shared by the `dsh_plugin_check` tool and the scaffolder, which runs it on
 * whatever it just generated. Node built-ins only: a preset row resolves its
 * imports from the profile, so `@deepseek-ai/*` helpers are not importable here.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { maskSource, offsetOfLine } from './rules.js'

/** Plugin Manager's per-image icon limit. */
const MAX_ICON_BYTES = 256 * 1024
const ICON_EXTENSIONS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp'])

/**
 * Run every check against one bundle directory.
 * @param {string} root - package directory (resolved inside).
 * @returns {Promise<{ok: boolean, target: string, summary: {pass: number, warn: number, fail: number}, checks: {id: string, status: string, message: string}[]}>}
 */
export async function inspectBundle(root) {
  const target = resolve(root)
  /** @type {{id: string, status: string, message: string}[]} */
  const checks = []
  const add = (id, status, message) => { checks.push({ id, status, message }) }

  let info
  try {
    info = await stat(target)
  } catch {
    add('directory', 'fail', `no such directory: ${target}`)
    return finish(target, checks)
  }
  if (!info.isDirectory()) {
    add('directory', 'fail', `not a directory: ${target}`)
    return finish(target, checks)
  }

  let manifest
  try {
    manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
    add('manifest', 'pass', 'package.json is valid JSON')
  } catch (error) {
    add('manifest', 'fail', `package.json unreadable or invalid: ${message(error)}`)
    return finish(target, checks)
  }

  checkIdentity(manifest, add)
  checkEntry(manifest, target, add)
  checkManifestShape(manifest, target, add)
  const patchPath = await checkPatch(manifest, target, add)
  checkLocaleExports(manifest, add)
  const meta = await checkLocaleFiles(target, add)
  await checkIcon(manifest, target, add)
  await checkDetail(meta, target, add)
  checkFilesWhitelist(manifest, add)
  if (patchPath !== undefined) await checkPatchBody(patchPath, add)
  await checkPrivacy(target, add)
  await checkSecurity(manifest, target, add)
  await checkSessionMessages(target, add)

  return finish(target, checks)
}

function finish(target, checks) {
  const count = (status) => checks.filter(check => check.status === status).length
  const summary = { pass: count('pass'), warn: count('warn'), fail: count('fail') }
  return { ok: summary.fail === 0, target, summary, checks }
}

function checkIdentity(manifest, add) {
  if (typeof manifest.name === 'string' && manifest.name.length > 0) {
    add('name', 'pass', `name: ${manifest.name}`)
  } else {
    add('name', 'fail', 'package.json declares no name')
  }
  if (typeof manifest.version === 'string' && manifest.version.length > 0) {
    add('version', 'pass', `version: ${manifest.version}`)
  } else {
    add('version', 'fail', 'package.json declares no version; Plugin Manager cannot update or compare it')
  }
}

function checkEntry(manifest, root, add) {
  const entry = resolveExport(manifest.exports?.['.'] ?? manifest.main)
  if (entry === undefined) {
    add('entry', 'fail', 'package.json exports no entry module ("." export or main)')
    return
  }
  const path = resolve(root, entry)
  if (!inside(root, path)) {
    add('entry', 'fail', `entry module escapes the package: ${entry}`)
    return
  }
  add('entry', 'pass', `entry module: ${entry}`)
}

function checkManifestShape(manifest, root, add) {
  const dsh = manifest.dsh
  if (dsh === undefined) {
    add('dsh-shape', 'warn', 'no dsh field: this package is not a bundle, a client plugin, or a profile')
    return
  }
  if (dsh === null || typeof dsh !== 'object' || Array.isArray(dsh)) {
    add('dsh-shape', 'fail', 'dsh must be an object, not an array or a primitive')
    return
  }
  const problems = []
  for (const key of Object.keys(dsh)) {
    if (!['bundle', 'client', 'profile'].includes(key)) problems.push(`unknown dsh field "${key}"`)
  }
  if (dsh.bundle !== undefined && dsh.bundle !== null) {
    const patch = dsh.bundle.patch
    if (typeof patch !== 'string') {
      problems.push('dsh.bundle.patch must be a single string path, not an array or object')
    } else if (!inside(root, resolve(root, patch))) {
      problems.push(`dsh.bundle.patch escapes the package: ${patch}`)
    }
  }
  if (dsh.client !== undefined && manifest.exports?.['./client'] === undefined) {
    problems.push('dsh.client declared but exports["./client"] is missing, so the browser half cannot be served')
  }
  add('dsh-shape', problems.length === 0 ? 'pass' : 'fail',
    problems.length === 0 ? 'the dsh manifest has a recognised shape' : problems.join('; '))
}

async function checkPatch(manifest, root, add) {
  const declared = manifest.dsh?.bundle?.patch
  if (typeof declared !== 'string' || declared.length === 0) {
    add('patch-declared', 'fail', 'package.json declares no dsh.bundle.patch, so this package is not a bundle')
    return undefined
  }
  const path = resolve(root, declared)
  if (!inside(root, path)) {
    add('patch-declared', 'fail', `bundle patch escapes the package: ${declared}`)
    return undefined
  }
  try {
    await stat(path)
  } catch {
    add('patch-declared', 'fail', `dsh.bundle.patch names a missing file: ${declared}`)
    return undefined
  }
  add('patch-declared', 'pass', `bundle patch: ${declared}`)
  return path
}

function checkLocaleExports(manifest, add) {
  const exports = manifest.exports ?? {}
  if (typeof exports['./locale/*.json'] === 'string') {
    add('locale-export', 'pass', 'exports ./locale/*.json')
  } else {
    add('locale-export', 'warn', 'no "./locale/*.json" export: Plugin Manager cannot show a localized title or description')
  }
}

async function checkLocaleFiles(root, add) {
  const directory = join(root, 'locale')
  let names
  try {
    names = await readdir(directory)
  } catch {
    add('locale-en', 'warn', 'no locale/ directory: the bundle falls back to package.json name and description')
    return undefined
  }
  const files = names.filter(file => file.endsWith('.json'))
  if (files.length === 0) {
    add('locale-en', 'warn', 'locale/ holds no .json dictionary')
    return undefined
  }
  add('locale-files', 'pass', `locale dictionaries: ${files.join(', ')}`)

  const english = files.includes('en.json') ? 'en.json' : files[0]
  if (english !== 'en.json') {
    add('locale-en', 'warn', 'no locale/en.json: English falls back to package.json name and description')
  }
  let parsed
  try {
    parsed = JSON.parse(await readFile(join(directory, english), 'utf8'))
  } catch (error) {
    add('locale-en', 'fail', `${english} is not valid JSON: ${message(error)}`)
    return undefined
  }
  const meta = parsed?.meta ?? {}
  const problems = []
  if (typeof meta.title !== 'string' || meta.title.length === 0) problems.push('meta.title')
  if (typeof meta.description !== 'string' || meta.description.length === 0) problems.push('meta.description')
  if (problems.length > 0) {
    add('locale-meta', 'warn', `${english} is missing ${problems.join(' and ')}`)
  } else {
    add('locale-meta', 'pass', `${english} declares meta.title and meta.description`)
  }
  return meta
}

async function checkIcon(manifest, root, add) {
  const declared = manifest.icon ?? resolveExport(manifest.exports?.['./icon'])
  if (typeof declared !== 'string' || declared.length === 0) {
    add('icon', 'warn', 'no icon declared (package.json "icon" or "./icon" export): the panel draws default artwork')
    return
  }
  const path = resolve(root, declared)
  if (!inside(root, path)) {
    add('icon', 'fail', `icon escapes the package: ${declared}`)
    return
  }
  if (!ICON_EXTENSIONS.has(extname(path).toLowerCase())) {
    add('icon', 'fail', `icon must be SVG, PNG, JPEG, or WebP: ${declared}`)
    return
  }
  let info
  try {
    info = await stat(path)
  } catch {
    add('icon', 'fail', `declared icon does not exist: ${declared}`)
    return
  }
  if (info.size === 0) {
    add('icon', 'fail', `icon is empty: ${declared}`)
    return
  }
  if (info.size > MAX_ICON_BYTES) {
    add('icon', 'fail', `icon is ${info.size} bytes, above the ${MAX_ICON_BYTES}-byte limit: ${declared}`)
    return
  }
  add('icon', 'pass', `icon: ${declared} (${info.size} bytes)`)
}

async function checkDetail(meta, root, add) {
  const declared = meta?.detail
  if (declared === undefined) return
  if (typeof declared !== 'string' || declared.length === 0) {
    add('detail', 'fail', 'meta.detail is not a path string')
    return
  }
  if (!/\.(md|markdown)$/i.test(declared)) {
    add('detail', 'fail', `meta.detail must end in .md or .markdown: ${declared}`)
    return
  }
  const path = resolve(root, declared)
  if (!inside(root, path)) {
    add('detail', 'fail', `meta.detail escapes the package: ${declared}`)
    return
  }
  try {
    await stat(path)
  } catch {
    add('detail', 'fail', `meta.detail names a missing document: ${declared}`)
    return
  }
  add('detail', 'pass', `detail document: ${declared}`)
}

function checkFilesWhitelist(manifest, add) {
  const files = manifest.files
  if (!Array.isArray(files)) {
    add('files', 'warn', 'no "files" whitelist: a published package would include test output, tmp/, and other artifacts')
    return
  }
  const patch = manifest.dsh?.bundle?.patch
  const missing = []
  if (typeof patch === 'string' && !covers(files, patch)) missing.push(patch)
  if (!files.some(entry => entry === 'locale' || entry === 'locale/*' || entry.startsWith('locale/'))) {
    missing.push('locale')
  }
  if (missing.length > 0) {
    add('files', 'warn', `"files" omits ${missing.join(', ')}: the packed package would not contain it`)
    return
  }
  add('files', 'pass', `"files" lists ${files.length} entries including the patch and locale`)
}

/**
 * Line-level sanity check of the patch file. This is not a YAML parse: it only
 * catches the two mistakes that fail silently at install time — a patch that
 * carries no rows, and a row naming a relative module that does not exist.
 */
async function checkPatchBody(path, add) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    add('patch-body', 'fail', `patch unreadable: ${message(error)}`)
    return
  }
  if (!/^\s*-\s*(insert:|id:)/m.test(text)) {
    add('patch-body', 'fail', 'patch declares no "insert:" block and no id-targeted row')
    return
  }
  add('patch-body', 'pass', 'patch declares at least one row')
  checkPatchScope(text, add)

  const relativeNames = [...text.matchAll(/^\s*-?\s*name:\s*['"]?(\.[^'"\s]*)['"]?\s*$/gm)].map(match => match[1])
  if (relativeNames.length === 0) return
  const missing = []
  for (const specifier of relativeNames) {
    try {
      await stat(resolve(dirname(path), specifier))
    } catch {
      missing.push(specifier)
    }
  }
  if (missing.length > 0) {
    add('patch-relative', 'fail', `patch names missing relative modules: ${missing.join(', ')}`)
  } else {
    add('patch-relative', 'pass', `patch names ${relativeNames.length} relative module(s), all present`)
  }
}

/**
 * Mount scope: a Host-level row loads in every session, whatever its preset.
 *
 * A `- insert:` block with no `id:` is Host level (it targets the deployment,
 * not a row that already exists), so anything it mounts — a tool, a prompt
 * section, a skill provider — reaches every mode. That is right for a plugin
 * whose job is deployment-wide, and wrong for one that exists to serve a single
 * preset: there, the same bundle should override that preset and append its rows
 * inside it, and every other preset stays untouched.
 *
 * Which rows count is decided by *nesting*, not by how wide the indent happens
 * to be. A previous version treated "indent <= 4" as "left the insert block",
 * which is true only for the `  - insert:` spelling: the equally common
 * `- insert:` puts its children at indent 4 as well, so the inserted row was
 * itself reported as Host level. The same bundle was flagged or accepted
 * depending on two spaces. Three shapes exist and all three are read by nesting:
 *
 *   - insert:                       - insert:                - id: preset-x
 *       - id: preset-x                  - id: preset-x           name: ...
 *         config: ...                     config: ...
 *
 * Only the children of `insert:` are candidates. A row that is itself a preset
 * (`@deepseek-ai/dsh-agent-preset`) is never Host level whatever the spelling:
 * it declares a mode, it does not mount into one.
 *
 * This is a warning rather than a failure because the scope that is correct
 * belongs to the plugin's purpose, not to its shape, and a plugin that mounts a
 * tool for every session is a legitimate design. What must not happen is
 * mounting at Host level without having decided to.
 */
function checkPatchScope(text, add) {
  const hostRows = hostLevelRows(text)
  add('patch-scope', hostRows.length === 0 ? 'pass' : 'warn',
    hostRows.length === 0
      ? 'no Host-level row: every mount is inside a preset'
      : `Host-level row(s) mount in every session, whatever its preset: ${hostRows.join(', ')} — override one preset and append the rows inside it if this plugin exists for that preset only`)
}

/**
 * The ids of rows this patch inserts at Host level — the ones `patch-scope`
 * reports, exposed as data because the conformance engine has to tell a
 * preset-scoped bundle from a Host-scoped one.
 *
 * @param {string} text - the patch file's contents.
 * @returns {string[]} ids of the rows that mount for every session.
 */
export function hostLevelRows(text) {
  const hostRows = []
  /**
   * The indent at which `insert:`'s own list items sit — learned from the first
   * row after `insert:`. Everything at that same indent is inserted; anything
   * deeper belongs to an inserted row's own config, which is a preset's plugin
   * list, not another Host mount.
   *
   * `insertIndent` must stay a learning state ("block open, indent unknown"),
   * not the `insert:` line's own indent: that value is always *shallower* than
   * the children, so using it as the closing boundary would close the block on
   * the very first child and leave the indent unlearned.
   */
  const OPEN = 'open'
  let insertIndent = undefined
  let open = undefined
  const settle = () => {
    if (open !== undefined && open.inserted && !open.preset) hostRows.push(open.id)
    open = undefined
  }
  for (const line of text.split('\n')) {
    if (/^\s*#/.test(line) || line.trim().length === 0) continue
    const row = /^(\s*)-\s+(.*)$/.exec(line)
    if (row === null) {
      // A non-row line deeper than the open row is one of its fields.
      if (open !== undefined && line.length - line.trimStart().length > open.indent) {
        const field = /^\s+([A-Za-z_]+)\s*:\s*(.*)$/.exec(line)
        if (field !== null && field[1] === 'name' && /dsh-agent-preset/.test(field[2])) open.preset = true
      }
      continue
    }
    const [, spaces, rest] = row
    const indent = spaces.length
    const field = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(rest)
    if (rest.startsWith('insert:')) {
      settle()
      insertIndent = OPEN
      continue
    }
    if (field === null) continue
    if (field[1] === 'id') {
      // The first id after `insert:` IS one of the inserted rows: its indent is
      // the list's indent. Every later row at exactly that indent is inserted
      // too; anything shallower has left the block.
      if (insertIndent === OPEN) insertIndent = indent
      else if (insertIndent !== undefined && indent < insertIndent) {
        settle()
        insertIndent = undefined
      }
      settle()
      open = {
        id: field[2].replace(/^['"]|['"]$/g, ''),
        indent,
        inserted: insertIndent !== undefined && indent === insertIndent,
        preset: false,
      }
      continue
    }
    if (open !== undefined && indent > open.indent && field[1] === 'name' && /dsh-agent-preset/.test(field[2])) {
      open.preset = true
    }
  }
  settle()
  return hostRows
}

/** Extensions worth reading as text. Everything else is treated as binary. */
const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.yml', '.yaml',
  '.md', '.markdown', '.txt', '.svg', '.html', '.css', '.sh', '.ps1', '.cmd', '.bat', '.toml',
])

/** Directories that are never part of a delivered bundle. */
const SKIP_DIRS = new Set(['node_modules', 'tmp', '.tmp', '.git', '.debug', '.dsh-memory', 'dist', 'build', 'coverage'])

/** Credential shapes worth failing on. Deliberately narrow: a false alarm here is worse than a miss. */
const SECRET_PATTERNS = [
  { id: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'OpenAI-style key', pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { id: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
]

// RFC 2606 reserves example.com/.org/.net, the .example/.invalid/.test TLDs and
// localhost for documentation: an address there cannot belong to anyone, so
// flagging it teaches people to ignore this check.
const EMAIL_ALLOWLIST = /@(?:(?:[a-z0-9-]+\.)*example\.(?:com|org|net)|(?:[a-z0-9-]+\.)*example|(?:[a-z0-9-]+\.)*invalid|(?:[a-z0-9-]+\.)*test|test\.local|localhost|users\.noreply\.github\.com)$/i

/**
 * Account names that are placeholders, not people.
 *
 * A path like `/Users/someone` in a test fixture says nothing about the author,
 * and flagging it would teach people to ignore this check.
 */
const PLACEHOLDER_ACCOUNTS = /^(?:user|username|name|you|yourname|someone|somebody|me|test|tester|example|foo|bar|bob|alice|<.*>|\{\{.*\}\}|\$.*)$/i

const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack', 'publish', 'postpublish']

const DYNAMIC_CODE = [
  { id: 'eval', pattern: /\beval\s*\(/ },
  { id: 'new Function', pattern: /\bnew\s+Function\s*\(/ },
  { id: 'vm sandbox', pattern: /\bvm\s*\.\s*runIn/ },
]

const CAPABILITY_PATTERNS = {
  'runs commands': /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(/,
  'opens network connections': /\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(|\bhttps?\.request\s*\(|\bnet\.connect\s*\(/,
  'writes files': /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rmSync|unlink|unlinkSync)\s*\(/,
  'reads the environment': /process\.env\b/,
}

/** Every readable text file in the package, with its relative path. */
async function collectTextFiles(root) {
  const found = []
  const walk = async (directory) => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(join(directory, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      const full = join(directory, entry.name)
      if (!TEXT_EXTENSIONS.has(extname(full).toLowerCase())) continue
      try {
        found.push({ path: relative(root, full).split('\\').join('/'), text: await readFile(full, 'utf8') })
      } catch {
        // Unreadable text file: nothing to scan.
      }
    }
  }
  await walk(root)
  return found
}

/**
 * Privacy: a delivered package must not carry the author's machine or credentials.
 *
 * Home paths and credentials fail; other absolute machine paths warn, because a
 * published bundle shows a reviewer where the author works even when nothing
 * secret leaks.
 */
async function checkPrivacy(root, add) {
  const files = await collectTextFiles(root)

  const homeHits = []
  const machineHits = []
  const secretHits = []
  const emailHits = []

  for (const file of files) {
    for (const match of file.text.matchAll(/(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/g)) {
      const who = match[1]
      if (PLACEHOLDER_ACCOUNTS.test(who)) continue
      homeHits.push(`${file.path}: ${match[0].slice(0, 40)}`)
    }
    for (const match of file.text.matchAll(/\b[A-Za-z]:\\(?:Workplace|Projects|Code|Users\\[^\\]+\\[^\\]+)/g)) {
      if (/[<{]/.test(match[0])) continue
      machineHits.push(`${file.path}: ${match[0]}`)
    }
    for (const { id, pattern } of SECRET_PATTERNS) {
      if (pattern.test(file.text)) secretHits.push(`${file.path} (${id})`)
    }
    for (const match of file.text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
      if (!EMAIL_ALLOWLIST.test(match[0])) emailHits.push(`${file.path}: ${match[0]}`)
    }
  }

  add('privacy:home-paths', homeHits.length === 0 ? 'pass' : 'fail',
    homeHits.length === 0
      ? 'no user home directory path appears in the package'
      : `${homeHits.length} home directory path(s) leak the author's account: ${homeHits.slice(0, 4).join(' | ')}`)

  add('privacy:credentials', secretHits.length === 0 ? 'pass' : 'fail',
    secretHits.length === 0
      ? 'no credential shape (private key, API key, token) found'
      : `${secretHits.length} credential shape(s): ${secretHits.slice(0, 4).join(' | ')}`)

  add('privacy:machine-paths', machineHits.length === 0 ? 'pass' : 'warn',
    machineHits.length === 0
      ? 'no author-specific machine path found'
      : `${machineHits.length} absolute machine path(s) show the author's layout: ${machineHits.slice(0, 3).join(' | ')}`)

  add('privacy:emails', emailHits.length === 0 ? 'pass' : 'warn',
    emailHits.length === 0
      ? 'no personal email address found'
      : `${emailHits.length} email address(es) outside the example domains: ${emailHits.slice(0, 3).join(' | ')}`)
}

/**
 * Security: what this plugin can do when it runs, and whether any of it is a
 * pattern known to be dangerous.
 *
 * Two halves, because they answer different questions. Install hooks and dynamic
 * code are failures — they execute on the user's machine before any judgement is
 * possible. Capabilities are reported, not judged: a plugin that runs commands is
 * not automatically unsafe, but the reviewer must be able to see that it does,
 * and where.
 */
async function checkSecurity(manifest, root, add) {
  const hooks = Object.keys(manifest.scripts ?? {}).filter(name => INSTALL_HOOKS.includes(name))
  add('security:install-hooks', hooks.length === 0 ? 'pass' : 'fail',
    hooks.length === 0
      ? 'no install, prepare, or publish script runs at install time'
      : `scripts run at install time: ${hooks.join(', ')} — these execute on the user's machine before the plugin is activated`)

  const code = (await collectTextFiles(root)).filter(file => /\.(?:js|mjs|cjs|ts|tsx|jsx)$/.test(file.path)
    && (Array.isArray(manifest.files) ? covers(manifest.files, file.path) : true))
  const dynamic = []
  const shellRisk = []
  const capabilities = new Map()
  for (const file of code) {
    for (const { id, pattern } of DYNAMIC_CODE) {
      if (pattern.test(file.text)) dynamic.push(`${file.path} (${id})`)
    }
    if (/\bshell\s*:\s*true/.test(file.text) && /\$\{/.test(file.text)) shellRisk.push(file.path)
    for (const [label, pattern] of Object.entries(CAPABILITY_PATTERNS)) {
      if (!pattern.test(file.text)) continue
      if (!capabilities.has(label)) capabilities.set(label, [])
      capabilities.get(label).push(file.path)
    }
  }

  add('security:dynamic-code', dynamic.length === 0 ? 'pass' : 'fail',
    dynamic.length === 0
      ? 'no dynamic code evaluation: no eval call, no Function constructor, no vm sandbox'
      : `${dynamic.length} dynamic code evaluation(s): ${dynamic.slice(0, 4).join(' | ')}`)

  add('security:shell-interpolation', shellRisk.length === 0 ? 'pass' : 'warn',
    shellRisk.length === 0
      ? 'no shell command built from an interpolated string'
      : `shell command with interpolation in: ${shellRisk.join(', ')} — a value containing a quote can change the command`)

  const parts = [...capabilities].map(([label, paths]) => `${label} (${paths.join(', ')})`)
  add('security:capabilities', parts.length === 0 ? 'pass' : 'warn',
    parts.length === 0
      ? 'the package runs no commands, opens no connections, and writes no files'
      : `this plugin can: ${parts.join('; ')}`)
}

/**
 * Session messages: the one structural failure that costs the user their history.
 *
 * DSH accepts a message without an `id` on the write path and refuses the whole
 * session on the load path (`session event at seq N lacks an identified
 * message`). A plugin that injects a message — a continuation notice, a context
 * reminder, a goal update — is exactly where such a message is born, so the
 * check looks for the producers that skip the identifying constructor rather
 * than for the string in the error.
 *
 * It is a warning, not a failure: the scan is syntactic, and a false alarm here
 * would block a release for a message that is fine.
 */
async function checkSessionMessages(root, add) {
  // `errors/` quotes the broken shapes on purpose (see errors/README.md), so it
  // is never scanned as source.
  const files = (await collectTextFiles(root))
    .filter(file => !file.path.startsWith('errors/'))
    .filter(file => /\.(?:js|mjs|cjs|ts|tsx|jsx)$/.test(file.path))
  const findings = scanMessageIdentity(files)
  add('session:message-identity', findings.length === 0 ? 'pass' : 'warn',
    findings.length === 0
      ? 'every message literal and message event carries an id'
      : `${findings.length} message(s) may reach the session without an id, which makes DSH refuse to load the session: ${findings.slice(0, 4).join(' | ')}`)
}

/** Message literals and message events, by the mechanism that lets a missing id through. */
const MESSAGE_ROLE_LITERAL = /\brole\s*:\s*['"`](user|developer|system|assistant|tool)['"`]/g
const MESSAGE_IDENTIFIED = /\bid\s*:\s*(?!['"`]\s*['"`])[^\s,}]+/
const MESSAGE_EVENT_APPEND = /\b(?:user|developer|system|assistant)\/message\b|\btool\/result\b/g

/**
 * @param {{path: string, text: string}[]} files - source files, relative paths.
 * @returns {string[]} one line per finding.
 */
function scanMessageIdentity(files) {
  const findings = []
  for (const file of files) {
    const lines = file.text.split('\n')
    // `maskSource` blanks comments and the contents of strings, keeping offsets,
    // so a `role:` that survives it is real code. A doc comment or a test that
    // spells the shape out leaves a space and is not a finding.
    const masked = maskSource(file.text)
    for (const [index, line] of lines.entries()) {
      const offset = offsetOfLine(file.text, index)
      for (const match of line.matchAll(MESSAGE_ROLE_LITERAL)) {
        if (masked[offset + match.index] !== 'r') continue
        const object = line.slice(line.lastIndexOf('{', match.index), line.indexOf('}', match.index) + 1)
        if (MESSAGE_IDENTIFIED.test(object)) continue
        findings.push(`${file.path}:${index + 1} — ${match[1]} message literal without an id`)
      }
      for (const match of line.matchAll(MESSAGE_EVENT_APPEND)) {
        const after = line.slice(match.index + match[0].length)
        if (/^\s*['"`]/.test(after) || /\b(?:create|freeze)[A-Z]/.test(after)) continue
        if (!/\.\s*append\s*\(/.test(line.slice(0, match.index))) continue
        findings.push(`${file.path}:${index + 1} — ${match[0]} appended from a payload that is not an identifying constructor`)
      }
    }
  }
  return findings
}

function resolveExport(value) {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object') {
    for (const key of ['default', 'import']) {
      if (typeof value[key] === 'string') return value[key]
    }
  }
  return undefined
}

function covers(files, target) {
  const normalized = target.replace(/^\.\//, '')
  return files.some(entry => {
    const pattern = entry.replace(/^\.\//, '')
    if (pattern === normalized) return true
    if (!pattern.includes('*')) return normalized === pattern || normalized.startsWith(`${pattern}/`)
    const prefix = pattern.slice(0, pattern.indexOf('*'))
    return normalized.startsWith(prefix)
  })
}

function inside(root, path) {
  const child = relative(root, path)
  return child.length > 0 && !child.startsWith('..') && !isAbsolute(child)
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}
