#!/usr/bin/env node
/**
 * Start a sandbox from the project's own index — no environment variables typed
 * by hand.
 *
 *   dsh-sandbox list                     read .dsh-sandbox.json
 *   dsh-sandbox up   <name> [options]    reuse (or create) and launch
 *   dsh-sandbox create <name> [options]  create or rebuild; do not launch
 *   dsh-sandbox update <name> [options]  change port / description / workspace / plugin
 *   dsh-sandbox rename <old> <new>
 *   dsh-sandbox open <name>              print the commands, start nothing
 *   dsh-sandbox down <name>              stop the process by port
 *   dsh-sandbox rm   <name>              delete the data and the row
 *   dsh-sandbox doctor                   check the index against the disk and the plugin
 *
 * These are the same operations the `dsh_sandbox` tool exposes — this script is
 * for when nobody is in a chat to call it: a terminal, CI, or a fresh clone.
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
  dsh-sandbox list
  dsh-sandbox up     <name> [--desc "…"] [--workspace <dir>] [--port 3101] [--plugin <dir>]
  dsh-sandbox create <name> [--desc "…"] [--workspace <dir>] [--port 3101] [--force]
  dsh-sandbox update <name> [--desc "…"] [--workspace <dir>] [--port 3101] [--plugin <dir>]
  dsh-sandbox rename <old> <new>
  dsh-sandbox open   <name>
  dsh-sandbox down   <name>
  dsh-sandbox rm     <name> [--yes]
  dsh-sandbox doctor [--json] [--no-port]

Index:    <project>/.dsh-sandbox.json       (git-ignored; names, ports, descriptions)
Data:     <system temp>/dsh-sandboxes/<id>/ (home/ = DSH_HOME, workspace/)

"up" reuses the sandbox if the index has it and its folder still exists, rebuilds
it in place when the temp directory was cleaned, and creates it otherwise. Run it
from the project directory, or pass --project <dir> from anywhere.

"--json" on list/doctor prints the same facts machine-readably; doctor exits
non-zero when anything needs attention, so it can gate CI.`)
      return
    }

    case 'list': {
      const state = sandboxes.list()
      if (options.json === true) {
        // Machine-readable path: CI and other tools read this instead of
        // parsing the padded columns above.
        console.log(JSON.stringify(state, null, 2))
        return
      }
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

    case 'create': {
      const target = needName()
      const existing = sandboxes.read().sandboxes[target]
      if (existing !== undefined) {
        if (options.force !== true) {
          console.error(`"${target}" already exists. Reuse it with "up ${target}", or pass --force to rebuild it in place.`)
          process.exit(1)
        }
        const rebuilt = await sandboxes.rebuild(target, existing)
        console.log(`Rebuilt "${target}" in place: ${rebuilt.home}`)
        return
      }
      const created = await sandboxes.create(target, {
        plugin: options.plugin,
        workspace: options.workspace,
        port: options.port === undefined ? undefined : Number(options.port),
        description: options.desc,
      })
      console.log(`Created sandbox "${target}".`)
      console.log(`  home      ${created.home}`)
      console.log(`  workspace ${created.workspace}`)
      console.log(`  profile   ${created.profile}   port ${created.port}`)
      console.log(`Start it with: dsh-sandbox up ${target}`)
      return
    }

    case 'update': {
      const target = needName()
      const changed = sandboxes.update(target, {
        port: options.port === undefined ? undefined : Number(options.port),
        description: options.desc,
        workspace: options.workspace,
        plugin: options.plugin,
      })
      if (changed.changed.length === 0) {
        console.log(`Nothing to change on "${target}".`)
        return
      }
      console.log(`Updated "${target}": ${changed.changed.join(', ')}`)
      if (changed.changed.includes('plugin') || changed.changed.includes('workspace')) {
        console.log('Reinstall with "create --force" if the plugin tree moved; the launch command picks up the rest.')
      }
      return
    }

    case 'rename': {
      const [from, to] = positional
      if (from === undefined || to === undefined) {
        console.error('rename needs two names: rename <old> <new>')
        process.exit(2)
      }
      const renamed = sandboxes.rename(from, to)
      console.log(`Renamed "${from}" to "${renamed.name}" (data folder and index row are the same).`)
      return
    }

    case 'doctor': {
      const report = sandboxes.doctor({ port: options['no-port'] === true })
      if (options.json === true) {
        console.log(JSON.stringify(report, null, 2))
        process.exitCode = report.ok ? 0 : 1
        return
      }
      console.log(`index: ${report.index}`)
      console.log(`data:  ${report.directory}`)
      for (const item of report.sandboxes) {
        console.log(`  ${item.name.padEnd(14)} ${item.status}`)
        for (const problem of item.problems) console.log(`    ${problem}`)
      }
      if (report.sandboxes.length === 0) console.log('  (no sandboxes recorded)')
      if (report.unregistered.length > 0) console.log(`unregistered data: ${report.unregistered.join(', ')}`)
      process.exitCode = report.ok ? 0 : 1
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
      const result = sandboxes.stop(target, { force: options.force === true })
      // `stopped` is a list of pids, not a flag; reading it as a boolean made
      // every successful stop print "nothing to stop".
      if (result.refused === true) {
        console.error(`Refused to stop "${target}": something else is listening on port ${result.port} (${result.foreign.join(', ')}).`)
        console.error(`If that is yours, re-run with --force.`)
        process.exitCode = 1
        return
      }
      console.log(result.stopped.length === 0
        ? `Nothing to stop for "${target}" (nothing listens on port ${result.port}).`
        : `Stopped "${target}" (pid ${result.stopped.join(', ')}).`)
      return
    }

    case 'rm': {
      const target = needName()
      const removed = sandboxes.remove(target, { confirmed: options.yes === true })
      if (removed.confirmed !== true) {
        console.error(`Refusing to delete "${target}" without --yes. This deletes ${removed.path ?? 'its folder'} and its model credentials.`)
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