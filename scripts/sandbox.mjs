#!/usr/bin/env node
/**
 * Start a sandbox from the project's own index — no environment variables typed
 * by hand.
 *
 *   node scripts/sandbox.mjs list                    read .dsh-sandbox.json
 *   node scripts/sandbox.mjs up   <name> [options]   reuse (or create) and launch
 *   node scripts/sandbox.mjs open <name>             print the commands, start nothing
 *   node scripts/sandbox.mjs down <name>             stop the process by port
 *   node scripts/sandbox.mjs rm   <name>             delete the data and the row
 *
 * `up` is the point of this file: it reads the index in the current directory,
 * takes the DSH_HOME and the working directory from the same record, and launches
 * the host. The alternative — printing a snippet the user pastes — is how the
 * home and the working directory drift apart between sessions.
 */

import { resolve } from 'node:path'
import { Sandboxes, shellFlavour, startCommands } from '../lib/sandbox.js'

const [, , command, ...rest] = process.argv

const FLAGS_WITH_VALUE = ['--desc', '--description', '--workspace', '--profile', '--port', '--plugin', '--project']

function parse(argv) {
  const positional = []
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (token.startsWith('--')) {
      const [rawKey] = token.slice(2).split('=')
      const key = rawKey === 'description' ? 'desc' : rawKey
      if (token.includes('=')) {
        options[key] = token.slice(token.indexOf('=') + 1)
      } else if (FLAGS_WITH_VALUE.includes(token)) {
        options[key] = argv[index + 1]
        index++
      } else {
        options[key] = true
      }
      continue
    }
    positional.push(token)
  }
  return { positional, options }
}

const { positional, options } = parse(rest)
const name = positional[0]
const project = resolve(options.project ?? process.cwd())
const sandboxes = new Sandboxes(project)

function needName() {
  if (name === undefined) {
    console.error(`${command} needs a sandbox name. Run "sandbox.mjs list" to see them.`)
    process.exit(2)
  }
  return name
}

async function main() {
  switch (command) {
    case undefined:
    case 'help':
    case '--help': {
      console.log(`Usage:
  node scripts/sandbox.mjs list
  node scripts/sandbox.mjs up   <name> [--desc "…"] [--workspace <dir>] [--port 3101] [--plugin <dir>]
  node scripts/sandbox.mjs open <name>
  node scripts/sandbox.mjs down <name>
  node scripts/sandbox.mjs rm   <name> [--yes]

Index:    <project>/.dsh-sandbox.json      (git-ignored; names, ports, descriptions)
Data:     <system temp>/dsh-sandboxes/<id>/ (home/ = DSH_HOME, workspace/)

"up" reuses the sandbox if the index has it and its folder still exists, rebuilds
it in place when the temp directory was cleaned, and creates it otherwise.`)
      return
    }

    case 'list': {
      const state = sandboxes.list()
      if (state.sandboxes.length === 0) {
        console.log(`No sandboxes recorded in ${state.index}\nCreate one with: node scripts/sandbox.mjs up <name>`)
      } else {
        console.log(`Sandboxes in ${state.project}`)
        console.log(`index: ${state.index}`)
        console.log(`data:  ${state.directory}\n`)
        for (const item of state.sandboxes) {
          const presence = state.missing.includes(item.name) ? 'MISSING' : 'ok'
          const model = item.model === 'configured' ? 'model yes' : 'model no'
          console.log(`  ${item.name.padEnd(14)} ${presence.padEnd(8)} port ${String(item.port).padEnd(5)} ${item.profile.padEnd(12)} ${model}`)
          if (item.note !== undefined && item.note.length > 0) console.log(`  ${''.padEnd(14)} ${item.note}`)
        }
      }
      if (state.missing.length > 0) {
        console.log('\nMissing: the folder is gone (the temp directory was cleaned). `up <name>` rebuilds it in place; `rm <name>` forgets it.')
      }
      if (state.unregistered.length > 0) {
        console.log('\nData with no index row (left behind by a lost or edited index):')
        for (const item of state.unregistered) console.log(`  ${item.name}  owner ${item.owner ?? 'unknown'}`)
        console.log('  Remove one with: node scripts/sandbox.mjs rm <id>')
      }
      return
    }

    case 'up': {
      const target = needName()
      const existing = sandboxes.read().sandboxes[target]
      let entry
      let how
      if (existing !== undefined && sandboxes.list().missing.includes(target)) {
        entry = await rebuild(target, existing)
        how = 'rebuilt in place (the folder had been cleaned)'
      } else if (existing !== undefined) {
        entry = existing
        how = 'reused'
      } else {
        const created = await create(target)
        entry = sandboxes.read().sandboxes[target]
        how = created.reused ? 'reused' : 'created'
      }

      const launched = sandboxes.launch(target)
      console.log(`Sandbox "${target}" ${how}.`)
      console.log(`  home      ${launched.home}`)
      console.log(`  workspace ${launched.workspace}`)
      console.log(`  profile   ${entry.profile}   port ${entry.port}   pid ${launched.pid}`)
      console.log('\nThe URL appears in the host window; the page shows the token in its address.')
      if (sandboxes.modelState(target) !== 'configured') {
        console.log('\nNo model yet: add one in Settings → Models inside this sandbox, then save it once')
        console.log(`with dsh_sandbox { action: 'model', name: '${target}' } so new sandboxes copy it.`)
      }
      return
    }

    case 'open': {
      const target = needName()
      const entry = sandboxes.require(target)
      const flavour = shellFlavour()
      console.log(startCommands({ home: entry.home, workspace: entry.workspace, profile: entry.profile, port: entry.port }, flavour).join('\n'))
      return
    }

    case 'down': {
      const target = needName()
      sandboxes.require(target)
      const stopped = sandboxes.stop(target, { force: options.force === true })
      console.log(stopped.stopped ? `Stopped "${target}".` : `Nothing to stop for "${target}".`)
      return
    }

    case 'rm': {
      const target = needName()
      const removed = sandboxes.remove(target, { confirmed: options.yes === true })
      if (removed.confirmed !== true) {
        console.error(`Refusing to delete "${target}" without --yes. This deletes ${removed.base ?? 'its folder'} and its model credentials.`)
        process.exit(1)
      }
      console.log(removed.stale === true
        ? `"${target}" was already gone; its index row was removed.`
        : `Removed "${target}" (folder and index row).`)
      return
    }

    default:
      console.error(`unknown command "${command}"; run "node scripts/sandbox.mjs help"`)
      process.exit(2)
  }
}

async function create(target) {
  const created = await sandboxes.create(target, {
    plugin: options.plugin,
    workspace: options.workspace,
    port: options.port === undefined ? undefined : Number(options.port),
    description: options.desc,
  })
  return created
}

async function rebuild(target, entry) {
  // Keep the identity (name, id, description, workspace, port) and only recreate
  // the folders: the data is what the temp cleaner took, not the intent.
  return sandboxes.rebuild(target, entry)
}

main().catch((error) => {
  console.error(`sandbox: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})