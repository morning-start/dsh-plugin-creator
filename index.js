/**
 * Host half of `@morning-start/dsh-plugin-creator`.
 *
 * This file is mounted at Host level by the `creator-host` row, and it must stay
 * a no-op. That row exists so the plugin panels can *see* the bundle: they judge
 * 「已生效」from the loader's entry list, and a row mounted inside a preset is
 * mounted per agent, never at boot. Loading this file therefore adds no tool,
 * prompt section, or service to any preset — but it does now reach every profile,
 * so nothing may ever be registered here. The capability half lives in `./tools`,
 * which the patch mounts inside `preset-cordis` and nowhere else.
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
