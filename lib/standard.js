/**
 * The standard: what a plugin project generated from this toolkit's bundle
 * template contains.
 *
 * There are two ways to arrive at a standard project — generate one, or bring an
 * existing one up to it — and they must produce the same thing, or "normalise to
 * the template" slowly turns into "whatever this function happens to check".
 * So the standard is written down once, here, and two things are bound to it:
 *
 * - the template (`templates/bundle/`) generates exactly these files and declares
 *   exactly these rules; `scripts/try-conform.mjs` proves it for every shape, so
 *   a template change that forgets the standard, or a standard change nobody
 *   generated, fails a test instead of drifting;
 * - `lib/conform.js` measures any project against it.
 *
 * A *shape* is the small set of decisions that change what a standard project
 * has: whether it mounts a tool, ships a skill, carries a Chinese locale, and
 * whether it mounts inside one preset instead of at Host level.
 *
 * @typedef {{withTool?: boolean, withSkill?: boolean, hasZh?: boolean, scope?: 'host'|'preset'}} Shape
 */

/** Bumped whenever the standard gains something an existing project must adopt. */
export const STANDARD_VERSION = 2

/**
 * Every file a standard project carries, and what its absence costs.
 *
 * `when` is the shape predicate; a file with no `when` is always there. Paths
 * are literal except `{skillName}`, which the generator fills in.
 */
export const STANDARD_FILES = [
  {
    path: 'package.json',
    why: 'the package manifest; DSH reads `dsh.bundle.patch` from it, so without it nothing can install this as a bundle',
  },
  {
    path: 'cordis.patch.yml',
    why: 'the bundle patch layer: without it the package is a library, not a plugin',
  },
  {
    path: 'index.js',
    why: 'the package entry module; a Host-scoped row loads it, and an installed bundle is inspected through it',
  },
  {
    path: 'locale/en.json',
    why: 'Plugin Manager shows the title and description from here; without it it falls back to package.json and the row reads like a dependency rather than a plugin',
  },
  {
    path: 'locale/zh.json',
    when: shape => shape.hasZh === true,
    why: 'the Chinese dictionary, so a Chinese working session sees the same title and description',
  },
  {
    path: 'icon.svg',
    why: 'the Plugin Manager artwork; without it the row shows generic art next to the real plugins',
  },
  {
    path: 'README.md',
    why: 'what the plugin adds, how to install it, and how to verify it — the page someone reads before deciding to install it',
  },
  {
    path: 'checks.json',
    why: 'the project\'s own boundaries as data; without it nothing catches a broken doc link, a drifted locale key, or a release pipeline that lost its tag trigger',
  },
  {
    path: 'market.json',
    why: 'the marketplace entry\'s claim (category + one-line description), so the entry is generated from the package instead of hand-written and drifting',
  },
  {
    path: '.github/workflows/release.yml',
    why: 'without it a tag cuts nothing: no check, no npm publish, no GitHub Release, no verification',
  },
  {
    path: '.gitignore',
    why: 'without it node_modules/ and tmp/ — including a sandbox\'s DSH_HOME and model credentials — end up in the repository',
  },
  {
    path: 'tools/index.js',
    when: shape => shape.withTool === true && shape.scope === 'preset',
    why: 'the tool module the preset row mounts (`<package>/tools`); a preset-scoped bundle has no Host row to register it from index.js',
  },
  {
    path: 'skills/{skillName}/SKILL.md',
    when: shape => shape.withSkill === true,
    why: 'the skill itself; the provider row points at this directory, so an empty one lists nothing',
  },
]

/** The rules a standard project declares, in the order they read best. */
const BASE_RULES = [
  {
    id: 'docs:links',
    type: 'doc-links',
    exclude: ['\\.dsh-memory/'],
  },
  {
    id: 'locale:parity',
    type: 'locale-parity',
    files: ['locale/en.json', 'locale/zh.json'],
    only: 'hasZh',
  },
  {
    id: 'bundle:entry',
    type: 'file-exists',
    path: 'index.js',
  },
  {
    id: 'bundle:patch',
    type: 'json-field',
    path: 'package.json',
    field: 'dsh.bundle.patch',
    equals: './cordis.patch.yml',
  },
  {
    id: 'tools:module-shape',
    type: 'module-shape',
    entry: 'tools/index.js',
    required: false,
    level: 'warn',
  },
  {
    id: 'bundle:files-listed',
    type: 'files-listed',
    manifest: 'package.json',
    exclude: [
      '.gitignore',
      '.gitattributes',
      'checks.json',
      'dsh-checks.json',
      'market.json',
      '.github/workflows/release.yml',
    ],
  },
  {
    id: 'session:messages',
    type: 'session-message-identity',
    root: '.',
  },
  {
    id: 'release:pipeline',
    type: 'release-pipeline',
    workflow: '.github/workflows/release.yml',
  },
  {
    id: 'manifest:dsh-shape',
    type: 'manifest-shape',
    manifest: 'package.json',
  },
  {
    id: 'inject:declared',
    type: 'undeclared-inject',
    root: '.',
  },
  {
    id: 'depends:bare-name',
    type: 'bare-name-dependency',
    root: '.',
  },
  {
    id: 'session:custom-event',
    type: 'custom-session-event',
    root: '.',
  },
]

/** Files a standard project carries for this shape, in path order. */
export function standardFiles(shape = {}) {
  return STANDARD_FILES
    .filter(file => file.when === undefined || file.when(shape))
    .map(file => ({ path: file.path, why: file.why }))
}

/** Rule ids a standard project declares for this shape. */
export function standardRuleIds(shape = {}) {
  return standardRules(shape).map(rule => rule.id)
}

/**
 * The rules themselves, ready to drop into `checks.json`.
 *
 * Returned by value: a caller that adds an entry must not mutate the standard.
 * One rule follows the shape rather than the template: `bundle:entry` points at
 * the entry the manifest actually declares, because a package is not wrong for
 * exporting `src/ui.mjs` instead of `index.js`.
 */
export function standardRules(shape = {}) {
  const hasZh = shape.hasZh === true
  const entry = shape.entry ?? 'index.js'
  return BASE_RULES
    .filter(rule => rule.only === undefined || (rule.only === 'hasZh' && hasZh))
    .map(({ only, ...rule }) => {
      const copy = structuredClone(rule)
      if (copy.id === 'bundle:entry') copy.path = entry
      return copy
    })
}

/**
 * The entry module the manifest declares, as a package-relative path.
 *
 * `index.js` is what the template writes, not what a package must have: a real
 * plugin exported `src/ui.mjs` and kept no `index.js` at all, which a standard
 * that looked for the template's filename reported as a missing entry.
 */
export function resolveEntry(manifest) {
  const value = manifest?.main ?? manifest?.exports?.['.']
  const path = typeof value === 'string'
    ? value
    : value !== null && typeof value === 'object'
      ? (value.default ?? value.import)
      : undefined
  return typeof path === 'string' && path.length > 0 ? path.replace(/^\.\//, '') : undefined
}

/**
 * What `package.json` has to say, beyond parsing.
 *
 * `fix` is what a machine may do about it: `auto` is a deterministic edit that
 * cannot invent a fact, `decide` is the project owner's call, and `manual` is
 * reported because acting on it needs knowledge this tool does not have.
 */
export const MANIFEST_ITEMS = [
  {
    id: 'manifest:repository',
    fix: 'auto',
    why: 'without it npm cannot link the package back to its repository, and the marketplace entry has no URL to point at',
  },
  {
    id: 'manifest:engines',
    fix: 'decide',
    why: 'without engines.dsh (and without an @deepseek-ai/dsh dependency) DSH cannot refuse an install it will not run, so a version mismatch surfaces later as a plugin that does not activate',
  },
  {
    id: 'manifest:files',
    fix: 'decide',
    why: 'without a files whitelist a published package also ships tmp/, test output, and whatever else is lying in the tree',
  },
  {
    id: 'manifest:private',
    fix: 'manual',
    why: 'private blocks `npm publish`, so a tag-driven release publishes nothing — keep it only for a tarball or link release',
  },
]