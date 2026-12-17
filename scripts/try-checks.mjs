// Tests for the project-check engine: the four rule types that carry the
// "开发规范化" load, plus the checks-file loader.
//
//   node scripts/try-checks.mjs

import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadChecks, runProjectChecks } from '../lib/checks.js'
import { inspectBundle } from '../lib/bundle-check.js'
import { runRules, walk } from '../lib/rules.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const work = join(repo, 'tmp', 'test-checks')

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

async function expectError(label, body, pattern) {
  try {
    await body()
    failures.push(`${label}: expected an error, got none`)
    console.log(`  FAIL ${label} — expected an error`)
  } catch (error) {
    const matched = pattern.test(error.message)
    check(label, matched, matched ? undefined : `message was: ${error.message}`)
  }
}

rmSync(work, { recursive: true, force: true })

try {
  console.log('\ndoc links')
  const docs = join(work, 'docs')
  mkdirSync(join(docs, 'guide'), { recursive: true })
  writeFileSync(join(docs, 'index.md'), [
    '# index',
    '[guide](guide/start.md)',
    '[missing](guide/nope.md)',
    '[external](https://example.com/x)',
    '[anchor](#section)',
    '[absolute](/etc/passwd)',
  ].join('\n'))
  writeFileSync(join(docs, 'guide', 'start.md'), '# start\n[back](../index.md)\n')
  const brokenLinks = await runRules(work, [{ id: 'links', type: 'doc-links' }])
  check('a broken relative link fails', brokenLinks.checks[0].status === 'fail')
  check('the report names the file and the target', /docs\/index\.md → guide\/nope\.md/.test(brokenLinks.checks[0].message), brokenLinks.checks[0].message)
  check('external, anchor, and absolute links are skipped', !/example\.com|#section|\/etc\/passwd/.test(brokenLinks.checks[0].message), brokenLinks.checks[0].message)

  writeFileSync(join(docs, 'index.md'), '# index\n[guide](guide/start.md)\n')
  const goodLinks = await runRules(work, [{ id: 'links', type: 'doc-links' }])
  check('all links resolving passes', goodLinks.checks[0].status === 'pass', goodLinks.checks[0].message)
  check('the count is reported', /2 markdown file\(s\), 2 relative link\(s\)/.test(goodLinks.checks[0].message), goodLinks.checks[0].message)

  mkdirSync(join(work, 'tmp'), { recursive: true })
  writeFileSync(join(work, 'tmp', 'scratch.md'), '[dead](nowhere.md)')
  const skipped = await runRules(work, [{ id: 'links', type: 'doc-links' }])
  check('tmp/ is not part of the doc tree', skipped.checks[0].status === 'pass', skipped.checks[0].message)

  console.log('\nlocale parity')
  mkdirSync(join(work, 'locale'), { recursive: true })
  writeFileSync(join(work, 'locale', 'en.json'), JSON.stringify({ meta: { title: 'T', description: 'D' } }))
  writeFileSync(join(work, 'locale', 'zh.json'), JSON.stringify({ meta: { title: 'T' } }))
  const parity = await runRules(work, [{ id: 'locale', type: 'locale-parity' }])
  check('a missing key fails', parity.checks[0].status === 'fail')
  check('the missing key is named', /description/.test(parity.checks[0].message), parity.checks[0].message)
  writeFileSync(join(work, 'locale', 'zh.json'), JSON.stringify({ meta: { title: 'T', description: 'D' } }))
  const parityOk = await runRules(work, [{ id: 'locale', type: 'locale-parity' }])
  check('matching keys pass', parityOk.checks[0].status === 'pass', parityOk.checks[0].message)

  console.log('\nimport boundaries')
  const src = join(work, 'src')
  mkdirSync(join(src, 'domain'), { recursive: true })
  mkdirSync(join(src, 'application'), { recursive: true })
  mkdirSync(join(src, 'infrastructure'), { recursive: true })
  writeFileSync(join(src, 'domain', 'user.ts'), 'export const user = 1\n')
  writeFileSync(join(src, 'application', 'use.ts'), "import { user } from '../domain/user.js'\n")
  writeFileSync(join(src, 'infrastructure', 'db.ts'), "import { readFileSync } from 'node:fs'\nexport const db = readFileSync\n")
  const boundaryConfig = [{
    id: 'arch',
    type: 'import-boundary',
    root: 'src',
    layers: { domain: ['application', 'infrastructure'], application: ['infrastructure'], infrastructure: [] },
    builtins: { domain: ['fs', 'child_process'], application: ['fs'] },
    allowExternal: ['infrastructure'],
  }]
  const clean = await runRules(work, boundaryConfig)
  check('a correct layering passes', clean.checks[0].status === 'pass', clean.checks[0].message)

  writeFileSync(join(src, 'domain', 'bad.ts'), "import { db } from '../infrastructure/db.js'\nexport const bad = db\n")
  const outward = await runRules(work, boundaryConfig)
  check('an outward import fails', outward.checks[0].status === 'fail')
  check('the violation names the layers', /domain must not import infrastructure/.test(outward.checks[0].message), outward.checks[0].message)

  writeFileSync(join(src, 'domain', 'bad.ts'), "import { readFileSync } from 'node:fs'\nexport const bad = readFileSync\n")
  const builtin = await runRules(work, boundaryConfig)
  check('a host module in an inner layer fails', builtin.checks[0].status === 'fail', builtin.checks[0].message)

  writeFileSync(join(src, 'domain', 'bad.ts'), "import lodash from 'lodash'\nexport const bad = lodash\n")
  const external = await runRules(work, boundaryConfig)
  check('a package in an inner layer fails', external.checks[0].status === 'fail', external.checks[0].message)

  writeFileSync(join(src, 'domain', 'bad.ts'), 'export const ok = 1\n')
  console.log('\nno-console')
  writeFileSync(join(src, 'application', 'noisy.ts'), 'console.log("hi")\n')
  const noisy = await runRules(work, [{ id: 'console', type: 'no-console', root: 'src', layers: ['application'] }])
  check('console in a watched layer fails', noisy.checks[0].status === 'fail', noisy.checks[0].message)
  const scoped = await runRules(work, [{ id: 'console', type: 'no-console', root: 'src', layers: ['domain'] }])
  check('a layer outside the watch list is ignored', scoped.checks[0].status === 'pass', scoped.checks[0].message)

  console.log('\ncontract drift')
  const contractDir = join(work, 'contract')
  mkdirSync(join(contractDir, 'docs'), { recursive: true })
  mkdirSync(join(contractDir, 'tools'), { recursive: true })
  writeFileSync(join(contractDir, 'tools', 'gen.mjs'), [
    "import { readFileSync } from 'node:fs'",
    "const source = JSON.parse(readFileSync(new URL('./source.json', import.meta.url), 'utf8'))",
    "process.stdout.write(`# contract\\n${source.items.map(item => `- ${item}`).join('\\n')}\\n`)",
  ].join('\n'))
  writeFileSync(join(contractDir, 'tools', 'source.json'), JSON.stringify({ items: ['alpha', 'beta'] }))
  const contractRule = [{
    id: 'contract',
    type: 'contract-drift',
    file: 'docs/contract.md',
    generator: 'node tools/gen.mjs',
  }]

  const missing = await runRules(contractDir, contractRule)
  check('a missing contract fails', missing.checks[0].status === 'fail')
  check('it says how to produce one', /does not exist/.test(missing.checks[0].message), missing.checks[0].message)

  const updated = await runRules(contractDir, contractRule, {}, { update: true })
  check('update writes the file', updated.checks[0].status === 'pass', updated.checks[0].message)
  check('the generated content is right', readFileSync(join(contractDir, 'docs', 'contract.md'), 'utf8').includes('- alpha'))

  const inSync = await runRules(contractDir, contractRule)
  check('an in-sync contract passes', inSync.checks[0].status === 'pass', inSync.checks[0].message)

  writeFileSync(join(contractDir, 'tools', 'source.json'), JSON.stringify({ items: ['alpha', 'beta', 'gamma'] }))
  const drifted = await runRules(contractDir, contractRule)
  check('a changed source is drift', drifted.checks[0].status === 'fail')
  check('the first differing line is named', /first difference at line/.test(drifted.checks[0].message), drifted.checks[0].message)

  const repaired = await runRules(contractDir, contractRule, {}, { update: true })
  check('update repairs the drift', repaired.checks[0].status === 'pass' && readFileSync(join(contractDir, 'docs', 'contract.md'), 'utf8').includes('gamma'))

  writeFileSync(join(contractDir, 'tools', 'source.json'), JSON.stringify({ items: [] }))
  writeFileSync(join(contractDir, 'docs', 'contract.md'), '# contract\nstale\n')
  const crlf = await runRules(contractDir, contractRule, {}, { update: true })
  check('line endings do not count as drift', crlf.checks[0].status === 'pass')

  writeFileSync(join(contractDir, 'tools', 'gen-bad.mjs'), 'process.exit(3)')
  const brokenGenerator = await runRules(contractDir, [{
    id: 'contract-bad',
    type: 'contract-drift',
    file: 'docs/contract.md',
    generator: 'node tools/gen-bad.mjs',
  }])
  check('a failing generator fails the rule', brokenGenerator.checks[0].status === 'fail')
  check('the exit code is reported', /failed \(3\)/.test(brokenGenerator.checks[0].message), brokenGenerator.checks[0].message)

  console.log('\nsession message identity')
  const sessionRoot = join(work, 'session')
  mkdirSync(sessionRoot, { recursive: true })
  const sessionRule = [{ id: 'session', type: 'session-message-identity', root: '.' }]

  // 反例先红：字面量直接交给会话，写的时候不报，加载时整段历史打不开。
  writeFileSync(join(sessionRoot, 'bad-literal.js'), [
    'export function remind(agent, text) {',
    "  agent.followup({ role: 'user', content: [{ type: 'text', text }] })",
    '}',
  ].join('\n'))
  const badLiteral = await runRules(sessionRoot, sessionRule)
  check('a message literal without an id fails', badLiteral.checks[0].status === 'fail', badLiteral.checks[0].message)
  check('the finding names the file and line', /bad-literal\.js:2/.test(badLiteral.checks[0].message), badLiteral.checks[0].message)
  check('the finding explains the load-time failure', /lacks an identified message/.test(badLiteral.checks[0].message), badLiteral.checks[0].message)

  // 正例：交给构造器补 id。
  writeFileSync(join(sessionRoot, 'bad-literal.js'), [
    "import { createUserMessage } from '@deepseek-ai/dsh-session'",
    'export function remind(agent, text) {',
    "  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'goal' } }))",
    '}',
  ].join('\n'))
  const goodLiteral = await runRules(sessionRoot, sessionRule)
  check('a message built by the identifying constructor passes', goodLiteral.checks[0].status === 'pass', goodLiteral.checks[0].message)

  // 反例：事件 append 的载荷不是构造器。
  writeFileSync(join(sessionRoot, 'bad-event.js'), [
    'export function record(log, payload) {',
    "  log.append('user/message', payload)",
    '}',
  ].join('\n'))
  const badEvent = await runRules(sessionRoot, sessionRule)
  check('an event appended from a bare payload fails', badEvent.checks[0].status === 'fail', badEvent.checks[0].message)

  writeFileSync(join(sessionRoot, 'bad-event.js'), [
    "import { createUserMessage } from '@deepseek-ai/dsh-session'",
    'export function record(log, text) {',
    "  log.append('user/message', createUserMessage({ content: [{ type: 'text', text }] }))",
    '}',
  ].join('\n'))
  const goodEvent = await runRules(sessionRoot, sessionRule)
  check('an event appended from the constructor passes', goodEvent.checks[0].status === 'pass', goodEvent.checks[0].message)

  // 文档里写出这个形状不该算：注释和字符串先被遮掉。
  writeFileSync(join(sessionRoot, 'doc-only.js'), [
    '/** A message looks like `{ role: \'user\', content: [] }`. */',
    "export const NOTE = \"{ role: 'user', content: [] }\"",
    'export const ok = 1',
  ].join('\n'))
  const docOnly = await runRules(sessionRoot, sessionRule)
  check('a shape spelled out in a comment or string is not a finding', docOnly.checks[0].status === 'pass', docOnly.checks[0].message)

  // 同一个判断在 bundle-check 里也要成立，否则 check 工具永远 pass。
  writeFileSync(join(sessionRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }))
  writeFileSync(join(sessionRoot, 'index.js'), [
    'export function remind(agent, text) {',
    "  agent.followup({ role: 'user', content: [{ type: 'text', text }] })",
    '}',
  ].join('\n'))
  const bundleBad = (await inspectBundle(sessionRoot)).checks.find(item => item.id === 'session:message-identity')
  check('the bundle check reports a bad literal too', bundleBad.status === 'warn', bundleBad.message)
  check('the bundle check names the file and line', /index\.js:2/.test(bundleBad.message), bundleBad.message)

  writeFileSync(join(sessionRoot, 'index.js'), [
    "import { createUserMessage } from '@deepseek-ai/dsh-session'",
    'export function remind(agent, text) {',
    "  agent.followup(createUserMessage({ content: [{ type: 'text', text }] }))",
    '}',
  ].join('\n'))
  const bundleGood = (await inspectBundle(sessionRoot)).checks.find(item => item.id === 'session:message-identity')
  check('the bundle check passes a built message', bundleGood.status === 'pass', bundleGood.message)

  console.log('\npatch mount scope')
  const scopeRoot = join(work, 'scope')
  mkdirSync(scopeRoot, { recursive: true })
  writeFileSync(join(scopeRoot, 'package.json'), JSON.stringify({
    name: '@scope/x',
    version: '1.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(scopeRoot, 'index.js'), 'export function apply(ctx) {}\n')
  const scopeOf = async () => (await inspectBundle(scopeRoot)).checks.find(item => item.id === 'patch-scope')
  // 反例先红：Host 级行没有 id，它不管预设、每个会话都加载。
  writeFileSync(join(scopeRoot, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: x-host',
    "      name: '@scope/x'",
  ].join('\n'))
  const hostLevel = await scopeOf()
  check('a Host-level row is flagged', hostLevel.status === 'warn', hostLevel.message)
  check('the finding names the row', /x-host/.test(hostLevel.message), hostLevel.message)
  // 正例：工具行放进预设内部，就是预设作用域。
  writeFileSync(join(scopeRoot, 'cordis.patch.yml'), [
    '- id: preset-x',
    "  name: '@deepseek-ai/dsh-agent-preset'",
    '  config:',
    '    plugins:',
    '      - id: x-tools',
    "        name: '@scope/x/tools'",
    '      - id: plain',
    "        name: '@scope/plain'",
  ].join('\n'))
  const presetScoped = await scopeOf()
  check('rows inside a preset are not Host level', presetScoped.status === 'pass', presetScoped.message)
  // 回归：同一个预设写成 `- insert:` 时，它的子项在 4 格缩进上。旧判定把
  // "缩进 <= 4" 当成「离开了 insert 块」，于是把预设本身报成 Host 行——
  // 同一个 bundle 只因为少缩进两个空格就红。两种写法必须得到同一个结论。
  writeFileSync(join(scopeRoot, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: preset-x',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: x',
    '        plugins:',
    '          - id: x-tools',
    "            name: '@scope/x/tools'",
  ].join('\n'))
  const insertedPreset = await scopeOf()
  check('a preset inserted at indent 4 is not Host level', insertedPreset.status === 'pass', insertedPreset.message)
  // 反例：`- insert:` 下真的插了一个非预设行，那才是 Host 级。
  writeFileSync(join(scopeRoot, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: x-host',
    "      name: '@scope/x'",
  ].join('\n'))
  const insertedHost = await scopeOf()
  check('a non-preset row inserted at indent 4 is Host level', insertedHost.status === 'warn', insertedHost.message)
  // 注释里的示例不该让人误报。
  writeFileSync(join(scopeRoot, 'cordis.patch.yml'), [
    '# - insert:',
    '#     - id: example',
    '- id: preset-x',
    "  name: '@deepseek-ai/dsh-agent-preset'",
  ].join('\n'))
  const commented = await scopeOf()
  check('a commented-out Host row is not a finding', commented.status === 'pass', commented.message)
  // 结论不能取决于缩进宽度。同一个 bundle 写成 `- insert:`（子项 4 格）还是
  // `  - insert:`（子项 6 格），是同一条配置；只要有一边判错，就是把空格当语义。
  // 这一条守住整条不变量：预设恒 pass、非预设 Host 行恒 warn，与缩进无关。
  const emit = (indent, kind) => {
    const pad = ' '.repeat(indent)
    const inner = ' '.repeat(indent + 2)
    const deep = ' '.repeat(indent + 4)
    // `name:` is a field OF the row, so it sits one level under `- id:`.
    const lines = [`${pad}- insert:`, `${inner}- id: ${kind === 'preset' ? 'preset-x' : 'x-host'}`, `${inner}  name: ${kind === 'preset' ? "'@deepseek-ai/dsh-agent-preset'" : "'@scope/x'"}`]
    if (kind === 'preset') lines.push(`${inner}  config:`, `${deep}  id: x`, `${deep}  plugins:`, `${deep}    - id: x-tools`, `${deep}      name: '@scope/x/tools'`)
    return lines.join('\n')
  }
  for (const indent of [0, 2, 4]) {
    writeFileSync(join(scopeRoot, 'cordis.patch.yml'), emit(indent, 'preset'))
    const preset = await scopeOf()
    check(`a preset inserted at indent ${indent} is not Host level`, preset.status === 'pass', preset.message)
    writeFileSync(join(scopeRoot, 'cordis.patch.yml'), emit(indent, 'host'))
    const host = await scopeOf()
    check(`a non-preset row inserted at indent ${indent} is Host level`, host.status === 'warn', host.message)
  }

  console.log('\nundeclared inject')
  const injectRoot = join(work, 'inject')
  mkdirSync(injectRoot, { recursive: true })
  const injectRule = [{ id: 'inject', type: 'undeclared-inject', root: '.' }]
  // 反例先红：访问了 ctx.tools 却没写 inject。
  writeFileSync(join(injectRoot, 'missing.js'), [
    'export function apply(ctx) {',
    "  ctx.tools.register({ name: 'x' })",
    '}',
  ].join('\n'))
  const missingInject = await runRules(injectRoot, injectRule)
  check('accessing a service without declaring it fails', missingInject.checks[0].status === 'fail', missingInject.checks[0].message)
  check('the finding names the service', /ctx\.tools/.test(missingInject.checks[0].message), missingInject.checks[0].message)
  // 正例：声明了就过。
  writeFileSync(join(injectRoot, 'missing.js'), [
    "export const inject = ['tools']",
    'export function apply(ctx) {',
    "  ctx.tools.register({ name: 'x' })",
    '}',
  ].join('\n'))
  const declaredInject = await runRules(injectRoot, injectRule)
  check('a declared service passes', declaredInject.checks[0].status === 'pass', declaredInject.checks[0].message)
  // ctx 动词不算服务。
  writeFileSync(join(injectRoot, 'missing.js'), [
    'export function apply(ctx) {',
    "  ctx.effect(() => {})",
    "  ctx.on('agent/created', () => {})",
    '}',
  ].join('\n'))
  const verbsOnly = await runRules(injectRoot, injectRule)
  check('ctx verbs are not services', verbsOnly.checks[0].status === 'pass', verbsOnly.checks[0].message)

  console.log('\nbare-name dependency')
  const depRoot = join(work, 'deps')
  mkdirSync(depRoot, { recursive: true })
  writeFileSync(join(depRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } }))
  const depRule = [{ id: 'dep', type: 'bare-name-dependency', root: '.' }]
  writeFileSync(join(depRoot, 'index.js'), "import { Context } from 'cordis'\nexport const x = Context\n")
  const bareImport = await runRules(depRoot, depRule)
  check('a bare framework import fails', bareImport.checks[0].status === 'fail', bareImport.checks[0].message)
  check('the finding names the specifier', /"cordis"/.test(bareImport.checks[0].message), bareImport.checks[0].message)
  writeFileSync(join(depRoot, 'index.js'), "import { Context } from '@deepseek-ai/cordis'\nimport leftPad from 'left-pad'\nimport { readFile } from 'node:fs/promises'\nexport const x = [Context, leftPad, readFile]\n")
  const goodImport = await runRules(depRoot, depRule)
  check('scoped, declared, and builtin imports pass', goodImport.checks[0].status === 'pass', goodImport.checks[0].message)

  // A comment must not be read as code. The specifier regex bridged across
  // newlines, so an ordinary `export function` whose body mentions the word
  // "from" fused with a quoted string further down into a dependency nobody
  // wrote — measured on lib/market.js itself, whose comment naming a git
  // command was reported as importing it.
  writeFileSync(join(depRoot, 'index.js'), [
    'export function readRemote(directory) {',
    '  const findings = []',
    '  // The value comes from `git remote get-url origin`',
    '  return findings',
    '}',
    '',
  ].join('\n'))
  const commentOnly = await runRules(depRoot, depRule)
  check('a quoted string in a comment is not an import', commentOnly.checks[0].status === 'pass', commentOnly.checks[0].message)

  // A line comment must be hidden too, and a real import on the next line must
  // still be seen — stripping comments must not swallow code.
  writeFileSync(join(depRoot, 'index.js'), "// see 'not/a/dependency'\nimport z from 'schemastery'\nexport const x = z\n")
  const afterComment = await runRules(depRoot, depRule)
  check('a bare import after a line comment is still caught', afterComment.checks[0].status === 'fail', afterComment.checks[0].message)
  check('the finding names the real specifier', /"schemastery"/.test(afterComment.checks[0].message), afterComment.checks[0].message)
  check('a quoted comment is not reported as an import', !/not\/a\/dependency/.test(afterComment.checks[0].message), afterComment.checks[0].message)

  // A relative import written across lines is still one specifier.
  writeFileSync(join(depRoot, 'index.js'), "import {\n  a,\n} from './local.js'\nexport const x = a\n")
  const multilineRelative = await runRules(depRoot, depRule)
  check('a multi-line relative import is recognised as relative', multilineRelative.checks[0].status === 'pass', multilineRelative.checks[0].message)

  console.log('\nmanifest shape')
  const manifestRoot = join(work, 'manifest')
  mkdirSync(manifestRoot, { recursive: true })
  const manifestRule = [{ id: 'manifest', type: 'manifest-shape', manifest: 'package.json' }]
  writeFileSync(join(manifestRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dsh: { bundle: { patch: ['./a.yml', './b.yml'] } } }))
  const arrayPatch = await runRules(manifestRoot, manifestRule)
  check('an array bundle.patch fails', arrayPatch.checks[0].status === 'fail', arrayPatch.checks[0].message)
  writeFileSync(join(manifestRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dsh: { client: {} } }))
  const missingClient = await runRules(manifestRoot, manifestRule)
  check('dsh.client without exports["./client"] fails', missingClient.checks[0].status === 'fail', missingClient.checks[0].message)
  writeFileSync(join(manifestRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dsh: { plugn: {} } }))
  const unknownKey = await runRules(manifestRoot, manifestRule)
  check('an unknown dsh field fails', unknownKey.checks[0].status === 'fail', unknownKey.checks[0].message)
  writeFileSync(join(manifestRoot, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(manifestRoot, 'cordis.patch.yml'), '- insert: []\n')
  const goodManifest = await runRules(manifestRoot, manifestRule)
  check('a well formed dsh manifest passes', goodManifest.checks[0].status === 'pass', goodManifest.checks[0].message)

  console.log('\ncustom session event')
  const eventRoot = join(work, 'events')
  mkdirSync(eventRoot, { recursive: true })
  const eventRule = [{ id: 'event', type: 'custom-session-event', root: '.' }]
  writeFileSync(join(eventRoot, 'index.js'), 'export function record(session) {\n  session.append(\'my-plugin/thing\', { detail: 1 })\n}\n')
  const undeclaredEvent = await runRules(eventRoot, eventRule)
  check('appending an undeclared event type fails', undeclaredEvent.checks[0].status === 'fail', undeclaredEvent.checks[0].message)
  check('the finding names the type', /my-plugin\/thing/.test(undeclaredEvent.checks[0].message), undeclaredEvent.checks[0].message)
  writeFileSync(join(eventRoot, 'types.ts'), "declare module '@deepseek-ai/dsh-session/types' {\n  interface SessionEventMap {\n    'my-plugin/thing': { type: 'my-plugin/thing'; detail: number }\n  }\n}\n")
  const declaredEvent = await runRules(eventRoot, eventRule)
  check('a declared event type passes', declaredEvent.checks[0].status === 'pass', declaredEvent.checks[0].message)

  console.log('\nerror cards')
  const cardRoot = join(work, 'cards')
  mkdirSync(join(cardRoot, 'errors'), { recursive: true })
  const cardRule = [{ id: 'cards', type: 'errors-card' }]
  const fullCard = (overrides = []) => [
    '---',
    'id: demo-error',
    'name: 示例错误',
    'title: 一个用来测试卡片的错误',
    'cause: 写错了一处',
    'matches:',
    '  - "demo error text"',
    'location: 插件入口',
    'consequence: 插件起不来',
    'fix: 改回来',
    'severity: broken',
    'check: manifest-shape',
    '---',
    '',
    '# 正文',
    '',
    '细节在这里。',
    ...overrides,
  ].join('\n')

  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard())
  const goodCard = await runRules(cardRoot, cardRule)
  check('a complete card passes', goodCard.checks[0].status === 'pass', goodCard.checks[0].message)

  // The card is what makes an entry scannable; a card missing a field is not a card.
  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard().replace('  - "demo error text"\n', ''))
  const noMatches = await runRules(cardRoot, cardRule)
  check('a card without matches fails', noMatches.checks[0].status === 'fail', noMatches.checks[0].message)
  check('the finding names the missing field', /matches/.test(noMatches.checks[0].message), noMatches.checks[0].message)

  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard().replace('severity: broken', 'severity: who-knows'))
  const badSeverity = await runRules(cardRoot, cardRule)
  check('an unknown severity fails', badSeverity.checks[0].status === 'fail', badSeverity.checks[0].message)

  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard().replace('check: manifest-shape', 'check: no-such-rule'))
  const badCheck = await runRules(cardRoot, cardRule)
  check('a card pointing at a rule that does not exist fails', badCheck.checks[0].status === 'fail', badCheck.checks[0].message)

  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard().replace('id: demo-error', 'id: other-name'))
  const badId = await runRules(cardRoot, cardRule)
  check('an id that does not match the filename fails', badId.checks[0].status === 'fail', badId.checks[0].message)

  writeFileSync(join(cardRoot, 'errors', 'README.md'), '# 目录说明\n')
  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard())

  // `errors/` is a directory people organise. A subdirectory whose name happens
  // to end in .md is not a card, and must not take the whole check down with
  // EISDIR — one stray folder would hide every real card behind a raw fs error.
  mkdirSync(join(cardRoot, 'errors', 'archive.md'), { recursive: true })
  const withDir = await runRules(cardRoot, cardRule)
  check('a directory named *.md is not read as a card', withDir.checks[0].status === 'pass', withDir.checks[0].message)
  rmSync(join(cardRoot, 'errors', 'archive.md'), { recursive: true, force: true })

  console.log('\nwalk')
  // A symlinked directory reports neither isFile() nor isDirectory(), so a walk
  // that only asks "is it a directory?" hands back the link itself as if it were
  // a file. Every rule that walks the tree then reads or regexes a path that is
  // not a file.
  const walkRoot = join(work, 'walk')
  mkdirSync(join(walkRoot, 'src'), { recursive: true })
  writeFileSync(join(walkRoot, 'src', 'real.js'), 'export const a = 1\n')
  const outside = join(work, 'outside-walk-target')
  mkdirSync(outside, { recursive: true })
  try {
    symlinkSync(outside, join(walkRoot, 'linked'), 'junction')
    const walked = await walk(walkRoot)
    check('a symlinked directory is not reported as a file', !walked.includes('linked'), JSON.stringify(walked))
    check('real files are still listed', walked.includes('src/real.js'), JSON.stringify(walked))
  } catch (error) {
    // Symlink creation needs a privilege the environment may not grant; the
    // assertion cannot run, and saying so beats a silent skip.
    console.log(`  skip symlink walk case: ${error.code ?? error.message}`)
  }
  const withReadme = await runRules(cardRoot, cardRule)
  check('README.md is documentation, not a card', withReadme.checks[0].status === 'pass', withReadme.checks[0].message)

  // A description cannot be searched for; matches has to quote the message.
  writeFileSync(join(cardRoot, 'errors', 'demo-error.md'), fullCard().replace('  - "demo error text"\n', '  - "插件起不来"\n'))
  const described = await runRules(cardRoot, cardRule)
  check('a matches entry written as a description fails', described.checks[0].status === 'fail', described.checks[0].message)
  check('the finding asks for the real message', /quote the message/.test(described.checks[0].message), described.checks[0].message)

  console.log('\ntemplate variants')
  const tplRoot = join(work, 'templates')
  mkdirSync(join(tplRoot, 'bundle'), { recursive: true })
  const writeRecipe = (files) => writeFileSync(
    join(tplRoot, 'bundle', 'recipe.json'),
    JSON.stringify({ name: 'bundle', variables: [{ name: 'rowId' }, { name: 'title' }], files }),
  )
  const tplRule = [{ id: 'tpl', type: 'template-variants', directory: 'templates/bundle' }]
  const fullTpl = "export const name = '{{rowId}}'\nexport const inject = ['tools']\nexport function apply(ctx) {\n  ctx.effect(() => ctx.tools.register({}))\n}\n"
  const hello = "export const name = '{{rowId}}'\nexport function apply(ctx) {\n  void ctx\n}\n"

  writeRecipe([
    { from: 'index.tpl', to: 'index.js', when: 'withTool' },
    { from: 'index.min.tpl', to: 'index.js', when: '!withTool' },
  ])
  writeFileSync(join(tplRoot, 'bundle', 'index.tpl'), fullTpl)
  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), hello)
  const goodTpl = await runRules(work, tplRule)
  check('variants of one destination that agree pass', goodTpl.checks[0].status === 'pass', goodTpl.checks[0].message)

  // The hello variant drifting away from the real one is the whole point of this rule.
  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), "export const name = '{{rowId}}-hello'\nexport function apply(ctx) {\n  void ctx\n}\n")
  const driftedTpl = await runRules(work, tplRule)
  check('a variant with a different plugin name fails', driftedTpl.checks[0].status === 'fail', driftedTpl.checks[0].message)
  check('the finding names both templates', /index\.min\.tpl/.test(driftedTpl.checks[0].message), driftedTpl.checks[0].message)

  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), hello)
  writeFileSync(join(tplRoot, 'bundle', 'orphan.tpl'), hello)
  const orphan = await runRules(work, tplRule)
  check('a template the recipe never uses fails', orphan.checks[0].status === 'fail', orphan.checks[0].message)
  check('the finding names the orphan', /orphan\.tpl/.test(orphan.checks[0].message), orphan.checks[0].message)
  rmSync(join(tplRoot, 'bundle', 'orphan.tpl'))

  // Declaring a service you never use leaves the plugin waiting forever.
  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), "export const name = '{{rowId}}'\nexport const inject = ['tools']\nexport function apply(ctx) {\n  void ctx\n}\n")
  const idleInject = await runRules(work, tplRule)
  check('declaring a service the template never touches fails', idleInject.checks[0].status === 'fail', idleInject.checks[0].message)
  check('the finding explains the wait', /wait/i.test(idleInject.checks[0].message), idleInject.checks[0].message)

  // Touching a service without declaring it is refused by the context Proxy.
  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), "export const name = '{{rowId}}'\nexport function apply(ctx) {\n  ctx.tools.register({})\n}\n")
  const missingInjectTpl = await runRules(work, tplRule)
  check('touching a service without declaring it fails', missingInjectTpl.checks[0].status === 'fail', missingInject.checks[0].message)

  writeFileSync(join(tplRoot, 'bundle', 'index.min.tpl'), hello)
  writeRecipe([{ from: 'index.tpl', to: 'index.js' }])
  writeFileSync(join(tplRoot, 'bundle', 'index.tpl'), "export const name = '{{rowId}}'\nexport function apply(ctx) {\n  void ctx\n}\n")
  const undeclaredPlaceholder = await runRules(work, tplRule)
  check('an undeclared placeholder fails', undeclaredPlaceholder.checks[0].status === 'fail', undeclaredPlaceholder.checks[0].message)

  console.log('\nrelease pipeline')
  const releaseRoot = join(work, 'release')
  mkdirSync(join(releaseRoot, '.github', 'workflows'), { recursive: true })
  const releaseRule = [{ id: 'release', type: 'release-pipeline', workflow: '.github/workflows/release.yml' }]
  const workflow = (overrides = {}) => {
    const parts = {
      trigger: "on:\n  push:\n    tags: ['v*']\n",
      permissions: 'permissions:\n  contents: write\n  id-token: write\n',
      concurrency: 'concurrency:\n  group: release\n  cancel-in-progress: false\n',
      tagCheck: '      - name: The tag must match package.json\n        run: |\n          tag="${GITHUB_REF_NAME#v}"\n          node -p "require(\'./package.json\').version"\n',
      publish: '      - name: Publish\n        run: npm publish --provenance\n',
      release: '      - name: Release\n        run: gh release create "$GITHUB_REF_NAME" x.tgz\n',
      ...overrides,
    }
    return `name: Release\n${parts.trigger}\n${parts.permissions}\n${parts.concurrency}\njobs:\n  release:\n    steps:\n${parts.tagCheck}${parts.publish}${parts.release}`
  }

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow())
  const goodPipeline = await runRules(releaseRoot, releaseRule)
  check('a tag-driven pipeline passes', goodPipeline.checks[0].status === 'pass', goodPipeline.checks[0].message)

  // The whole point: a release that only happens when someone remembers to run
  // the command is not a pipeline.
  rmSync(join(releaseRoot, '.github', 'workflows', 'release.yml'))
  const noWorkflow = await runRules(releaseRoot, releaseRule)
  check('a missing workflow fails', noWorkflow.checks[0].status === 'fail', noWorkflow.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ trigger: 'on:\n  workflow_dispatch:\n' }))
  const wrongTrigger = await runRules(releaseRoot, releaseRule)
  check('a workflow not triggered by a tag fails', wrongTrigger.checks[0].status === 'fail', wrongTrigger.checks[0].message)
  check('the finding says the trigger is wrong', /v\* tag/.test(wrongTrigger.checks[0].message), wrongTrigger.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ tagCheck: '' }))
  const noTagCheck = await runRules(releaseRoot, releaseRule)
  check('a workflow that never reconciles tag and version fails', noTagCheck.checks[0].status === 'fail', noTagCheck.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ publish: '' }))
  const noPublish = await runRules(releaseRoot, releaseRule)
  check('a workflow that publishes nothing fails', noPublish.checks[0].status === 'fail', noPublish.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ release: '' }))
  const noRelease = await runRules(releaseRoot, releaseRule)
  check('a workflow that creates no GitHub Release fails', noRelease.checks[0].status === 'fail', noRelease.checks[0].message)

  // Two tags pushed together race on the latest dist-tag; only the concurrency
  // group serialises them.
  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ concurrency: '' }))
  const noConcurrency = await runRules(releaseRoot, releaseRule)
  check('a workflow without a concurrency group fails', noConcurrency.checks[0].status === 'fail', noConcurrency.checks[0].message)
  check('the finding names the race', /race/.test(noConcurrency.checks[0].message), noConcurrency.checks[0].message)

  // A stored token is allowed; requiring it is not. A step gated on the secret
      // silently stops publishing when the secret is absent.
  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({
    publish: '      - name: Publish\n        if: env.NPM_TOKEN != \'\'\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n        run: npm publish --provenance\n',
  }))
  const gatedToken = await runRules(releaseRoot, releaseRule)
  check('a publish step gated on a stored token fails', gatedToken.checks[0].status === 'fail', gatedToken.checks[0].message)
  check('the finding says a missing secret would skip publishing', /silently stops publishing/.test(gatedToken.checks[0].message), gatedToken.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({
    publish: '      - name: Publish\n        env:\n          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}\n        run: |\n          if [ -n "$NPM_TOKEN" ]; then export NODE_AUTH_TOKEN="$NPM_TOKEN"; fi\n          npm publish --provenance\n',
  }))
  const tokenThenOidc = await runRules(releaseRoot, releaseRule)
  check('a token used as a preference with an OIDC fallback passes', tokenThenOidc.checks[0].status === 'pass', tokenThenOidc.checks[0].message)

  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({ permissions: 'permissions:\n  contents: write\n' }))
  const noOidc = await runRules(releaseRoot, releaseRule)
  check('a workflow without id-token: write fails', noOidc.checks[0].status === 'fail', noOidc.checks[0].message)

  // `npm publish | tee log` reports tee's status: a failed publish looks like a
  // success, and the run goes on to create a release nobody can install.
  writeFileSync(join(releaseRoot, '.github', 'workflows', 'release.yml'), workflow({
    publish: '      - name: Publish\n        run: npm publish --provenance 2>&1 | tee /tmp/publish.log\n',
  }))
  const pipedPublish = await runRules(releaseRoot, releaseRule)
  check('a publish piped into another command fails', pipedPublish.checks[0].status === 'fail', pipedPublish.checks[0].message)
  check('the finding explains the lost exit status', /exit status is lost/.test(pipedPublish.checks[0].message), pipedPublish.checks[0].message)

  console.log('\nmodule shape')
  const shapeRoot = join(work, 'shape')
  const shapeRule = [{ id: 'shape', type: 'module-shape', entry: 'tools/index.js' }]
  mkdirSync(join(shapeRoot, 'tools'), { recursive: true })

  // A single-file module that both declares and registers — the shape the
  // generator produces, and the one an already-running host re-reads safely.
  writeFileSync(join(shapeRoot, 'tools', 'index.js'), [
    "/** Registers everything in one module. */",
    "export const name = 'one'",
    "export function apply(ctx) { ctx.effect(() => ctx.tools.register({})) }",
    "",
  ].join('\n'))
  const single = await runRules(shapeRoot, shapeRule)
  check('a single-module entry passes', single.checks[0].status === 'pass', single.checks[0].message)

  // The shape that broke: the entry became a barrel that only imports and
  // re-exports, so a running host keeps the old binding set and the tools vanish.
  writeFileSync(join(shapeRoot, 'tools', 'index.js'), [
    "import { adoptTool } from './adopt.js'",
    "import { pluginCheck } from './check.js'",
    'export { adoptTool, pluginCheck }',
    '',
  ].join('\n'))
  const barrel = await runRules(shapeRoot, shapeRule)
  check('a barrel-only entry fails', barrel.checks[0].status === 'fail', barrel.checks[0].message)
  check('the finding names the restart requirement', /restart/i.test(barrel.checks[0].message), barrel.checks[0].message)
  check('the finding explains why the running host cannot follow', /node_modules|already running|HMR/i.test(barrel.checks[0].message), barrel.checks[0].message)

  // 反例的另一半：一个「自己声明了绑定、只是用 export { } 导出」的模块不是桶。
  // 判定如果只认 `export const/function/class` 这种写法，就会把先声明后导出的
  // 普通模块全判成桶——而它照样会在原地注册，重启与否都不影响。
  for (const [label, source] of Object.entries({
    'a local const exported through braces': ["import { a } from './a.js'", 'const tools = [a]', 'export { tools }'],
    'a non-exported declaration exported through braces': ["import { a } from './a.js'", 'function helper() { return a }', 'export { helper }'],
    'a class exported through braces': ["import { a } from './a.js'", 'class Registry { }', 'export { Registry }'],
  })) {
    writeFileSync(join(shapeRoot, 'tools', 'index.js'), source.join('\n') + '\n')
    const own = await runRules(shapeRoot, shapeRule)
    check(`${label} is not a barrel`, own.checks[0].status === 'pass', own.checks[0].message)
  }

  // 多行 export 花括号同样是纯转发，不能因为写成了几行就漏判。
  writeFileSync(join(shapeRoot, 'tools', 'index.js'), [
    "import { a } from './a.js'",
    'export {',
    '  a,',
    '}',
    '',
  ].join('\n'))
  const multiLine = await runRules(shapeRoot, shapeRule)
  check('a multi-line re-export is still a barrel', multiLine.checks[0].status === 'fail', multiLine.checks[0].message)

  // 注释里出现的 import / export 不算数：规则读的是代码，不是文档。
  writeFileSync(join(shapeRoot, 'tools', 'index.js'), [
    '/**',
    ' * This module imports { adoptTool } from ./adopt.js and re-exports it.',
    ' */',
    "export const name = 'one'",
    '',
  ].join('\n'))
  const commentedShape = await runRules(shapeRoot, shapeRule)
  check('import words in a comment do not make a barrel', commentedShape.checks[0].status === 'pass', commentedShape.checks[0].message)

  // An optional rule: a project that has not split its entry yet should not be
  // nagged, so `when` stays false and the rule is skipped entirely.
  writeFileSync(join(shapeRoot, 'tools', 'index.js'), "export const name = 'one'\n")
  const optional = await runRules(shapeRoot, [{ id: 'shape', type: 'module-shape', entry: 'tools/index.js', required: false }])
  check('a missing entry is skipped when the rule is optional', optional.checks[0].status === 'pass', optional.checks[0].message)

  const absent = await runRules(shapeRoot, [{ id: 'shape', type: 'module-shape', entry: 'tools/nope.js' }])
  check('a missing entry fails when the rule is required', absent.checks[0].status === 'fail', absent.checks[0].message)

  console.log('\nchecks file')
  await expectError('a missing checks file is an error', () => loadChecks(work), /no checks file/)
  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: [{ id: 'entry', type: 'file-exists', path: 'package.json' }] }))
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }))
  const loaded = await loadChecks(work)
  check('the conventional name is found', loaded.path.endsWith('checks.json'))
  const run = await runProjectChecks(work)
  check('the declared rule runs', run.checks[0].status === 'pass', JSON.stringify(run.checks))
  check('the run reports how many rules ran', run.ran === 1 && run.declared === 1)

  const filtered = await runProjectChecks(work, { only: ['other'] })
  check('--only filters', filtered.ran === 0)

  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: [] }))
  await expectError('an empty rules array is an error', () => loadChecks(work), /non-empty "rules"/)
  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: [{ id: 'x' }] }))
  await expectError('a rule without a type is an error', () => loadChecks(work), /needs a "type"/)

  // A hand-written checks.json is where a stray comma or a half-deleted block
  // lands. Every one of these must name the rule and the file, not surface a
  // raw "Cannot read properties of null" that tells the reader nothing.
  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: [null] }))
  await expectError('a null rule is reported, not a TypeError', () => loadChecks(work), /rule 1 is not an object/)
  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: ['doc-links'] }))
  await expectError('a rule written as a bare string is reported', () => loadChecks(work), /not an object|needs a "type"/)
  // A misspelled type is a config mistake: say which type is unknown and list the
  // known ones, instead of failing later with a message the reader cannot act on.
  writeFileSync(join(work, 'checks.json'), JSON.stringify({ version: 1, rules: [{ id: 'x', type: 'doc-link' }] }))
  await expectError('an unknown rule type is refused when the file loads', () => loadChecks(work), /unknown rule type .*doc-link/)

  console.log('\nthis repository')
  const own = await runProjectChecks(repo)
  check('this repository passes its own checks', own.ok === true, JSON.stringify(own.checks.filter(item => item.status !== 'pass')))
  check('the documentation tree was actually walked', /markdown file/.test(own.checks.find(item => item.id === 'docs:links')?.message ?? ''), JSON.stringify(own.checks))

  // The fix-error skill is only useful if the cards it indexes are complete and
  // the script it tells you to run actually ships with the package.
  const skillsDir = join(repo, 'skills')
  const skillNames = readdirSync(skillsDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  check('the fix-error skill exists', skillNames.includes('dsh-plugin-fix-error'), skillNames.join(', '))
  const skillProblems = skillNames.filter((name) => {
    let text
    try {
      text = readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8')
    } catch {
      return true
    }
    if (!text.startsWith('---\n')) return true
    if (!new RegExp(`^name: ${name}$`, 'm').test(text)) return true
    const description = /^description:\s*(.+)$/m.exec(text)?.[1] ?? ''
    return description.replace(/^["']|["']$/g, '').length < 20
  })
  check('every bundled skill has a valid frontmatter', skillProblems.length === 0, skillProblems.join(', '))

  // `placeholder-free` reads every generated file, and a bundle that restates a
  // shipped preset carries DSH's own `{{model}}` persona token. `allow` permits
  // that one token without weakening the rule for anything else; `exclude` skips
  // a file wholesale.
  console.log('\nplaceholder-free and DSH runtime tokens')
  const tokenRoot = join(work, 'tokens')
  mkdirSync(tokenRoot, { recursive: true })
  writeFileSync(join(tokenRoot, 'patch.yml'), 'config:\n  prefix: You are a {{model}} model.\n')
  writeFileSync(join(tokenRoot, 'broken.md'), 'leftover {{oops}}\n')
  const plain = await runRules(tokenRoot, [{ id: 'ph', type: 'placeholder-free' }])
  check('the shipped token fails without an allowance', plain.checks[0].status === 'fail', plain.checks[0].message)
  const allowed = await runRules(tokenRoot, [{ id: 'ph', type: 'placeholder-free', allow: ['model'] }])
  check('an allowance does not hide other leftovers',
    allowed.checks[0].status === 'fail' && /oops/.test(allowed.checks[0].message) && !/model/.test(allowed.checks[0].message),
    allowed.checks[0].message)
  rmSync(join(tokenRoot, 'broken.md'))
  const onlyAllowed = await runRules(tokenRoot, [{ id: 'ph', type: 'placeholder-free', allow: ['model'] }])
  check('with only the allowed token it passes', onlyAllowed.checks[0].status === 'pass', onlyAllowed.checks[0].message)
  const excluded = await runRules(tokenRoot, [{ id: 'ph', type: 'placeholder-free', exclude: ['patch.yml'] }])
  check('exclude skips a file wholesale', excluded.checks[0].status === 'pass', excluded.checks[0].message)

  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  check('the card lister ships with the package', (manifest.files ?? []).includes('scripts/list-errors.mjs'), JSON.stringify(manifest.files))
  check('the cards ship with the package', (manifest.files ?? []).includes('errors'), JSON.stringify(manifest.files))

  // Two audiences, two documents: README says what this is and how to use it,
  // AGENTS says how to work on it. Leaking one into the other is how a README
  // turns into a build guide nobody who installed the plugin wants.
  const readme = readFileSync(join(repo, 'README.md'), 'utf8')
  check('the README carries no dev-only regression commands', !/scripts\/try-/.test(readme), (readme.match(/scripts\/try-[a-z]+\.mjs/g) ?? []).join(', '))
  const agents = readFileSync(join(repo, 'AGENTS.md'), 'utf8')
  check('AGENTS.md carries the development commands', /scripts\/try-checks\.mjs/.test(agents) && /check-project\.mjs/.test(agents))
  check('AGENTS.md points at the README for users', /README\.md/.test(agents))
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\nCHECKS TEST FAILURES:\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('\nchecks ok')
}
