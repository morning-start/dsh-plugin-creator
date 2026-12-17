# {{packageName}} — bundle patch layer.
#
# One preset override, and deliberately NO Host row. A Host row loads in every
# session, whatever its preset; everything this bundle adds belongs to one mode,
# so it is appended inside that mode's plugin list instead. The bundle is still
# recognised as installed without any Host row: identity comes from
# `dsh.bundle.patch` in `package.json`, not from what the patch inserts.
#
# Every other preset is untouched — not patched, not restated — so installing
# this bundle cannot change what they compose. Removing the bundle removes this
# layer, the preset falls back to the shipped declaration, and the rows below
# disappear with it.
#
# IMPORTANT — a patch replaces the whole `config` of a row, and patches never
# deep-merge. The list from `# --- shipped preset-cordis ---` to
# `# --- end shipped ---` is a verbatim copy of the shipped Creator-mode preset,
# which is why it is here at all. After a DSH upgrade that adds a row to that
# preset, re-copy this block: `node scripts/check-patch.mjs .` from
# @morning-start/dsh-plugin-creator reports when it has drifted.
#
# --- shipped preset-cordis (verbatim, re-indented) ---
{{shippedPresetBlock}}
# --- end shipped ---

      # --- {{packageName}} additions (Creator mode only) ---

      # Tools: the package's `tools` subpath, mounted on this preset's context.
      - id: {{rowId}}-tools
        name: '{{packageName}}/tools'

      # Skills: a second filesystem provider, isolated to this package's own
      # `skills/` directory. `includeDefaultRoots: false` keeps it from re-scanning
      # the project and user roots that the shipped provider owns.
      - id: {{rowId}}-skills
        name: '@deepseek-ai/dsh-skill-filesystem'
        config:
          providerName: {{rowId}}-skills
          includeDefaultRoots: false
          customSkillDirs:
            - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('{{packageName}}/package.json')), 'skills')