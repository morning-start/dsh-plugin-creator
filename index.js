/**
 * Host half of `@morning-start/dsh-plugin-creator`.
 *
 * This bundle mounts nothing at Host level: `cordis.patch.yml` has no Host row,
 * only the Creator-mode preset override. The capability half lives in `./tools`,
 * which the patch mounts inside `preset-cordis` and nowhere else. This file is
 * kept because `package.json` exports `.` (the plugin-manager card and the
 * license/metadata tooling resolve it); loading it adds no tool, prompt
 * section, or service to any preset.
 *
 * If a Host-wide service is ever genuinely needed, mount this row again — and
 * say in the patch why the scope had to widen. Anything registered here must go
 * inside `ctx.effect(...)` so unloading the bundle removes it.
 */

export const name = 'creator'

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx) {
  void ctx
}