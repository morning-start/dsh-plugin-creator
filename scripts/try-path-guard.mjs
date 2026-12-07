// The recursion guard: a sandbox home and the plugin it installs may not be
// inside one another, and that stays true after paths move.
//
//   node scripts/try-path-guard.mjs

import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { isInside, realish, recursionMessage, recursionRisk } from '../lib/path-guard.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = join(repo, 'tmp', 'test-path-guard')

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`  ok   ${label}`)
  else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

try {
  const project = join(work, 'project')
  const plugin = join(project, 'plugin')
  const outside = join(work, 'home')
  mkdirSync(join(project, 'tmp', 'sandboxes', 'dev', 'home'), { recursive: true })
  mkdirSync(plugin, { recursive: true })
  mkdirSync(outside, { recursive: true })

  console.log('\ncontainment')
  check('a path is inside itself', isInside(plugin, plugin))
  check('a child is inside', isInside(project, plugin))
  check('a sibling is not inside', !isInside(plugin, outside))
  check('parent is not inside child', !isInside(plugin, project))

  // `..weird` is an ordinary directory name, but `relative()` returns it as a
  // bare entry and a naive `rel.startsWith('..')` reads it as "went upward".
  // That turns the recursion guard off for any tree containing such a name —
  // the one failure this file exists to prevent.
  const dotdot = join(project, '..weird')
  mkdirSync(dotdot, { recursive: true })
  check('a directory whose name starts with two dots is still inside', isInside(project, dotdot))
  check('so is something under it', isInside(project, join(dotdot, 'home')))
  check('a sibling named ..x is not inside the other sibling', !isInside(dotdot, project))
  check('the recursion guard still fires through such a name', recursionRisk(join(dotdot, 'home'), project)?.relation === 'home-inside-source', JSON.stringify(recursionRisk(join(dotdot, 'home'), project)))

  console.log('\nthe accident that started this')
  const oldHome = join(project, 'tmp', 'sandboxes', 'dev', 'home')
  const old = recursionRisk(oldHome, project)
  check('a home under the project that installs it is refused', old !== undefined, JSON.stringify(old))
  check('the relation is named', old?.relation === 'home-inside-source', old?.relation)
  check('the message shows both paths', recursionMessage(old).includes(oldHome) && recursionMessage(old).includes(realish(project)))

  console.log('\nthe layout this replaces')
  check('a temp-dir home outside the plugin is allowed', recursionRisk(outside, project) === undefined, JSON.stringify(recursionRisk(outside, project)))

  console.log('\nthe reverse direction')
  const inner = recursionRisk(join(work, 'h'), join(work, 'h', 'plugin'))
  check('a plugin inside the home is refused', inner?.relation === 'source-inside-home', inner?.relation)

  console.log('\nidentical paths')
  const same = recursionRisk(plugin, plugin)
  check('a home equal to the plugin is refused', same?.relation === 'identical', same?.relation)

  console.log('\nnot-yet-created paths still compare')
  const pending = join(work, 'not', 'made', 'yet', 'home')
  const pendingRisk = recursionRisk(pending, join(work, 'not', 'made', 'yet'))
  check('a missing but nested path is still caught', pendingRisk?.relation === 'home-inside-source', pendingRisk?.relation)

  console.log('\nsymlinks are resolved, not compared as text')
  const linkTarget = join(work, 'real-project')
  mkdirSync(join(linkTarget, 'tmp', 'sandboxes', 'x', 'home'), { recursive: true })
  const link = join(work, 'linked-project')
  let linked = false
  try {
    symlinkSync(linkTarget, link, 'junction')
    linked = true
  } catch {
    linked = false
  }
  if (!linked) {
    console.log('  skip a junction could not be created in this environment')
  } else {
    const viaLink = recursionRisk(join(link, 'tmp', 'sandboxes', 'x', 'home'), link)
    check('a path reached through a junction is caught', viaLink !== undefined, JSON.stringify(viaLink))
    check('both sides resolve to the real tree', realish(link) === realish(linkTarget), `${realish(link)} vs ${realish(linkTarget)}`)
  }

  console.log('\ncase and separators do not matter on Windows')
  if (process.platform === 'win32') {
    const upper = join(project, 'TMP', 'SANDBOXES', 'DEV', 'HOME')
    check('a differently-cased path is still the same tree', isInside(project, upper))
  }
  check('a file that does not exist resolves without throwing', typeof realish(join(work, 'nope', 'deep')) === 'string')
  check('the repo itself is a stable real path', existsSync(realish(repo)))
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nPATH-GUARD FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\npath-guard ok')
}