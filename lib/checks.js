/**
 * Project checks: the "开发规范化" half that runs on a finished project.
 *
 * A `checks.json` at the project root declares the rules; `lib/rules.js` runs
 * them. The rule types that matter for a plugin project are the ones a real one
 * had to hand-write as separate scripts: relative documentation links must
 * resolve, the locale files must carry the same keys, a layered source tree
 * must not import outward or reach for the host from an inner layer, and a
 * message handed to the session must carry the id DSH refuses to load without.
 *
 * Keeping them as data is the point: a project states its own boundaries, and the
 * same engine, the same pass/warn/fail vocabulary, and the same report apply.
 */

import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { RULE_TYPES } from './rule-types.js'
import { runRules } from './rules.js'

const CONFIG_NAMES = ['checks.json', 'dsh-checks.json']

/**
 * Load a project's checks file.
 * @param {string} root - the project directory.
 * @param {string} [configPath] - an explicit file, instead of the conventional names.
 */
export async function loadChecks(root, configPath) {
  const candidates = configPath === undefined ? CONFIG_NAMES.map(name => join(root, name)) : [resolve(configPath)]
  for (const candidate of candidates) {
    let text
    try {
      text = await readFile(candidate, 'utf8')
    } catch {
      continue
    }
    let config
    try {
      config = JSON.parse(text)
    } catch (error) {
      throw new Error(`${candidate} is not valid JSON: ${error.message}`)
    }
    if (!Array.isArray(config.rules) || config.rules.length === 0) {
      throw new Error(`${candidate} needs a non-empty "rules" array`)
    }
    // A hand-written checks file is where a stray comma or a renamed rule type
    // lands. Check both here, where the file name is in hand, so the reader gets
    // "checks.json: rule 3 has unknown type \"doc-link\"" instead of a TypeError
    // from deep inside the engine or a bare "unknown rule type" run later.
    for (const [index, rule] of config.rules.entries()) {
      if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new Error(`${candidate}: rule ${index + 1} is not an object, so it has no "type"`)
      }
      if (typeof rule.type !== 'string') throw new Error(`${candidate}: every rule needs a "type" (rule ${index + 1} has none)`)
      if (!RULE_TYPES.includes(rule.type)) {
        throw new Error(`${candidate}: unknown rule type ${JSON.stringify(rule.type)} in rule ${index + 1}; known types are ${RULE_TYPES.join(', ')}`)
      }
    }
    return { path: candidate, config }
  }
  throw new Error(`no checks file in ${root} (looked for ${CONFIG_NAMES.join(', ')})`)
}

/**
 * Run a project's declared checks.
 * @returns {Promise<{ok: boolean, target: string, source: string, summary: object, checks: object[]}>}
 */
export async function runProjectChecks(root, options = {}) {
  const target = resolve(root)
  const { path, config } = await loadChecks(target, options.config)
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : undefined
  const rules = only === undefined
    ? config.rules
    : config.rules.filter(rule => only.has(rule.id ?? rule.type))

  const result = await runRules(target, rules, {}, { update: options.update === true })
  return { ...result, target, source: path, ran: rules.length, declared: config.rules.length }
}

export { RULE_TYPES } from './rule-types.js'
