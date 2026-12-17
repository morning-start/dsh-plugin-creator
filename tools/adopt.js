/** `dsh_plugin_adopt`: audit an existing plugin against the standard, then normalise it in place. */

import { applyAdoption, auditProject, planAdoption } from '../lib/adopt.js'
import { STANDARD_VERSION } from '../lib/standard.js'

export function adoptTool(defaultDirectory) {
  return {
    name: 'dsh_plugin_adopt',
    description:
      `Measure an existing DSH plugin project against the standard template (generation ${STANDARD_VERSION}) and bring it up to it: it plans, it does not rewrite the plugin. Reports every standard file, the manifest fields, whether the project declares the rules it already passes, and whether its release pipeline is the fixed one, then applies only the deterministic part — a repository field from the git remote, missing standard files rendered from the template (README, icon, locale, .gitignore, the release workflow), a checks.json assembled from rules the project already passes, missing rules merged into an existing checks.json, .gitignore entries, a market.json draft. Never reformats an existing file, never adds a rule the project fails, refuses a dirty working tree, and is idempotent; the one replacement is a release workflow carrying this toolkit's own marker. Everything else is reported as a decision (which preset a tool belongs to, whether it is published) or a manual item (preset patch drift after a DSH upgrade). Defaults to a plan; pass mode "apply" to write.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The plugin package directory. Defaults to the session working directory.' },
        mode: {
          type: 'string',
          enum: ['plan', 'apply'],
          description: 'plan (default) reports only; apply writes the safe additions.',
        },
        force: {
          type: 'boolean',
          description: 'Write even when the working tree has uncommitted changes. Only when the project is yours and the plan has been read.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          directory: { type: 'string' },
          mode: { type: 'string', enum: ['plan', 'apply'] },
          standard: { type: 'integer' },
          shape: {
            type: 'object',
            properties: {
              scope: { type: 'string' },
              withTool: { type: 'boolean' },
              withSkill: { type: 'boolean' },
              hasZh: { type: 'boolean' },
            },
          },
          bundle: {
            type: 'object',
            properties: {
              pass: { type: 'integer' },
              warn: { type: 'integer' },
              fail: { type: 'integer' },
            },
            required: ['pass', 'warn', 'fail'],
          },
          actions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                path: { type: 'string' },
                detail: { type: 'string' },
              },
              required: ['id', 'path', 'detail'],
            },
          },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, detail: { type: 'string' } },
              required: ['id', 'detail'],
            },
          },
          manual: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, detail: { type: 'string' } },
              required: ['id', 'detail'],
            },
          },
          applied: { type: 'array', items: { type: 'string' } },
          skipped: { type: 'array', items: { type: 'string' } },
          blocked: { type: 'string' },
        },
        required: ['directory', 'mode', 'standard', 'shape', 'bundle', 'actions', 'decisions', 'manual', 'applied', 'skipped'],
      },
      render: (_args, value) => [{ type: 'text', text: renderAdoption(value) }],
    },
    async execute(args) {
      const directory = args.path === undefined ? defaultDirectory() : String(args.path)
      const audit = await auditProject(directory)
      const plan = await planAdoption(directory, audit)
      const mode = args.mode === 'apply' ? 'apply' : 'plan'
      let applied = []
      let skipped = []
      if (mode === 'apply') {
        const result = await applyAdoption(directory, plan, { force: args.force === true })
        applied = result.applied.map(item => `${item.id} (${item.path})`)
        skipped = result.skipped.map(item => `${item.id} (${item.path}): ${item.reason}`)
      }
      return {
        directory,
        mode,
        standard: STANDARD_VERSION,
        shape: {
          scope: plan.shape.scope ?? 'unknown',
          withTool: plan.shape.withTool === true,
          withSkill: plan.shape.withSkill === true,
          hasZh: plan.shape.hasZh === true,
        },
        bundle: audit.bundle.summary,
        actions: plan.actions.map(action => ({ id: action.id, path: action.path, detail: action.detail })),
        decisions: plan.decisions,
        manual: plan.manual,
        applied,
        skipped,
        ...(plan.blocked === undefined ? {} : { blocked: plan.blocked }),
      }
    },
  }
}

export function renderAdoption(value) {
  const lines = [
    `${value.directory} — standard ${value.standard}, bundle ${value.bundle.pass} pass, ${value.bundle.warn} warn, ${value.bundle.fail} fail`,
    `shape: ${value.shape.scope} scope${value.shape.withTool ? ', with a tool' : ''}${value.shape.withSkill ? ', with a skill' : ''}${value.shape.hasZh ? ', Chinese locale' : ''}`,
  ]
  if (value.blocked !== undefined) lines.push(`blocked: ${value.blocked}`)
  if (value.actions.length === 0) lines.push('nothing to add: the standard files are already there')
  else {
    lines.push(value.mode === 'apply' ? 'added:' : 'would add:')
    for (const action of value.actions) lines.push(`  auto   ${action.id.padEnd(22)} ${action.detail}`)
  }
  if (value.decisions.length > 0) {
    lines.push('needs a decision (not touched):')
    for (const item of value.decisions) lines.push(`  decide ${item.id.padEnd(22)} ${item.detail}`)
  }
  if (value.manual.length > 0) {
    lines.push('report only:')
    for (const item of value.manual) lines.push(`  manual ${item.id.padEnd(22)} ${item.detail}`)
  }
  for (const line of value.skipped) lines.push(`  = ${line}`)
  if (value.mode === 'apply' && value.applied.length > 0) {
    lines.push('', 'next: run dsh_project_check on the project, then review git diff before committing')
  }
  return lines.join('\n')
}