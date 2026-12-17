/**
 * {{title}} — the preset-scoped half.
 *
 * The patch mounts this module INSIDE the Creator-mode preset
 * (`name: '{{packageName}}/tools'`), so everything registered here is visible in
 * that mode and nowhere else. Keep the registrations in this one file: a linked
 * plugin resolves from the profile's `node_modules`, which HMR does not watch, so
 * a barrel that only re-exports leaves an already-running host with the old
 * binding set and the tools vanish with no error.
 */
import { exampleTool } from './example.js'

export const name = '{{rowId}}-tools'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(exampleTool), '{{rowId}}/{{toolName}}')
}