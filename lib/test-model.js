/**
 * One test model, reused by every sandbox.
 *
 * A sandbox starts with an empty DSH_HOME, so it has no model. Adding one is a
 * step the user must do themselves — testing burns real tokens, and which model
 * to burn them on is their call. Doing it once per sandbox is the annoyance this
 * module removes: capture the model the user just configured, keep it as a
 * global source, and copy it into every new sandbox.
 *
 * Two things make this harder than copying a file:
 *
 *   1. A model is not a thing of its own. In `settings.yaml` it lives under
 *      `llm-pi-ai.providers.<provider>.models`, so a lone model would carry no
 *      base URL and no key. The unit is the **provider**.
 *   2. A provider's key may be stored two ways: an `api-key` record under
 *      `records:` (key `<provider>/<id>`), or an entry under `refs:` named
 *      `<PROVIDER>_API_KEY`. Both are copied verbatim.
 *
 * Nothing here parses YAML into a structure. Fields inside `models` belong to
 * DSH; re-emitting them from our own model of that schema is how a sandbox ends
 * up with a provider that renders as broken. So blocks move as text, and the
 * only thing this module understands is indentation.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where the global source lives, next to the DSH home it belongs to. */
export function testModelPath(home = join(homedir(), '.dsh')) {
  return join(home, 'plugin-creator', 'test-model.json')
}

/** Read the global source, or undefined when none was saved. */
export function readTestModel(path) {
  const file = path ?? testModelPath()
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed?.version === 1 ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Save the global source. The key sits in this file in plain text, like DSH's own. */
export function writeTestModel(model, path) {
  const file = path ?? testModelPath()
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ version: 1, ...model }, null, 2)}\n`, 'utf8')
  return file
}

/** Forget the global source. */
export function clearTestModel(path) {
  const file = path ?? testModelPath()
  if (!existsSync(file)) return false
  writeFileSync(file, '', 'utf8')
  // An empty file reads as "none"; deleting keeps the directory for later saves.
  return true
}

/* ------------------------------------------------------------------ reading */

function lines(text) {
  return text.replace(/\r\n/g, '\n').split('\n')
}

function indentOf(line) {
  return line.length - line.trimStart().length
}

function isBlank(line) {
  return line.trim().length === 0
}

/**
 * Locate a mapping key at an exact indentation and return its body's line range.
 *
 * `from`/`to` bound the search, so `providers:` is never found inside a nested
 * provider that happens to define one.
 */
function blockRange(all, key, indent, from = 0, to = all.length) {
  for (let index = from; index < to; index++) {
    const line = all[index]
    if (isBlank(line) || line.trimStart().startsWith('#')) continue
    if (indentOf(line) !== indent) continue
    if (line.trim() === `${key}:`) {
      let end = index + 1
      while (end < to) {
        const next = all[end]
        if (!isBlank(next) && !next.trimStart().startsWith('#') && indentOf(next) <= indent) break
        end++
      }
      return { start: index, end }
    }
  }
  return undefined
}

/** The top-level key list of a YAML file, for error messages. */
export function topLevelKeys(text) {
  return lines(text)
    .filter(line => /^[A-Za-z][^:]*:/.test(line))
    .map(line => line.split(':')[0])
}

/**
 * Providers declared in a settings file, with their line ranges.
 *
 * Shape: `llm-pi-ai:` -> `providers:` -> `<provider>:` -> `models:`.
 * Providers sit at the first indentation deeper than `providers:`.
 */
export function listProviders(text) {
  const all = lines(text)
  const llm = blockRange(all, 'llm-pi-ai', 0)
  if (llm === undefined) return []
  const providers = blockRange(all, 'providers', 2, llm.start, llm.end)
  if (providers === undefined) return []

  const found = []
  for (let index = providers.start + 1; index < providers.end; index++) {
    const line = all[index]
    if (isBlank(line) || line.trimStart().startsWith('#')) continue
    const indent = indentOf(line)
    if (indent !== 4) continue
    if (!/^[^\s#][^:]*:\s*$/.test(line.trim())) continue
    const name = line.trim().slice(0, -1).trim()
    let end = index + 1
    while (end < providers.end) {
      const next = all[end]
      if (!isBlank(next) && !next.trimStart().startsWith('#') && indentOf(next) <= indent) break
      end++
    }
    found.push({ name, start: index, end, lines: all.slice(index, end) })
    index = end - 1
  }
  return found
}

/** Whether a provider has a credential entry, and which shape it uses. */
export function credentialFor(text, provider) {
  const all = lines(text)
  const wanted = `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`

  const refs = blockRange(all, 'refs', 0)
  if (refs !== undefined) {
    for (let index = refs.start + 1; index < refs.end; index++) {
      const line = all[index]
      if (isBlank(line) || indentOf(line) !== 2) continue
      const key = line.trim().split(':')[0]
      if (key === wanted) {
        let end = index + 1
        while (end < refs.end && (isBlank(all[end]) || indentOf(all[end]) > 2)) end++
        return { section: 'refs', name: key, lines: all.slice(index, end) }
      }
    }
  }

  const records = blockRange(all, 'records', 0)
  if (records !== undefined) {
    for (let index = records.start + 1; index < records.end; index++) {
      const line = all[index]
      if (isBlank(line) || indentOf(line) !== 2) continue
      const key = line.trim().split(':')[0]
      if (!key.startsWith(`${provider}/`)) continue
      let end = index + 1
      while (end < records.end && (isBlank(all[end]) || indentOf(all[end]) > 2)) end++
      const body = all.slice(index, end)
      if (body.some(entry => /kind:\s*api-key/.test(entry))) {
        return { section: 'records', name: key, lines: body }
      }
    }
  }
  return undefined
}

/* ----------------------------------------------------------------- capturing */

/**
 * Snapshot the test model out of a configured sandbox.
 *
 * @param {{home: string, name?: string}} sandbox
 * @param {{provider?: string, credentialsText?: string}} options
 * @returns {{capturedFrom?: string, capturedAt: string, provider: string,
 *   providerBlock: string[], credential: {section: string, lines: string[]}}}
 * @throws when the sandbox has no model, or when several providers have one and
 *   `provider` was not given — the caller is expected to ask rather than guess.
 */
export function captureTestModel(sandbox, options = {}) {
  const settingsPath = join(sandbox.home, 'settings.yaml')
  const credentialsPath = join(sandbox.home, '.credentials.yaml')
  if (!existsSync(settingsPath)) {
    throw new Error(`sandbox "${sandbox.name ?? sandbox.home}" has no settings.yaml — add a model in Settings → Models first`)
  }
  const settings = readFileSync(settingsPath, 'utf8')
  const credentials = existsSync(credentialsPath) ? readFileSync(credentialsPath, 'utf8') : ''

  const providers = listProviders(settings)
  if (providers.length === 0) {
    throw new Error(`no provider is configured in ${settingsPath} — add a model in Settings → Models first`)
  }

  const withKeys = providers.filter(provider => credentialFor(credentials, provider.name) !== undefined)
  const candidates = withKeys.length > 0 ? withKeys : providers

  const chosen = options.provider === undefined
    ? candidates.length === 1 ? candidates[0] : undefined
    : candidates.find(provider => provider.name === options.provider)

  if (chosen === undefined) {
    const names = candidates.map(provider => provider.name).join(', ')
    throw new Error(
      options.provider === undefined
        ? `several providers are configured in that sandbox (${names}); say which one to keep as the test model`
        : `provider "${options.provider}" with a credential was not found in that sandbox (found: ${names || 'none'})`,
    )
  }

  const credential = credentialFor(credentials, chosen.name)
  if (credential === undefined) {
    throw new Error(`provider "${chosen.name}" has no credential in that sandbox — the key would not come along`)
  }

  // Store the block with its base indentation removed, so the target's own
  // indentation decides where it lands.
  const base = indentOf(chosen.lines[0])
  const providerBlock = chosen.lines.map(line => (isBlank(line) ? '' : line.slice(base)))

  const credentialBase = indentOf(credential.lines[0])
  const credentialLines = credential.lines.map(line => (isBlank(line) ? '' : line.slice(credentialBase)))

  return {
    capturedFrom: sandbox.name,
    capturedAt: new Date().toISOString(),
    provider: chosen.name,
    providerBlock,
    credential: { section: credential.section, lines: credentialLines },
  }
}

/* ----------------------------------------------------------------- applying */

function insertIntoSection(all, sectionName, blockLines) {
  const range = blockRange(all, sectionName, 0)
  if (range === undefined) {
    // Append the section at the end, creating it.
    const trimmed = trimTrailingBlanks(all)
    return [...trimmed, `${sectionName}:`, ...blockLines]
  }
  // Insert after the last real line of the section, not after its trailing
  // blanks: `refs:` followed by an empty line and then entries still parses,
  // but it reads as if the file were edited by hand badly.
  let cut = range.start + 1
  for (let index = range.start + 1; index < range.end; index++) {
    if (!isBlank(all[index])) cut = index + 1
  }
  return [...all.slice(0, cut), ...blockLines, ...all.slice(cut)]
}

function trimTrailingBlanks(all) {
  const copy = [...all]
  while (copy.length > 0 && isBlank(copy[copy.length - 1])) copy.pop()
  return copy
}

/** Write YAML lines back with a single trailing newline and no dangling blanks. */
function writeYaml(path, all) {
  writeFileSync(path, `${trimTrailingBlanks(all).join('\n')}\n`, 'utf8')
}

/**
 * Copy the saved test model into a sandbox home.
 *
 * Creates `settings.yaml` when the sandbox has none yet (a fresh sandbox does
 * not), and merges into an existing one otherwise. Existing providers of the
 * same name are left alone and reported as skipped — the sandbox's own
 * configuration wins over the global default.
 */
export function applyTestModel(home, model) {
  const settingsPath = join(home, 'settings.yaml')
  const credentialsPath = join(home, '.credentials.yaml')
  const result = { settings: 'unchanged', credentials: 'unchanged', provider: model.provider }

  const settingsExists = existsSync(settingsPath)
  const settings = settingsExists ? readFileSync(settingsPath, 'utf8') : ''
  if (settingsExists && listProviders(settings).some(provider => provider.name === model.provider)) {
    result.settings = 'skipped'
  } else {
    const all = lines(settings)
    const haveLlm = blockRange(all, 'llm-pi-ai', 0) !== undefined
    const indented = model.providerBlock.map(line => (line.length === 0 ? '' : `    ${line}`))

    let next
    if (!haveLlm) {
      const head = all.length > 0 && all.some(line => line.trim().length > 0) ? all : []
      next = [...head, 'llm-pi-ai:', '  providers:', ...indented, '']
    } else {
      const llm = blockRange(all, 'llm-pi-ai', 0)
      const haveProviders = blockRange(all, 'providers', 2, llm.start, llm.end) !== undefined
      if (haveProviders) {
        const providers = blockRange(all, 'providers', 2, llm.start, llm.end)
        const before = all.slice(0, providers.end)
        const after = all.slice(providers.end)
        next = [...before, ...indented, ...after]
      } else {
        const before = all.slice(0, llm.start + 1)
        const after = all.slice(llm.start + 1)
        next = [...before, '  providers:', ...indented, ...after]
      }
    }
    writeYaml(settingsPath, next)
    result.settings = settingsExists ? 'merged' : 'created'
  }

  const credentialsExists = existsSync(credentialsPath)
  const credentials = credentialsExists ? readFileSync(credentialsPath, 'utf8') : 'version: 1\n\nrecords:\n\nrefs:\n'
  const already = model.credential.section === 'refs'
    ? blockRange(lines(credentials), 'refs', 0) !== undefined
      && lines(credentials).slice(blockRange(lines(credentials), 'refs', 0).start + 1, blockRange(lines(credentials), 'refs', 0).end)
        .some(line => line.trim().startsWith(`${model.credential.lines[0].split(':')[0]}:`))
    : blockRange(lines(credentials), 'records', 0) !== undefined
      && lines(credentials).slice(blockRange(lines(credentials), 'records', 0).start + 1, blockRange(lines(credentials), 'records', 0).end)
        .some(line => line.trim().startsWith(`${model.credential.lines[0].split(':')[0]}:`))

  if (already) {
    result.credentials = 'skipped'
  } else {
    const all = lines(credentials)
    const indented = model.credential.lines.map(line => (line.length === 0 ? '' : `  ${line}`))
    const next = insertIntoSection(all, model.credential.section, indented)
    mkdirSync(home, { recursive: true })
    writeYaml(credentialsPath, next)
    result.credentials = credentialsExists ? 'merged' : 'created'
  }

  return result
}