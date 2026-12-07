/** `dsh_repo`: create or align the GitHub repository a plugin ships from. */

import { resolve } from 'node:path'
import { createRepository, planRepository, updateRepository } from '../lib/repo.js'
import { join } from 'node:path'

export const repoTool = {
  name: 'dsh_repo',
  description:
    'Put a plugin project on GitHub. `plan` reads the current state and prints the exact gh commands it would run, changing nothing. `create` is for a directory with no `origin`: git init, declare `repository` in package.json, `gh repo create <owner>/<repo> --public --source . --remote origin --push`, then add the `dsh-plugin` topic — a plugin repository is public by default because that topic is how the plugin market finds it. `update` is for a directory that already points at GitHub: change the visibility only when it differs from the target, add the topic (idempotent), and align package.json\'s `repository` in its own commit — it never pushes, so publishing the commit stays your call.',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['plan', 'create', 'update'],
        description: 'plan: read-only preview of the commands; create: no origin yet; update: already on GitHub.',
      },
      path: { type: 'string', description: 'The project directory. Absolute.' },
      owner: { type: 'string', description: 'For create: the GitHub account or organisation that will own the repository.' },
      repo: { type: 'string', description: 'For create: the repository name. Defaults to package.json name without its scope.' },
      visibility: {
        type: 'string',
        enum: ['public', 'private', 'internal'],
        description: 'Target visibility. Defaults to public, which is what makes a plugin discoverable.',
      },
      topic: { type: 'string', description: 'The repository topic. Defaults to dsh-plugin, the one the market discovers.' },
      description: { type: 'string', description: 'Optional repository description to set on GitHub.' },
      dryRun: { type: 'boolean', description: 'Report the steps without running them.' },
      commit: { type: 'boolean', description: 'For update: commit the package.json change. Defaults to true; the commit is never pushed.' },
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
    const options = {
      owner: args.owner === undefined ? undefined : String(args.owner),
      repo: args.repo === undefined ? undefined : String(args.repo),
      visibility: args.visibility === undefined ? undefined : String(args.visibility),
      topic: args.topic === undefined ? undefined : String(args.topic),
      description: args.description === undefined ? undefined : String(args.description),
      dryRun: args.dryRun === true,
      commit: args.commit !== false,
    }

    if (action === 'plan') {
      const plan = planRepository(path, options)
      const lines = [
        `${path}`,
        `${plan.action} ${plan.target ?? '(unknown target)'} — visibility ${plan.visibility}, topic ${plan.topic}`,
      ]
      if (plan.problem !== undefined) {
        lines.push('', `blocked: ${plan.problem}`)
        return { action, ok: false, summary: lines.join('\n'), data: plan }
      }
      lines.push(...(plan.steps.length === 0 ? ['', '(nothing to change)'] : ['', ...plan.steps.map(step => `  ${step}`)]))
      return { action, ok: true, summary: lines.join('\n'), data: plan }
    }

    if (action === 'create') {
      const result = createRepository(path, options)
      const lines = [`${path}`]
      for (const step of result.steps) {
        lines.push(`${step.ok === false ? 'FAIL' : 'ok  '} ${step.step}${step.detail === undefined || step.detail === '' ? '' : `  — ${step.detail}`}`)
      }
      if (result.url !== undefined) lines.push('', result.url)
      if (result.ok !== true) lines.push('', `stopped at ${result.failedAt}. Nothing after it ran.`)
      return { action, ok: result.ok === true, summary: lines.join('\n'), data: result }
    }

    if (action === 'update') {
      const result = updateRepository(path, options)
      if (result.unchanged === true) {
        return {
          action,
          ok: true,
          summary: `${path}\n${result.url ?? ''} is already aligned; nothing to change.`,
          data: result,
        }
      }
      const lines = [`${path}`]
      if (result.dryRun === true) lines.push('dry run: nothing was changed.')
      for (const step of result.steps) {
        lines.push(`${step.ok === false ? 'FAIL' : 'ok  '} ${step.step}${step.detail === undefined || step.detail === '' ? '' : `  — ${step.detail}`}`)
      }
      if (result.url !== undefined) lines.push('', result.url)
      return { action, ok: result.ok === true, summary: lines.join('\n'), data: result }
    }

    throw new Error(`unknown action "${action}"`)
  },
}

/**
 * Drive a headless browser against a sandbox page: screenshot it, assert on it,
 * or evaluate an expression in it.
 *
 * This is the integration-test half of the cycle. A sandbox supplies the URL and
 * token; this supplies the eyes — real screenshots, real assertions, real clicks —
 * so "the tab is there and shows data" stops depending on someone describing it.
 * It is not a substitute for a human on look-and-feel: a screenshot proves what
 * rendered, assertions prove what must be true.
 */
