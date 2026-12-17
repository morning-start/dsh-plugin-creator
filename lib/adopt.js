/**
 * Adopt: bring an existing plugin project up to the standard, without rewriting
 * the parts of it that are the owner's.
 *
 * This is the "already written" half of the creator: `dsh_plugin_new` starts a
 * project, this one normalises one that exists. The engine is `lib/conform.js`
 * and the standard is `lib/standard.js`; what lives here is the vocabulary the
 * two fronts (tool and CLI) have always used — `auditProject`, `planAdoption`,
 * `applyAdoption` — kept so the contract does not churn every time the engine
 * learns something.
 *
 * The split that keeps this honest:
 *
 * - **auto** — deterministic, idempotent, never overwrites: a `repository` field
 *   derived from the git remote, the release workflow, a starter `checks.json`
 *   containing only rules the project already passes, `.gitignore` entries, a
 *   `market.json` draft, and the template skeletons for files that are absent.
 * - **decide** — a real choice the project owner has to make (which preset a tool
 *   belongs to, whether it needs a client half, whether it is published at all).
 * - **manual** — report only: patch drift after a DSH upgrade, locale keys that
 *   disagree, a market line that fails its own rules.
 */

import { applyConformance, auditConformance, planConformance, workingTreeState } from './conform.js'

export { workingTreeState }

/**
 * Audit a directory: the standard, the bundle check, and the git state.
 * Read-only; the caller decides what to do with it.
 *
 * @returns {Promise<{directory: string, manifest: object, shape: object, bundle: object,
 *   remote: string|undefined, tree: object, present: object[], missing: object[],
 *   gaps: object[], items: object[], summary: object, conformance: object}>}
 */
export async function auditProject(directory) {
  const audit = await auditConformance(directory)
  const present = []
  const missing = []
  for (const entry of audit.items) {
    if (!entry.id.startsWith('file:')) continue
    const path = entry.id.slice('file:'.length)
    ;(entry.status === 'pass' ? present : missing).push({ path, why: entry.why })
  }
  const gaps = audit.items
    .filter(entry => entry.status !== 'pass' && entry.action === undefined)
    .map(entry => ({ id: entry.id, detail: entry.detail }))
  return { ...audit, conformance: audit, present, missing, gaps }
}

/**
 * Turn an audit into a plan. Pure: no writes, so a dry run costs nothing.
 * @param {string} directory - the project directory.
 * @param {object} [audit] - an audit already taken, to avoid reading the project twice.
 */
export async function planAdoption(directory, audit) {
  const source = audit?.conformance ?? (await auditConformance(directory))
  return planConformance(source)
}

/**
 * Apply the auto actions. Every write is create-only or append-only, except a
 * file this toolkit can prove it generated (see `lib/conform.js`).
 */
export async function applyAdoption(directory, plan, options = {}) {
  return applyConformance(plan, options)
}

/** audit → plan → apply, the shape both fronts call. */
export async function adopt(directory, options = {}) {
  const audit = await auditProject(directory)
  const plan = await planAdoption(directory, audit)
  if (options.planOnly === true) return { plan, applied: undefined }
  const result = await applyAdoption(directory, plan, options)
  return { plan, result }
}