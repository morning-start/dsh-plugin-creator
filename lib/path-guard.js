/**
 * Keep a sandbox home and the plugin it installs out of each other.
 *
 * The accident this exists for: a sandbox lived at `<project>/tmp/sandboxes/<name>/home`,
 * the plugin was installed as a link back to `<project>`, and `<project>` contains
 * `tmp/sandboxes/...`. Each scan of the installed package walked into the sandbox,
 * which contained a link to the project, which contained the sandbox — a tree that
 * grows without bound and whose paths outrun the Windows limit, so nothing can
 * delete it afterwards.
 *
 * Location alone does not fix that: "put sandboxes in the temp directory" holds
 * only until someone passes `--workspace <project>` or the temp dir is relocated
 * under the project. The rule that actually holds is a property of the two paths:
 *
 *   **Neither may be inside the other.**
 *
 * Check it every time a sandbox is created or started, not only once at creation —
 * directories move, and a check that ran yesterday proves nothing today.
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Resolve symlinks where possible; fall back to the literal path when a part is missing. */
export function realish(path) {
  const absolute = resolve(path)
  if (existsSync(absolute)) {
    try {
      return realpathSync.native(absolute)
    } catch {
      try {
        return realpathSync(absolute)
      } catch {
        // fall through to the parent walk
      }
    }
  }
  // Walk up to the nearest existing ancestor and stitch the rest back on, so a
  // path that is about to be created compares correctly.
  const parent = dirname(absolute)
  if (parent === absolute) return absolute
  return resolve(realish(parent), relative(parent, absolute))
}

/** Whether `child` is `parent` itself or sits underneath it. */
export function isInside(parent, child) {
  const from = realish(parent)
  const to = realish(child)
  const rel = relative(from, to)
  if (rel === '') return true
  if (isAbsolute(rel)) return false
  // `relative` on Windows returns backslash-separated parts.
  const parts = rel.split(sep)
  // "Went upward" is a leading `..` PART, not any name beginning with two dots:
  // `..weird` is an ordinary directory, and treating it as a step outside
  // switched the recursion guard off for any tree containing one.
  if (parts[0] === '..') return false
  return !parts.includes('..')
}

/**
 * Describe why a home/source pair would recurse, or return undefined when safe.
 *
 * @param {string} home - the sandbox's DSH_HOME.
 * @param {string} source - what gets installed into it (a link target or a copy source).
 * @returns {{reason: string, home: string, source: string, relation: string}|undefined}
 */
export function recursionRisk(home, source) {
  const homeReal = realish(home)
  const sourceReal = realish(source)

  if (homeReal === sourceReal) {
    return {
      reason: 'the sandbox home and the plugin directory are the same path',
      home: homeReal,
      source: sourceReal,
      relation: 'identical',
    }
  }
  if (isInside(sourceReal, homeReal)) {
    return {
      reason:
        'the sandbox home sits inside the plugin directory, so installing the plugin links a tree that contains the sandbox back into itself',
      home: homeReal,
      source: sourceReal,
      relation: 'home-inside-source',
    }
  }
  if (isInside(homeReal, sourceReal)) {
    return {
      reason:
        'the plugin directory sits inside the sandbox home, so every plugin scan walks into the sandbox that installs it',
      home: homeReal,
      source: sourceReal,
      relation: 'source-inside-home',
    }
  }
  return undefined
}

/** A message worth reading, with both paths and the relation that failed. */
export function recursionMessage(risk) {
  return [
    `Refusing: ${risk.reason}.`,
    `home:   ${risk.home}`,
    `source: ${risk.source}`,
    'Move the sandbox home outside the plugin tree (the default under the system temp directory is outside it), or point the sandbox at another workspace.',
  ].join('\n')
}