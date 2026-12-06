// The sandbox layout: index beside the project, data under the temp directory,
// recursion refused before anything is written, and a start block that names the
// caller's shell.
//
//   node scripts/try-sandbox-layout.mjs

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR_NAME, Sandboxes, shellFlavour, startCommands } from '../lib/sandbox.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = join(repo, 'tmp', 'test-sandbox-layout')
const project = join(work, 'project')
const dataRoot = join(work, 'data')

const failures = []
function check(label, condition, detail) {
  if (condition) console.log(`  ok   ${label}`)
  else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

// A launcher that records how it was invoked instead of starting a host.
const fake = join(work, 'fake-dsh.mjs')
const record = join(work, 'calls.json')

rmSync(work, { recursive: true, force: true })
mkdirSync(project, { recursive: true })
mkdirSync(work, { recursive: true })
writeFileSync(fake, `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), home: process.env.DSH_HOME }) + '\\n')
`, 'utf8')

try {
  console.log('\nwhere things live')
  check('the data root defaults under the system temp directory', join(tmpdir(), DATA_DIR_NAME) === join(tmpdir(), 'dsh-sandboxes'))
  check('the index sits beside the project, not in the data root', join(project, '.dsh-sandbox.json').startsWith(project))

  const sandboxes = new Sandboxes(project, { launcher: `${process.execPath} "${fake}"`, dataRoot })
  check('the index path is the project file', sandboxes.indexPath === join(project, '.dsh-sandbox.json'), sandboxes.indexPath)
  check('the data root is honouring the option', sandboxes.dataRoot === dataRoot, sandboxes.dataRoot)

  console.log('\ncreating puts data outside the project')
  const created = await sandboxes.create('dev')
  check('the home is under the data root', created.home.startsWith(dataRoot), created.home)
  check('the home is not under the project', !created.home.startsWith(project), created.home)
  check('the index file exists', existsSync(sandboxes.indexPath))
  check('the index carries the id', JSON.parse(readFileSync(sandboxes.indexPath, 'utf8')).sandboxes.dev.id === 'dev')

  console.log('\nrecursion is refused before writing')
  const doomed = new Sandboxes(project, { launcher: `${process.execPath} "${fake}"`, dataRoot: join(project, 'tmp', 'inside') })
  let refused = ''
  try {
    await doomed.create('bad')
  } catch (error) {
    refused = error.message
  }
  check('a home inside the project is refused', /Refusing/.test(refused), refused)
  check('nothing was written for the refused sandbox', !existsSync(join(project, 'tmp', 'inside', 'bad', 'home')))

  console.log('\nrebuilding after the temp directory was cleaned')
  // Delete the whole sandbox folder, not just home — that is what a temp cleaner does.
  rmSync(sandboxes.paths('dev').base, { recursive: true, force: true })
  const listed = sandboxes.list()
  check('the sandbox is reported missing', listed.missing.includes('dev'), JSON.stringify(listed.missing))
  const entry = sandboxes.read().sandboxes.dev
  const rebuilt = await sandboxes.rebuild('dev', entry)
  check('rebuild keeps the id', rebuilt.id === 'dev', rebuilt.id)
  check('rebuild keeps the port', rebuilt.port === entry.port, `${rebuilt.port} vs ${entry.port}`)
  check('rebuild recreates the home', existsSync(rebuilt.home))
  check('rebuild marks itself', rebuilt.rebuilt === true)

  console.log('\nlaunching uses the record, not the caller')
  const launched = sandboxes.launch('dev')
  check('it returns a pid', typeof launched.pid === 'number', String(launched.pid))
  await new Promise(resolve => setTimeout(resolve, 600))
  const calls = existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  const launch = calls.filter(call => call.argv.includes('--port')).at(-1)
  check('the launcher received the profile and port', launch?.argv.includes('--profile') === true, JSON.stringify(launch?.argv))
  check('the launcher ran in the sandbox workspace', launch?.cwd === rebuilt.workspace, `${launch?.cwd} vs ${rebuilt.workspace}`)
  check('the launcher got the sandbox home', launch?.home === rebuilt.home, launch?.home)

  console.log('\nchanging a sandbox without touching its data')
  const updated = sandboxes.update('dev', { description: 'primary', port: 3123 })
  check('update reports what changed', updated.changed.join(',') === 'port,description', updated.changed.join(','))
  check('the index carries the new port', sandboxes.read().sandboxes.dev.port === 3123)
  check('data was not moved', existsSync(sandboxes.paths('dev').home))
  const noop = sandboxes.update('dev', { description: 'primary' })
  check('a repeated update is a no-op', noop.changed.length === 0, noop.changed.join(','))

  // The home lives under dataRoot, so only a plugin tree that *contains* dataRoot
  // is a risk — that is the shape the accident had.
  let refusedPlugin = ''
  try {
    sandboxes.update('dev', { plugin: work })
  } catch (error) {
    refusedPlugin = error.message
  }
  check('update refuses a plugin tree that would contain the home', /Refusing/.test(refusedPlugin), refusedPlugin)

  console.log('\nrenaming keeps the data')
  const homeBefore = sandboxes.paths('dev').base
  const renamed = sandboxes.rename('dev', 'primary')
  check('the new name is in the index', sandboxes.read().sandboxes.primary !== undefined)
  check('the old name is gone', sandboxes.read().sandboxes.dev === undefined)
  check('the data folder did not move', sandboxes.paths('primary').base === homeBefore, sandboxes.paths('primary').base)
  let renameClash = ''
  try {
    sandboxes.rename('primary', 'primary')
  } catch (error) {
    renameClash = error.message
  }
  check('renaming onto an existing name is refused', /already exists/.test(renameClash), renameClash)

  console.log('\ndoctor compares the index with the disk')
  const healthy = sandboxes.doctor()
  check('a consistent store reports ok', healthy.ok === true, JSON.stringify(healthy.sandboxes))
  mkdirSync(join(dataRoot, 'orphan-id'), { recursive: true })
  writeFileSync(join(dataRoot, 'orphan-id', 'keep.txt'), 'x')
  const withOrphan = sandboxes.doctor()
  check('data without an index row is reported', withOrphan.unregistered.includes('orphan-id'), JSON.stringify(withOrphan.unregistered))
  check('and that makes the store not ok', withOrphan.ok === false)
  rmSync(join(dataRoot, 'orphan-id'), { recursive: true, force: true })

  console.log('\nthe start block names the caller\'s shell')
  const entryForPrint = { home: 'C:\\t\\h', workspace: 'C:\\w', profile: 'sb-dev', port: 3101 }
  const powershell = startCommands(entryForPrint, 'powershell')
  check('powershell sets the variable the powershell way', powershell[0] === `$env:DSH_HOME = 'C:\\t\\h'`, powershell[0])
  check('powershell changes directory', powershell[1] === `Set-Location 'C:\\w'`, powershell[1])
  const sh = startCommands(entryForPrint, 'sh')
  check('sh exports instead', sh[0] === `export DSH_HOME='C:\\t\\h'`, sh[0])
  const cmd = startCommands(entryForPrint, 'cmd')
  check('cmd uses set', cmd[0] === 'set DSH_HOME=C:\\t\\h', cmd[0])
  check('the last line is the same everywhere', powershell[2] === sh[2] && sh[2] === cmd[2], powershell[2])
  check('the launch line names profile and port', /--profile sb-dev --port 3101 --no-open/.test(powershell[2]), powershell[2])
  check('the flavour follows the environment', shellFlavour({ PSModulePath: 'x' }) === 'powershell')
  check('a posix shell is recognised', shellFlavour({ SHELL: '/bin/bash' }) === 'sh')
  check('cmd is recognised', shellFlavour({ ComSpec: 'C:\\Windows\\cmd.exe' }) === 'cmd')
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nLAYOUT FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\nsandbox layout ok')
}