/**
 * The `bundle` scheme: what a DSH plugin package looks like.
 *
 * Everything about *what* gets generated is data in `templates/bundle/recipe.json`
 * — variables, variants, files, and the invariants the output must satisfy. This
 * module supplies only the parts that need computation (derived names and the
 * prose in the README), then hands off to the generic engine in `lib/generate.js`
 * and adds the deep structural check in `lib/bundle-check.js`.
 *
 * That split is the whole point: adding a new scheme means adding a directory
 * with a recipe, its templates, and its rules — not another generator.
 */

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectBundle } from './bundle-check.js'
import { generate, loadRecipe } from './generate.js'

export const DEFAULT_TEMPLATE_DIR = fileURLToPath(new URL('../templates/bundle/', import.meta.url))

/** Cached so a batch of generations reads the recipe once. */
let cachedRecipe

export async function bundleRecipe(directory = DEFAULT_TEMPLATE_DIR) {
  if (cachedRecipe !== undefined && cachedRecipe.directory === resolve(directory)) return cachedRecipe
  const recipe = await loadRecipe(resolve(directory))
  if (resolve(directory) === resolve(DEFAULT_TEMPLATE_DIR)) cachedRecipe = recipe
  return recipe
}

/**
 * Create one bundle package.
 * @param {object} options - recipe variables plus `dest`, `force`, `dryRun`, `recipe`.
 * @returns {Promise<{dest: string, files: string[], warnings: string[], checks: object|undefined}>}
 */
export async function scaffold(options) {
  if (options === null || typeof options !== 'object') throw new Error('scaffold: options must be an object')
  const recipe = await bundleRecipe(options.recipe === undefined ? DEFAULT_TEMPLATE_DIR : String(options.recipe))

  const generated = await generate({
    recipe,
    dest: options.dest,
    values: options,
    derivations: DERIVATIONS,
    rules: recipe.rules ?? [],
    force: options.force === true,
    dryRun: options.dryRun === true,
  })

  if (generated.checks === undefined) {
    return { dest: generated.dest, files: generated.files, warnings: generated.warnings, checks: undefined }
  }

  const bundle = await inspectBundle(generated.dest)
  return {
    dest: generated.dest,
    files: generated.files,
    warnings: generated.warnings,
    checks: mergeChecks(bundle, generated.checks),
  }
}

/** One verdict list, two sources: the scheme's own rules and the deep bundle check. */
function mergeChecks(bundle, recipeChecks) {
  const checks = [...(bundle?.checks ?? []), ...(recipeChecks?.checks ?? [])]
  const summary = { pass: 0, warn: 0, fail: 0 }
  for (const check of checks) summary[check.status] += 1
  return { ok: summary.fail === 0, target: bundle?.target, summary, checks }
}

/**
 * Computed values. A recipe names one of these with `"derive": "<name>"`; the
 * engine calls it with the values resolved so far.
 */
const DERIVATIONS = {
  rowId: values => deriveRowId(String(values.packageName ?? '')),
  toolName: values => String(values.rowId ?? '').replace(/-/g, '_'),
  skillName: values => String(values.rowId ?? ''),

  /** A Chinese locale is generated only when the user gave Chinese text. */
  hasZh: values => Boolean(values.titleZh || values.descriptionZh),

  /**
   * Mount scope, as a boolean the recipe's `when` clauses can read.
   *
   * `preset` means: override one preset and append this bundle's rows inside it,
   * with no Host row — the shape this toolkit's own bundle uses, and the only way
   * DSH offers to serve one mode.
   */
  presetScope: values => values.scope === 'preset',

  /**
   * The shipped preset block a preset-scoped bundle has to restate, copied from
   * this package's own patch layer.
   *
   * One source: `cordis.patch.yml` is already kept in step with the running DSH
   * (`scripts/check-patch.mjs` fails when it drifts), so a generated bundle cannot
   * be built against a stale preset list this toolkit does not ship.
   */
  shippedPresetBlock: () => shippedPresetBlock(),

  // README prose lives here rather than in the template: the template stays free
  // of conditionals, and the sentence is composed once.
  summary: (values) => {
    const parts = []
    if (values.scope === 'preset') {
      parts.push(values.withTool
        ? `One preset override (\`preset-cordis\`): its plugin list gains \`${values.rowId}-tools\` (\`${values.packageName}/tools\`), so the \`${values.toolName}\` tool exists in Creator mode and nowhere else.`
        : `One preset override (\`preset-cordis\`) that registers nothing yet; \`index.js\` is the package entry and is not mounted by any row.`)
    } else if (values.withTool) {
      parts.push(`One Host plugin row (\`${values.rowId}\`) that registers the \`${values.toolName}\` tool, visible in every preset.`)
    } else {
      parts.push(`One Host plugin row (\`${values.rowId}\`) that registers nothing yet.`)
    }
    if (values.withSkill) {
      parts.push(values.scope === 'preset'
        ? `A skill provider mounted inside the same preset, pointed at \`skills/${values.skillName}/SKILL.md\`.`
        : `A skill provider mounting \`skills/${values.skillName}/SKILL.md\`. The provider is scoped to this package, but the skill catalog is deployment-wide: every preset's sessions list it.`)
    }
    return parts.join(' ')
  },

  verify: (values) => {
    const parts = []
    if (values.withTool) {
      parts.push(values.scope === 'preset'
        ? `open a new Creator-mode session and call \`${values.toolName}\`, then open any other mode and check it is absent`
        : `call \`${values.toolName}\` and see the message come back`)
    }
    if (values.withSkill) parts.push(`the \`${values.skillName}\` skill appears in a session's skill catalog`)
    if (parts.length === 0) return 'the row is active and the plugin loads without a diagnostic (nothing is user-visible yet)'
    return parts.join(', and ')
  },

  /**
   * Where the row shows up in the deployment config, which differs by scope: a
   * Host row is a top-level row, a preset-scoped one lives inside the preset it
   * overrides.
   */
  verifyConfig: (values) => (values.scope === 'preset'
    ? `\`dsh --profile <profile> --dump-config\` shows \`${values.rowId}-tools\` (and \`${values.rowId}-skills\` when a skill is generated) inside \`preset-cordis\`, and no top-level row of ours.`
    : `\`dsh --profile <profile> --dump-config\` shows the \`${values.rowId}\` row.`),

  // Pre-formatted so it renders at the right indentation inside package.json.
  manifestFiles: (values) => {
    const files = ['index.js']
    if (values.withTool) files.push('tools')
    if (values.withSkill) files.push('skills')
    files.push('cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md')
    return JSON.stringify(files, null, 2).split('\n').join('\n  ')
  },

  /**
   * The `exports` map, pre-indented for package.json.
   *
   * A preset-scoped bundle is mounted through `<package>/tools`, so that subpath
   * has to be exported or the row resolves to nothing. A Host-scoped one registers
   * from its entry module and has no tools subpath to offer.
   */
  manifestExports: (values) => {
    const exports = { '.': './index.js' }
    if (values.scope === 'preset' && values.withTool) exports['./tools'] = './tools/index.js'
    exports['./locale/*.json'] = './locale/*.json'
    exports['./icon'] = './icon.svg'
    exports['./package.json'] = './package.json'
    return JSON.stringify(exports, null, 2).split('\n').join('\n  ')
  },

  /**
   * The marketplace line: one sentence, ending with a period.
   *
   * The description the user wrote is usually several sentences, and the market
   * accepts exactly one — so the file ships with the first, and the warning below
   * says to read it. Truncating silently is what produces entries that describe
   * half a plugin.
   */
  marketLine: (values) => {
    const text = String(values.description ?? '').replace(/\s+/g, ' ').trim()
    const first = /^.*?[.。](?=\s|$)/.exec(text)
    const line = (first === null ? text : first[0]).trim()
    if (line.length === 0) return 'TODO: one sentence on what this plugin does, ending with a period.'
    return /[.。]$/.test(line) ? line : `${line}.`
  },

  localeTitleZh: values => values.titleZh ?? values.title,
  localeDescriptionZh: values => values.descriptionZh ?? values.description,

  warnings: (values) => {
    const warnings = []
    if (String(values.description ?? '').length < 40) {
      warnings.push('description is short: Plugin Manager shows it verbatim, so say what the plugin does and how to trigger it')
    }
    if (values.withSkill) {
      warnings.push(values.scope === 'preset'
        ? 'the skill provider sits inside one preset, so only that mode lists the skill'
        : 'a skill provider mounted at Host scope lists its skill in every preset; move the row into one preset to scope it')
    }
    if (values.scope === 'preset') {
      warnings.push('preset scope: cordis.patch.yml restates a shipped preset list. A patch replaces the whole config, so after a DSH upgrade re-copy that block — `node scripts/check-patch.mjs .` from the toolkit says when it has drifted')
    }
    warnings.push('icon.svg is a placeholder: replace it, or the row shows generic artwork next to the real plugins')
    warnings.push('market.json ships the first sentence of the description as its marketplace line: read it before the entry is submitted, and add description.zh if you work in Chinese')
    if (!values.withTool) warnings.push('withTool is off: index.js registers nothing, so the bundle installs without a visible effect')
    // The one failure mode that looks like a bug in working code: a linked
    // plugin lives under the profile's node_modules, which HMR does not watch.
    // Splitting the entry into a barrel changes the binding set, and a host that
    // already evaluated the old file keeps it — the tools vanish with no error.
    // Say it at generation time, when the reader still has the context.
    if (values.withTool) {
      warnings.push('the tool module generates as ONE file that both defines and registers its tool: a linked plugin resolves from the profile\'s node_modules, which HMR does not watch, so if you later split it into a barrel that only imports and re-exports, an already-running host keeps the old bindings and the tool silently disappears — restart the host (or verify in a sandbox) after any change to its import/export structure')
    }
    return warnings
  },
}

/**
 * The shipped `preset-cordis` block, verbatim, from this package's patch layer.
 *
 * Markers rather than a copied file: there is exactly one place a DSH upgrade has
 * to be re-synced, and `scripts/check-patch.mjs` already guards it.
 */
function shippedPresetBlock() {
  const source = readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8')
  const lines = source.split('\n')
  const start = lines.findIndex(line => /^#\s*---\s*shipped preset-/.test(line))
  const end = lines.findIndex((line, index) => index > start && /---\s*end shipped/.test(line))
  if (start < 0 || end < 0) {
    throw new Error('scaffold: cordis.patch.yml has no "--- shipped preset-" / "--- end shipped" markers, so a preset-scoped bundle cannot be generated from it')
  }
  const block = lines.slice(start + 1, end).join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '')
  if (block.length === 0) {
    throw new Error('scaffold: the shipped preset block in cordis.patch.yml is empty')
  }
  return block
}

function deriveRowId(packageName) {
  const base = packageName.includes('/') ? packageName.slice(packageName.lastIndexOf('/') + 1) : packageName
  return base
    .replace(/^dsh-plugin-/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}