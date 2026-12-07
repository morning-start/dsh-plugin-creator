/** `dsh_sandbox`: the sandbox lifecycle, the global test model, and HTTP probes. */

import { Sandboxes } from '../lib/sandbox.js'
import { applyTestModel, captureTestModel, clearTestModel, readTestModel, writeTestModel } from '../lib/test-model.js'
import { resolve, join } from 'node:path'

export function sandboxTool(defaultDirectory) {
  return {
    name: 'dsh_sandbox',
    description:
      'Manage isolated dsh web sandboxes for testing a plugin. Each sandbox is a NEW host instance with its own DSH_HOME, profile, port, and workspace copy — this is not the permission sandbox (read-only / workspace-write / danger-full-access), which only limits what the current session may touch and starts nothing. One project can hold several sandboxes (daily iteration, a clean reproduction, client UI states), and they are reused across runs — the installed plugin versions and the model credentials the user adds once stay in the sandbox home. `start` launches one and returns its URL so you can probe it immediately; `launch` starts it detached without waiting; `open` only prints the command for the user, for when they need to add a model themselves.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'start', 'launch', 'open', 'status', 'fix-workspace', 'http', 'seed', 'model', 'update', 'rename', 'doctor', 'stop', 'remove'],
          description: 'list the sandboxes; create a new one; start it and wait for the URL; launch it detached with no wait; print the command for the user; probe it; point its workspace at the sandbox copy; request a path from it; copy data into it; save or show the global test model; change port/description/workspace; rename; check the index against the disk; stop it; remove it.',
        },
        name: { type: 'string', description: 'Sandbox name, lowercase letters, digits, and hyphens. Required for every action except list and doctor.' },
        to: { type: 'string', description: 'For rename: the new name.' },
        description: { type: 'string', description: 'For update: a human description of this sandbox, to tell several apart.' },
        workspace: { type: 'string', description: 'For create/update: the working directory sessions run in. Defaults to the sandbox copy.' },
        port: { type: 'integer', description: 'For create/update: the port to prefer. Defaults to the next free one in the range.' },
        project: { type: 'string', description: 'Project root whose .dsh-sandbox.json indexes the sandboxes. Defaults to the session working directory.' },
        dataRoot: { type: 'string', description: 'Where sandbox data lives. Defaults to <system temp>/dsh-sandboxes; override only for tests or to relocate the store.' },
        plugin: { type: 'string', description: 'For create: the plugin directory to install (link:). Defaults to the project root.' },
        waitMs: { type: 'integer', description: 'For start: how long to wait for the URL before failing. Defaults to 45000.' },
        path: { type: 'string', description: 'For http: the path to request, e.g. "/api/panel/summary". The session token is added for you.' },
        method: { type: 'string', description: 'For http: HTTP method. Defaults to GET.' },
        body: { type: 'string', description: 'For http: request body, sent as JSON.' },
        entries: {
          type: 'array',
          items: { type: 'string' },
          description: 'For seed: entry names inside the source DSH_HOME to copy in, e.g. ["myteam"] or ["skills"]. The source is only read.',
        },
        from: { type: 'string', description: 'For seed: the DSH_HOME to copy from. Defaults to ~/.dsh.' },
        provider: {
          type: 'string',
          description: 'For model: which provider to keep as the global test model, when the named sandbox has more than one configured. Omit to be told the candidates.',
        },
        clear: { type: 'boolean', description: 'For model: forget the global test model instead of saving one.' },
        apply: {
          type: 'boolean',
          description: 'For model with a name: copy the global test model INTO that existing sandbox (skipped when it already has that provider). Without this, a name captures FROM the sandbox instead.',
        },
        force: { type: 'boolean', description: 'For seed: overwrite existing entries. For stop: kill whatever listens on the sandbox port, including the desktop app or another instance — only after the user says so.' },
        confirm: { type: 'boolean', description: 'For remove: must be true. Removing deletes the model credentials added in that sandbox.' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          ok: { type: 'boolean' },
          summary: { type: 'string', description: 'What happened, in the terms the user sees.' },
          data: { type: 'object', additionalProperties: true },
        },
        required: ['action', 'ok', 'summary', 'data'],
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const action = String(args.action)
      const name = args.name === undefined ? undefined : String(args.name)
      if (action !== 'list' && action !== 'model' && action !== 'doctor' && name === undefined) throw new Error(`${action} needs a name`)

      const project = args.project === undefined ? defaultDirectory(exec) : resolve(String(args.project))
      if (project === undefined) {
        throw new Error('project is required: this deployment exposes no working directory for the session')
      }
      const sandboxes = new Sandboxes(project, args.dataRoot === undefined ? {} : { dataRoot: String(args.dataRoot) })
      const done = (summary, data) => ({ action, ok: true, summary, data })

      switch (action) {
        case 'list': {
          const state = sandboxes.list()
          if (state.sandboxes.length === 0 && state.unregistered.length === 0) {
            return done(`No sandboxes in ${state.project}. Create one with action "create".`, state)
          }
          const lines = [`Sandboxes in ${state.project}:`]
          for (const item of state.sandboxes) {
            const note = item.note.length > 0 ? `  [${item.note}]` : ''
            lines.push(`  ${item.name}  port ${item.port}  profile ${item.profile}  model: ${item.model === 'configured' ? 'yes' : 'no'}${note}`)
          }
          if (state.unregistered.length > 0) {
            lines.push('Folders not in the register:')
            for (const item of state.unregistered) lines.push(`  ${item.name} (${item.owner ?? 'no marker'})`)
          }
          if (state.missing.length > 0) lines.push(`Registered but missing on disk: ${state.missing.join(', ')}`)
          return done(lines.join('\n'), state)
        }

        case 'model': {
          const global = readTestModel()
          if (args.clear === true) {
            const removed = clearTestModel()
            return done(
              removed
                ? 'The global test model was forgotten. New sandboxes will start without one again.'
                : 'There was no global test model to forget.',
              { present: false },
            )
          }
          if (name !== undefined) {
            if (args.apply === true) {
              // The inverse of capture: push the saved model into a sandbox that
              // already exists (one created before the global source was set).
              if (global === undefined) {
                return done(
                  'There is no global test model to apply. Save one first: add a model inside a sandbox, then action "model" with that sandbox\'s name.',
                  { present: false, applied: undefined },
                )
              }
              const applied = applyTestModel(sandboxes.paths(name).home, global)
              const detail = applied.settings === 'skipped'
                ? `"${name}" already declares provider "${global.provider}"; left untouched (its own configuration wins).`
                : `Copied provider "${global.provider}" into "${name}" (settings: ${applied.settings}, credentials: ${applied.credentials}).`
              return done(
                `${detail}\nRestart that sandbox for DSH to read the new settings.`,
                { present: true, provider: global.provider, applied },
              )
            }
            const paths = sandboxes.paths(name)
            const captured = captureTestModel(
              { home: paths.home, name },
              { provider: args.provider === undefined ? undefined : String(args.provider) },
            )
            const file = writeTestModel(captured)
            return done(
              `Saved provider "${captured.provider}" from sandbox "${name}" as the global test model.\n` +
                `Every new sandbox copies it on create. Stored in ${file} — that file holds the key in plain text, like DSH's own credentials file.`,
              { present: true, provider: captured.provider, capturedFrom: name, file },
            )
          }
          if (global === undefined) {
            return done(
              'No global test model yet. Add a model inside a sandbox (Settings → Models), then save it with action "model" and that sandbox\'s name; new sandboxes will copy it from then on.',
              { present: false },
            )
          }
          return done(
            `Global test model: provider "${global.provider}", captured from sandbox "${global.capturedFrom ?? 'unknown'}" at ${global.capturedAt ?? 'unknown'}. New sandboxes copy it on create.`,
            { present: true, provider: global.provider, capturedFrom: global.capturedFrom, capturedAt: global.capturedAt },
          )
        }

        case 'create': {
          const created = await sandboxes.create(name, { plugin: args.plugin })
          const global = readTestModel()
          let modelLine
          if (global === undefined) {
            modelLine =
              'Model: none yet. Have the user add one in Settings → Models; then save it once with action "model" and this sandbox\'s name, and every later sandbox gets it automatically.'
          } else {
            const applied = applyTestModel(created.home ?? sandboxes.paths(name).home, global)
            modelLine = applied.settings === 'skipped'
              ? `Model: the global test model (${global.provider}) was already in that home; left untouched.`
              : `Model: copied the global test model (${global.provider}) in — there is nothing to add by hand.`
          }
          return done(
            `Created sandbox "${created.name}" (port ${created.port}, profile ${created.profile}).\n` +
              `Plugin: ${created.installed ? `link:${created.plugin}` : `NOT installed — ${created.plugin} is not a package directory`}.\n` +
              `${modelLine}\n` +
              'Start it with action "start".',
            { ...created, testModel: global === undefined ? 'none' : global.provider },
          )
        }

        case 'start': {
          const started = await sandboxes.start(name, { timeoutMs: args.waitMs === undefined ? undefined : Number(args.waitMs) })
          const lines = [
            started.alreadyRunning
              ? `Sandbox "${name}" was already running.`
              : `Sandbox "${name}" is running (pid ${started.pid}).`,
          ]
          if (started.url !== undefined) lines.push(`URL: ${started.url}`)
          lines.push(`Log: ${started.logPath}`)
          if (started.workspace === 'patched') lines.push('workspace.json was rewritten to the sandbox workspace; reload the page.')
          if (started.model !== 'configured') {
            lines.push('No model yet: give the user that URL and ask them to add one in Settings → Models. That is the one step they must do; it is remembered by this sandbox.')
            lines.push(`After they add it, save it once as the global test model — action "model" with name "${name}" — and new sandboxes copy it instead of asking again.`)
          } else if (readTestModel() === undefined) {
            lines.push(`This sandbox has a model. Save it as the global test model (action "model", name "${name}") so the next sandbox copies it instead of asking the user to configure one again.`)
          }
          return done(lines.join('\n'), started)
        }

        case 'update': {
          const result = sandboxes.update(name, {
            port: args.port === undefined ? undefined : Number(args.port),
            description: args.description,
            workspace: args.workspace,
            plugin: args.plugin,
          })
          return done(
            result.changed.length === 0
              ? `Nothing to change on "${name}".`
              : `Updated "${name}": ${result.changed.join(', ')}.`,
            result,
          )
        }

        case 'rename': {
          if (args.to === undefined) throw new Error('rename needs "to": the new sandbox name')
          const result = sandboxes.rename(name, String(args.to))
          return done(`Renamed "${name}" to "${result.name}" (the data folder keeps its id).`, result)
        }

        case 'doctor': {
          const report = sandboxes.doctor()
          const lines = [`index: ${report.index}`, `data:  ${report.directory}`]
          for (const item of report.sandboxes) {
            lines.push(`  ${item.name}  ${item.status}`)
            for (const problem of item.problems) lines.push(`    ${problem}`)
          }
          if (report.sandboxes.length === 0) lines.push('  (no sandboxes recorded)')
          if (report.unregistered.length > 0) lines.push(`unregistered data: ${report.unregistered.join(', ')}`)
          return { action, ok: report.ok, summary: lines.join('\n'), data: report }
        }

        case 'launch': {
          // Detached and unwaited: the host prints its URL into its own window.
          // `start` is the variant that waits for the URL so a probe can follow.
          const launched = sandboxes.launch(name)
          return done(
            `Launched sandbox "${name}" (pid ${launched.pid}).\n` +
              `  home      ${launched.home}\n` +
              `  workspace ${launched.workspace}\n` +
              `  port      ${launched.port}\n` +
              'The URL and token appear in that window. Use action "start" instead when you need the URL back here.',
            launched,
          )
        }

        case 'open': {
          const opened = sandboxes.open(name)
          const lines = [
            `Sandbox "${name}" — the user runs this in their own terminal:`,
            `  ${opened.command}`,
            `  ${opened.command2}`,
            `Then they add a model once in Settings → Models; it stays in ${opened.home}.`,
          ]
          if (opened.model === 'none') lines.push('Current state: no model, so the page will say "choose a model" and messages will not send.')
          if (opened.workspace === 'absent' || opened.workspace === 'empty') {
            lines.push(`The workspace entry is not registered yet; after the page loads once, run action "fix-workspace".`)
          }
          return done(lines.join('\n'), opened)
        }

        case 'status': {
          const status = await sandboxes.status(name)
          if (!status.running) return done(`${name}: not running (port ${status.port} is free).`, status)
          if (status.http === undefined) return done(`${name}: port ${status.port} is in use but the probe did not answer.`, status)
          return done(`${name}: listening on ${status.port}, HTTP ${status.http} (401 still means alive).`, status)
        }

        case 'fix-workspace': {
          const result = sandboxes.patchWorkspace(name)
          const messages = {
            absent: 'no storages/workspace.json yet: start the sandbox and load the page once, then run this again',
            empty: 'the workspaces table is empty: load the page once so the host registers one, then run this again',
            patched: 'pointed the sandbox workspace at the copy; reload the page',
            already: 'the sandbox workspace already points at the copy',
          }
          return done(`${name}: ${messages[result]}`, { result })
        }

        case 'http': {
          const result = await sandboxes.http(name, {
            path: args.path === undefined ? undefined : String(args.path),
            method: args.method === undefined ? undefined : String(args.method),
            body: args.body === undefined ? undefined : String(args.body),
          })
          const lines = [`${result.method} ${result.path} → HTTP ${result.status}`]
          if (result.contentType !== undefined) lines.push(`content-type: ${result.contentType}`)
          if (result.location !== undefined) lines.push(`location: ${result.location}`)
          if (result.body.length > 0) lines.push(result.body.slice(0, 1500))
          if (result.truncated) lines.push('… truncated')
          return done(lines.join('\n'), result)
        }

        case 'seed': {
          const seeded = sandboxes.seed(name, {
            from: args.from === undefined ? undefined : String(args.from),
            entries: Array.isArray(args.entries) ? args.entries.map(String) : [],
            force: args.force === true,
          })
          const lines = [`seeded "${name}" from ${seeded.source}`]
          for (const item of seeded.copied) {
            lines.push(`  ${item.entry}: ${item.status}${item.warning === undefined ? '' : ` — ${item.warning}`}`)
          }
          return done(lines.join('\n'), seeded)
        }

        case 'stop': {
          const stopped = sandboxes.stop(name, { force: args.force === true })
          if (stopped.refused) {
            return {
              action,
              ok: false,
              summary:
                `Refusing to stop pid(s) ${stopped.foreign.join(', ')} on port ${stopped.port}: that listener is not the process this sandbox recorded. ` +
                'It may be the desktop app or another instance. Report it instead of killing it; re-run with force: true only if the user says so.',
              data: stopped,
            }
          }
          return done(
            stopped.stopped.length === 0
              ? `${name}: nothing listening on port ${stopped.port}.`
              : `${name}: stopped ${stopped.stopped.length} process(es) on port ${stopped.port}.`,
            stopped,
          )
        }

        case 'remove': {
          const result = sandboxes.remove(name, { confirmed: args.confirm === true })
          if (!result.confirmed) {
            return {
              action,
              ok: false,
              summary: `Refusing to remove "${name}" without confirm: true. It deletes ${result.path} — the model credentials added there and the installed plugin versions. Ask the user first.`,
              data: result,
            }
          }
          return done(`removed sandbox "${name}".`, result)
        }

        default:
          throw new Error(`unknown action "${action}"`)
      }
    },
  }
}
