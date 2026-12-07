/** `dsh_plugin_release`: readiness, packing, rehearsal, and the version bump. */

import { join, resolve } from 'node:path'
import { bumpVersion, inspectRelease, packRelease, rehearseRelease } from '../lib/release.js'

export const releaseTool = {
  name: 'dsh_plugin_release',
  description:
    'Prepare a plugin package for release. `version` moves package.json\'s version and prints the commit / tag / push commands — the only action that writes to the project. `check` reports what the packer would ship, whether the running DSH satisfies the package\'s engines/peer requirement, and what blocks a registry publish. `pack` writes the tarball. `rehearse` packs, installs it into a sandbox, and reads the composed config back — the only check that proves it installs and activates, plus the rollback command. Nothing here publishes: in a project generated from this toolkit, pushing the tag is what publishes, in CI.',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['version', 'check', 'pack', 'rehearse'],
        description: 'version: step 1 of the release flow, bumps package.json and prints the next commands; check readiness; pack the tarball; or rehearse installing it in a sandbox.',
      },
      path: { type: 'string', description: 'The package directory (the folder holding package.json). Absolute.' },
      part: {
        type: 'string',
        enum: ['patch', 'minor', 'major'],
        description: 'For version: which component to bump. Defaults to patch; ignored when version is given.',
      },
      version: { type: 'string', description: 'For version: an explicit target such as 1.4.0 instead of a bump part.' },
      outDir: { type: 'string', description: 'For pack: where to write the tarball. Defaults to <path>/tmp/release.' },
      sandbox: { type: 'string', description: 'For rehearse: sandbox name to install into. Defaults to "rollback".' },
      dshVersion: { type: 'string', description: 'For check: the DSH version to test compatibility against. Defaults to `dsh --version`.' },
      project: { type: 'string', description: 'For rehearse: project root holding tmp/sandboxes. Defaults to the package directory.' },
    },
    required: ['action', 'path'],
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        ok: { type: 'boolean' },
        summary: { type: 'string' },
        data: { type: 'object', additionalProperties: true },
      },
      required: ['action', 'ok', 'summary', 'data'],
    },
    render: (_args, value) => [{ type: 'text', text: value.summary }],
  },
  async execute(args) {
    const action = String(args.action)
    const path = resolve(String(args.path))

    if (action === 'check') {
      const report = await inspectRelease(path, {
        dshVersion: args.dshVersion === undefined ? undefined : String(args.dshVersion),
      })
      const lines = [`${report.target}: ${report.summary.fail} fail, ${report.summary.warn} warn, ${report.summary.pass} pass`]
      for (const check of report.checks) {
        if (check.status === 'pass') continue
        lines.push(`${check.status.toUpperCase()} ${check.id}: ${check.message}`)
      }
      if (report.summary.fail === 0) {
        lines.push(report.package.name === undefined
          ? 'No blocking problem found.'
          : `${report.package.name}@${report.package.version} has no blocking problem; next: action "pack", then "rehearse".`)
      }
      return { action, ok: report.ok, summary: lines.join('\n'), data: report }
    }

    if (action === 'version') {
      const part = args.part === undefined ? { part: 'patch' } : { part: String(args.part) }
      const result = bumpVersion(path, args.version === undefined ? part : { version: String(args.version) })
      const lines = [
        `${path}`,
        `${result.previous} -> ${result.version}`,
        '',
        'Next (the CI does the publish once the tag is pushed):',
        ...result.steps.map(step => `  ${step}`),
      ]
      return { action, ok: true, summary: lines.join('\n'), data: result }
    }

    if (action === 'pack') {
      const outDir = args.outDir === undefined ? join(path, 'tmp', 'release') : resolve(String(args.outDir))
      const packed = packRelease(path, outDir)
      return { action, ok: true, summary: `Packed ${packed.tarball}\nvia: ${packed.command}`, data: packed }
    }

    if (action === 'rehearse') {
      const result = await rehearseRelease(path, {
        project: args.project === undefined ? undefined : String(args.project),
        sandbox: args.sandbox === undefined ? undefined : String(args.sandbox),
      })
      const lines = [`Rehearsal in sandbox "${result.sandbox}": ${result.ok ? 'installed and composed' : 'FAILED'}`]
      for (const step of result.steps) lines.push(`  ${step.step}: ${step.detail}`)
      lines.push(`  rollback: ${result.rollback}`)
      lines.push(`  publish:  ${result.publish}`)
      return { action, ok: result.ok, summary: lines.join('\n'), data: result }
    }

    throw new Error(`unknown action "${action}"`)
  },
}

/**
 * Put the project on GitHub, or align the repository it already points at.
 *
 * The two situations are genuinely different and mixing them is how a project
 * ends up with a stray second repository: `create` is for a directory with no
 * origin, `update` for one that already has a GitHub remote. `update` never
 * pushes — preparing a commit and publishing it are separate decisions.
 */
