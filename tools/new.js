/** `dsh_plugin_new`: interview-free scaffolding from a template recipe. */

import { scaffold } from '../lib/scaffold.js'
import { definedOnly, folderName, renderCheck, renderNew } from './shared.js'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

/**
 * Create a new bundle from the standard template.
 *
 * The work is `lib/scaffold.js`, shared with `scripts/new-bundle.mjs`, so a
 * bundle generated from the CLI and one generated here are byte-identical.
 */
export function pluginNew(defaultDirectory) {
  return {
    name: 'dsh_plugin_new',
    description:
      'Create a new DSH plugin bundle from the standard template: package manifest, bundle patch, entry module, locale dictionaries, icon, README, marketplace claim, checks.json, and release workflow — optionally an example tool and a skill. Deterministic: the same arguments always produce the same files. It runs dsh_plugin_check on the result and returns that report, so fix every reported failure before installing. Pass scope "preset" for a bundle that belongs to Creator mode only (no Host row).',
    parameters: {
      type: 'object',
      properties: {
        packageName: {
          type: 'string',
          description: 'Lowercase npm package name, such as "dsh-plugin-my-thing" or "@scope/my-thing". The preset row id is derived from it when rowId is omitted.',
        },
        title: {
          type: 'string',
          description: 'The name users see in Plugin Manager. Short, sentence case.',
        },
        description: {
          type: 'string',
          description: "What the plugin does and how to trigger it, in the user's language. Plugin Manager shows it verbatim.",
        },
        dest: {
          type: 'string',
          description: 'Directory to create. Defaults to a new folder named after the package inside the session working directory. Refuses a non-empty directory unless force is true.',
        },
        titleZh: { type: 'string', description: 'Chinese title, when the user works in Chinese. Adds locale/zh.json.' },
        descriptionZh: { type: 'string', description: 'Chinese description. Adds locale/zh.json.' },
        rowId: { type: 'string', description: 'Loader row id, lowercase letters, digits, and hyphens. Defaults to the package name without the "dsh-plugin-" prefix and any scope.' },
        toolName: { type: 'string', description: 'Name of the example tool, lowercase with underscores. Defaults to rowId with hyphens turned into underscores.' },
        skillName: { type: 'string', description: 'Skill directory name, when withSkill is true. Defaults to rowId.' },
        version: { type: 'string', description: 'Package version. Defaults to 0.1.0.' },
        withTool: { type: 'boolean', description: 'Include and register an example tool (default true). Set false for a plugin that only wires services or a skill.' },
        withSkill: { type: 'boolean', description: 'Include a SKILL.md and a skill-provider row (default false). The skill is then listed in every preset, not only Creator mode.' },
        scope: {
          type: 'string',
          enum: ['host', 'preset'],
          description: 'Where the bundle mounts. "host" (default) inserts one row that loads in every session, whatever its preset. "preset" overrides the Creator-mode preset and appends its rows inside it — no Host row — and generates tools/index.js plus the ./tools export those rows name. Use "preset" when the plugin exists for one mode only.',
        },
        force: { type: 'boolean', description: 'Write into a directory that already has files, overwriting only the files this template generates.' },
        recipe: {
          type: 'string',
          description: 'Directory of another scheme to generate from (a folder holding recipe.json plus its templates). Defaults to the built-in bundle scheme.',
        },
        configPath: {
          type: 'string',
          description: 'Read any of the fields above from a JSON file instead of the arguments; arguments that are also given win. Use it when a plan already exists on disk.',
        },
      },
      required: ['packageName', 'title', 'description'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          dest: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          warnings: { type: 'array', items: { type: 'string' } },
          checks: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              pass: { type: 'integer' },
              warn: { type: 'integer' },
              fail: { type: 'integer' },
              findings: { type: 'array', items: { type: 'string' } },
            },
            required: ['ok', 'pass', 'warn', 'fail', 'findings'],
          },
        },
        required: ['dest', 'files', 'warnings', 'checks'],
      },
      render: (_args, value) => [{ type: 'text', text: renderNew(value) }],
    },
    async execute(args, exec) {
      const fromFile = args.configPath === undefined
        ? {}
        : JSON.parse(await readFile(resolve(String(args.configPath)), 'utf8'))
      const merged = { ...fromFile, ...definedOnly(args) }
      delete merged.configPath

      if (merged.dest === undefined) {
        const base = defaultDirectory(exec)
        if (base === undefined) {
          throw new Error('dest is required: this deployment exposes no working directory for the session')
        }
        merged.dest = resolve(base, folderName(String(merged.packageName)))
      }

      const result = await scaffold(merged)
      return {
        dest: result.dest,
        files: result.files,
        warnings: result.warnings,
        checks: {
          ok: result.checks.ok,
          pass: result.checks.summary.pass,
          warn: result.checks.summary.warn,
          fail: result.checks.summary.fail,
          findings: result.checks.checks
            .filter(check => check.status !== 'pass')
            .map(check => `${check.status.toUpperCase()} ${check.id}: ${check.message}`),
        },
      }
    },
  }
}

/**
 * Release readiness: what is in the tarball, will DSH accept it, and does it
 * install and activate in a sandbox.
 *
 * Publishing is not an action here on purpose — `npm publish` is irreversible and
 * the account decision belongs to the user. The tool reports what to run.
 */
