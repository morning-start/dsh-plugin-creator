/**
 * {{title}}
 *
 * {{description}}
 *
 * This half is deliberately not mounted. The patch overrides one shipped preset
 * and appends this bundle's rows inside it, and those rows name `{{packageName}}/tools`
 * — so the tool is registered by `tools/index.js`, per preset, and this entry
 * module exists only because a package needs one (`index.js` is what an installed
 * bundle is inspected through).
 *
 * Adding a Host row here instead would load the file in every session, whatever
 * its preset: that is a decision about scope, not a detail, and it is the wrong
 * one for a plugin that exists for a single mode.
 */

export const name = '{{rowId}}'

export function apply(ctx) {
  // Nothing to register: `tools/index.js` is what the preset row mounts.
  void ctx
}