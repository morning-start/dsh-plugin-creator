/**
 * Preset-scoped half of `@morning-start/dsh-plugin-creator`.
 *
 * The bundle patch mounts this row inside the Creator-mode preset only, so every
 * tool registered here is visible in Creator mode and nowhere else. Unloading the
 * bundle removes the row, its registrations, and therefore the tools.
 *
 * This file registers; the tools themselves live one per file next to it:
 *
 *   guard.js    the install guard (not a tool — it refuses installs)
 *   check.js    dsh_project_check, dsh_plugin_check
 *   adopt.js    dsh_plugin_adopt
 *   new.js      dsh_plugin_new
 *   release.js  dsh_plugin_release
 *   repo.js     dsh_repo
 *   ui.js       dsh_plugin_ui
 *   sandbox.js  dsh_sandbox
 *   shared.js   helpers more than one tool needs
 *
 * Rules for anything added here:
 * - register through `ctx.effect(...)` so teardown is automatic;
 * - use Node built-ins only. A preset row resolves its imports from the profile,
 *   so `@deepseek-ai/*` helpers (`defineTool`, schemastery) are not importable
 *   from this package; write raw JSON Schema instead of a schema builder;
 * - keep each tool read-only unless its description says otherwise.
 */

import { adoptTool } from './adopt.js'
import { pluginCheck, projectCheck } from './check.js'
import { localInstallGuard, sessionDirectory } from './guard.js'
import { pluginNew } from './new.js'
import { releaseTool } from './release.js'
import { repoTool } from './repo.js'
import { sandboxTool } from './sandbox.js'
import { uiTool } from './ui.js'

export const name = 'creator-tools'
export const inject = ['tools']

/**
 * Register every Creator-mode tool this bundle adds.
 * @param {import('@deepseek-ai/cordis').Context} ctx - preset-scoped context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(pluginCheck), 'dsh-plugin-creator/dsh_plugin_check')
  ctx.effect(() => ctx.tools.register(projectCheck), 'dsh-plugin-creator/dsh_project_check')
  ctx.effect(() => ctx.tools.register(pluginNew(() => sessionDirectory(ctx))), 'dsh-plugin-creator/dsh_plugin_new')
  ctx.effect(() => ctx.tools.register(sandboxTool(() => sessionDirectory(ctx))), 'dsh-plugin-creator/dsh_sandbox')
  ctx.effect(() => ctx.tools.register(releaseTool), 'dsh-plugin-creator/dsh_plugin_release')
  ctx.effect(() => ctx.tools.register(repoTool), 'dsh-plugin-creator/dsh_repo')
  ctx.effect(() => ctx.tools.register(uiTool(() => sessionDirectory(ctx))), 'dsh-plugin-creator/dsh_plugin_ui')
  ctx.effect(() => ctx.tools.register(adoptTool(() => sessionDirectory(ctx))), 'dsh-plugin-creator/dsh_plugin_adopt')
  ctx.effect(() => ctx.tools.guard(localInstallGuard), 'dsh-plugin-creator/no-local-install')
}