/**
 * Filesystem helpers the rule engine needs, kept apart from rule semantics.
 *
 * Nothing here knows what a rule is: these answer "which files exist under this
 * root", "is this path covered by that `files` entry", and "is this position
 * inside that range". A rule decides; these find.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Directories that are never project source. */
const SKIP = new Set(['node_modules', '.git'])

/** Every file under `root`, as posix-style relative paths, sorted. */
export async function walk(root, prefix = '') {
  const entries = await readdir(join(root, prefix), { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue
    // `errors/` is an entry-format directory: its markdown quotes the broken
    // shapes on purpose, so it is never read as project source.
    if (entry.name === 'errors' && prefix.length === 0) continue
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`
    // A symlink reports neither isFile() nor isDirectory(), so asking only
    // "is it a directory?" made the link itself look like a file: every rule
    // that walks the tree then read or regexed a path that is not one. Follow
    // the link to decide, and a link that cannot be followed is not source.
    let kind = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : undefined
    if (kind === undefined && entry.isSymbolicLink()) {
      try {
        const target = await stat(join(root, relative))
        kind = target.isDirectory() ? 'dir' : target.isFile() ? 'file' : undefined
      } catch {
        continue
      }
    }
    if (kind === 'dir') files.push(...await walk(root, relative))
    else if (kind === 'file') files.push(relative)
  }
  return files.sort()
}

export async function exists(path) {
  try {
    await readFile(path)
    return true
  } catch {
    try {
      await readdir(path)
      return true
    } catch {
      return false
    }
  }
}

/** Does a `package.json` `files` entry cover a generated path?
 * Entries are the npm forms: an exact file, a directory (covers everything under
 * it), or a single-level glob such as `locale/*.json`.
 */
export function covers(pattern, path) {
  if (pattern === path) return true
  if (pattern.endsWith('/')) return path.startsWith(pattern)
  if (!pattern.includes('*')) return path.startsWith(`${pattern}/`)
  const source = pattern
    .split('*')
    .map(part => part.replace(/[.+^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*')
  return new RegExp(`^${source}$`).test(path)
}