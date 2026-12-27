import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Context } from '@deepseek-ai/cordis'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { installCli } from './cli-fixture.mjs'
import * as advisorPlugin from '../lib/index.js'
import { createSession, createScriptedLlm, installServices, registerRead } from './helpers.mjs'

async function* chunksOf(chunks) {
  for (const c of chunks) {
    yield c
  }
}

test('built lib/index.js integrates with DSH Cordis services, per-session overrides, /advisor command, and V4 replay', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-advisor-int-'))
  await fsp.writeFile(path.join(dir, 'migration.sql'), 'ALTER TABLE users ADD COLUMN role TEXT;\n', 'utf8')

  const ctx = new Context()

  let settingsPresentation = { auto: true }
  const llm = createScriptedLlm(
    [
      () => chunksOf([
        { type: 'tool-call-delta', index: 0, id: 'tc-1', name: 'read', argumentsDelta: '{"file_path":"migration.sql"}' },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]),
      () => chunksOf([
        { type: 'text-delta', index: 0, text: 'Backfill role or allow NULL first; verify lock timeout.' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    ],
    [
      {
        id: 'mock',
        name: 'Mock Provider',
        models: [
          { id: 'base', name: 'Mock Base' },
          {
            id: 'strong',
            name: 'Mock Strong',
            reasoning: {
              defaultEffort: 'medium',
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
              ],
            },
          },
        ],
      },
    ],
  )

  ctx.provide('llm', llm)
  ctx.provide('settings', {
    configure(presentation) {
      settingsPresentation = presentation
      return () => {}
    },
  })

  await installServices(ctx)
  await ctx.plugin(CommandRuntime)
  registerRead(ctx, dir)
  await ctx.plugin(advisorPlugin)

  try {
    assert.equal(settingsPresentation.auto, false)

    const sessionA = await createSession(ctx, 'session-a', { cwd: dir })
    const sessionB = await createSession(ctx, 'session-b', { cwd: dir })
    const makeAgent = (session) => ({ id: session.id, session, ctx })
    const agentA = makeAgent(sessionA)
    const agentB = makeAgent(sessionB)
    const modelSel = { provider: 'mock', model: 'strong' }
    const ac = new AbortController()

    // 1. Default off: advisor tool & rendered system prompt hidden on both sessions
    const toolsOffA = ToolStep.capture(ctx.tools, agentA)
    assert.equal(toolsOffA.declarations.some(tool => tool.name === 'advisor'), false)
    const promptOffA = await ctx.systemPrompt.assemble({ scope: agentA, agent: agentA, modelSelection: modelSel, toolStep: toolsOffA, signal: ac.signal })
    assert.equal(promptOffA.sections.find((s) => s.name === 'dsh-advisor')?.text, '')
    assert.equal(renderPrompt(promptOffA).includes('Advisor Tool'), false)

    // 2. /advisor commands mutate ONLY Session A
    const invalidRes = await ctx.commands.execute(agentA, '/advisor bad-syntax', [], ac.signal)
    assert.equal(invalidRes.result.kind, 'error')

    const onWithoutModel = await ctx.commands.execute(agentA, '/advisor on', [], ac.signal)
    assert.equal(onWithoutModel.result.kind, 'success')
    assert.match(onWithoutModel.result.text, /select an advisor model/i)

    const switchRes = await ctx.commands.execute(agentA, '/advisor mock/strong high', [], ac.signal)
    assert.equal(switchRes.result.kind, 'success')
    assert.match(switchRes.result.text, /advisor on · mock\/strong \(high\) · session override/)

    // Session A now exposes advisor tool & guidance; Session B remains off
    const toolsOnA = ToolStep.capture(ctx.tools, agentA)
    assert.equal(toolsOnA.declarations.some(tool => tool.name === 'advisor'), true)
    const promptOnA = await ctx.systemPrompt.assemble({ scope: agentA, agent: agentA, modelSelection: modelSel, toolStep: toolsOnA, signal: ac.signal })
    assert.equal(renderPrompt(promptOnA).includes('Advisor Tool'), true)

    const toolsOffB = ToolStep.capture(ctx.tools, agentB)
    assert.equal(toolsOffB.declarations.some(tool => tool.name === 'advisor'), false)

    // 3. Emitted plugin records are marked ignorable for V4 reload and preserve Session A state on restore
    const stateEvents = sessionA.snapshotEvents().filter((e) => e.type === 'plugin:dsh-advisor/state')
    assert.ok(stateEvents.length >= 2)
    for (const ev of stateEvents) {
      assert.equal(ev.ignorable, true)
      assert.ok(pluginRecordOf(ev))
    }

    const restoredA = await createSession(ctx, 'restored-a', { cwd: dir }, sessionA.snapshotEvents())
    assert.equal(
      ctx.sessionProjections.snapshot(restoredA, ['dsh-advisor:state']).values['dsh-advisor:state'].model,
      'strong',
    )

    // 4. Turn 1 -> Turn 2 user prompt isolation + tool execution + progress cleanup
    sessionA.append('turn/start', { turn: 1 })
    sessionA.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Turn 1 old objective' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    sessionA.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    sessionA.append('turn/start', { turn: 2 })
    sessionA.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Review turn 2 migration plan' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })

    const args = {
      question: 'Could this migration lock writes?',
      context: 'Zero-downtime deployment required',
      files: ['migration.sql'],
    }
    const batch = await ctx.tools.execute({
      agent: agentA, toolStep: toolsOnA, signal: ac.signal,
      calls: [{ type: 'tool-call', id: 'consult', name: 'advisor', arguments: JSON.stringify(args) }],
    })
    const toolResult = batch.results[0].result
    assert.equal(toolResult.value, 'Backfill role or allow NULL first; verify lock timeout.')
    assert.equal(toolResult.meta.source, 'dsh')
    assert.equal(toolResult.meta.model, 'strong')
    assert.equal(toolResult.meta.reasoningEffort, 'high')
    assert.deepEqual(toolResult.meta.trace, [{ tool: 'read', summary: 'migration.sql', ok: true }])
    assert.match(llm.requests[1].messages.at(-1).content[0].text, /ALTER TABLE/)
    assert.deepEqual(toolResult.content, [{ type: 'text', text: toolResult.value }])

    // Verify Turn 2 prompt (not Turn 1) was injected into advisor LLM request
    const sentPrompt = llm.requests[0].messages[0].content[0].text
    assert.match(sentPrompt, /Review turn 2 migration plan/)
    assert.doesNotMatch(sentPrompt, /Turn 1 old objective/)

    // Verify progress projection cleared on settlement and presentationMeta returns clean trace
    assert.deepEqual(
      ctx.sessionProjections.snapshot(sessionA, ['dsh-advisor:progress']).values['dsh-advisor:progress'],
      {},
    )
    const meta = toolResult.meta
    assert.equal(meta.model, 'strong')
    assert.equal(meta.stepsUsed, 1)

    const invalidEffort = await ctx.commands.execute(agentA, '/advisor mock/base high', [], ac.signal)
    assert.equal(invalidEffort.result.kind, 'error')
    const status = await ctx.commands.execute(agentA, '/advisor', [], ac.signal)
    assert.match(status.result.text, /mock\/strong \(high\)/)
    const changed = await ctx.commands.execute(agentA, '/advisor mock/base', [], ac.signal)
    assert.equal(changed.result.kind, 'success')
    assert.equal(changed.result.text, 'advisor on · mock/base · session override')

    // 5. /advisor reset clears session override back to global default (off)
    const resetRes = await ctx.commands.execute(agentA, '/advisor reset', [], ac.signal)
    assert.equal(resetRes.result.kind, 'success')
    assert.match(resetRes.result.text, /advisor off .* global default/)
    const toolsAfterReset = ToolStep.capture(ctx.tools, agentA)
    assert.equal(toolsAfterReset.declarations.some(tool => tool.name === 'advisor'), false)
  } finally {
    await ctx.fiber.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

async function advisorHost(t, defaults, llm) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('llm', llm)
  await installServices(ctx)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(advisorPlugin, defaults)
  const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), 'advisor-project-'))
  t.after(() => fsp.rm(cwd, { recursive: true, force: true }))
  const session = await createSession(ctx, 'consult', { cwd })
  const agent = { id: session.id, session, ctx }
  const signal = AbortSignal.timeout(5000)
  const command = async (input, expectedKind = 'success') => {
    const { result } = await ctx.commands.execute(agent, '/advisor ' + input, [], signal)
    assert.equal(result.kind, expectedKind, result.text)
    return result.text
  }
  let id = 0
  const consult = async args => {
    const batch = await ctx.tools.execute({
      agent, signal, toolStep: ToolStep.capture(ctx.tools, agent),
      calls: [{ type: 'tool-call', id: 'call-' + ++id, name: 'advisor', arguments: JSON.stringify(args) }],
    })
    return batch.results[0].result
  }
  return { command, consult, session, ctx, agent, cwd }
}

test('all sources receive the same turn brief and expose only advice to the caller', async t => {
  const capture = `
    const fs = require('node:fs')
    const prompt = process.argv.includes('-p') ? process.argv.at(-1) : fs.readFileSync(0, 'utf8')
    fs.writeFileSync('request', JSON.stringify({ prompt, args: process.argv.slice(2) }))
    fs.writeSync(1, '  Advice.\\n')
  `
  await installCli(t, 'codex', capture)
  await installCli(t, 'agy', capture)
  const llm = createScriptedLlm([() => chunksOf([
    { type: 'text-delta', index: 0, text: 'Advice.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])])
  const { command, consult, session, cwd, ctx, agent } = await advisorHost(t, {
    enabled: true, provider: 'mock', model: 'strong', reasoningEffort: 'low',
    // A host may still have model overrides saved by an earlier plugin build.
    codex: { model: 'alpha', reasoningEffort: 'high' },
    agy: { model: 'beta', reasoningEffort: 'medium' },
  }, llm)
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Check parallel reads' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const args = { question: 'Can this race?', context: 'Two views', files: ['a.ts', 'a.ts', 'b.ts'] }
  const dsh = await consult(args)
  assert.equal(dsh.value, 'Advice.')
  assert.match(llm.requests[0].system, /independent, read-only technical advisor/)
  const brief = llm.requests[0].messages[0].content[0].text
  assert.equal(brief, [
    '## Current User Request', 'Check parallel reads', '', '## Question for Advisor', 'Can this race?', '',
    '## Context & Constraints Provided by Primary Agent', 'Two views', '',
    '## Suggested Files / Entry Points', '- a.ts', '- b.ts',
  ].join('\n'))
  const definition = ctx.tools.get('advisor', agent)
  for (const source of ['codex', 'agy']) {
    await command(source)
    assert.equal(ctx.tools.get('advisor', agent), definition)
    const result = await consult(args)
    assert.equal(result.value, '  Advice.\n')
    assert.deepEqual(result.content, [{ type: 'text', text: result.value }])
    assert.equal(result.meta.source, source)
    assert.equal(result.meta.model, undefined)
    assert.equal(result.meta.reasoningEffort, undefined)
    const request = JSON.parse(await fsp.readFile(path.join(cwd, 'request'), 'utf8'))
    assert.equal(request.prompt, brief)
    assert.doesNotMatch(request.args.join(' '), /--model|--effort|model_reasoning_effort|alpha|beta|strong/)
    await fsp.unlink(path.join(cwd, 'request'))
  }
  assert.equal(llm.requests.length, 1)
  assert.deepEqual(ctx.sessionProjections.snapshot(session, ['dsh-advisor:progress']).values['dsh-advisor:progress'], {})
})

test('CLI sources inherit defaults and reject overrides without changing the DSH selection', async t => {
  const llm = createScriptedLlm([], [{
    id: 'mock', models: [{ id: 'strong', reasoning: { efforts: [{ id: 'high' }] } }],
  }])
  const { command } = await advisorHost(t, { enabled: true, source: 'agy' }, llm)
  assert.match(await command('status'), /agy · CLI default · global default/)
  assert.match(await command('mock/strong high'), /mock\/strong \(high\) · session/)
  assert.match(await command('codex'), /codex · CLI default · session/)
  assert.match(await command('effort default', 'error'), /Only DSH/)
  assert.match(await command('agy preview low', 'error'), /Usage: \/advisor/)
  assert.match(await command('status'), /codex · CLI default · session/)
  assert.match(await command('agy'), /agy · CLI default · session/)
  assert.match(await command('effort medium', 'error'), /Only DSH/)
  assert.match(await command('off'), /advisor off · agy · CLI default/)
  assert.match(await command('on'), /advisor on · agy · CLI default/)
  assert.match(await command('dsh'), /mock\/strong \(high\) · session/)
  assert.match(await command('effort default'), /mock\/strong · session/)
  assert.match(await command('reset'), /agy · CLI default · global default/)
})

test('failed CLI calls retain UI diagnostics without sharing the route or retrying through DSH', async t => {
  await installCli(t, 'agy', `
    const fs = require('node:fs')
    fs.writeSync(1, 'partial')
    fs.writeSync(2, 'progress...\\nerror: login required\\n')
    process.exitCode = 7
  `)
  const llm = createScriptedLlm([])
  const { consult } = await advisorHost(t, { enabled: true, source: 'agy' }, llm)
  const result = await consult({ question: 'Analyze this.' })
  assert.equal(result.isError, true)
  assert.deepEqual(result.content, [{ type: 'text', text: 'Error: Advisor consultation failed' }])
  assert.equal(result.error.info.code, 'ADVISOR_FAILED')
  assert.equal(result.meta.source, 'agy')
  assert.match(result.meta.error, /agy exited with code 7/)
  assert.match(result.meta.error, /error: login required/)
  assert.doesNotMatch(result.meta.error, /partial|progress/)
  assert.equal(llm.requests.length, 0)
})

async function webPlugin() {
  const clientCode = await fsp.readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const registeredModules = []
  const registeredSlots = []

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          registeredModules.push(entry)
        },
      },
    },
    console, queueMicrotask,
  }
  vm.runInNewContext(clientCode, sandbox)

  assert.equal(registeredModules.length, 1)
  assert.equal(registeredModules[0].id, '@megapandas/dsh-advisor')

  const exported = registeredModules[0].factory(createRequire(import.meta.url))
  let locales
  let requests = 0
  const events = new Map()
  const on = (event, listener) => {
    events.set(event, listener)
    return () => events.delete(event)
  }

  assert.equal(typeof exported.apply, 'function')
  assert.ok(Array.isArray(exported.inject))

  const fakeClientCtx = {
    effect(fn) { fn() },
    locale: { register(_ns, messages) { locales = messages } },
    configForms: {
      get: () => ({
        getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, revision: 0, writable: true }),
        subscribe: () => () => {},
        mutate: async () => true,
        set: async () => true,
        unset: async () => true,
      }),
    },
    remote: {
      $on: on,
      models: {
        async catalog() {
          requests++
          return { ok: true, value: { default: { provider: 'mock', model: 'm' }, groups: [] } }
        },
      },
      commands: { execute: async () => ({ ok: true, value: { commandId: '1', result: { kind: 'success' } } }) },
    },
    on,
    slots: {
      inject(_name, register) { return register() },
      register(spec, component) {
        registeredSlots.push({ spec, component })
        return () => {}
      },
    },
  }

  exported.apply(fakeClientCtx)
  assert.ok(exported.inject.includes('remote:models'))
  assert.ok(exported.inject.includes('remote:commands'))
  return { registeredSlots, locales, events, requests: () => requests }
}

test('built Web slots share a lazy catalog and coalesce reconnect and provider updates', async () => {
  const { registeredSlots, events, requests } = await webPlugin()
  const settings = registeredSlots[0].spec.inject()
  const composer = registeredSlots[1].spec.inject('chat')
  const update = async () => {
    for (const listener of events.values()) listener()
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(events.size, 6)
  await update()
  assert.equal(requests(), 0)
  const closeSettings = settings.watchCatalog()
  const closeComposer = composer.watchCatalog()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests(), 1)
  const catalog = composer.hooks.advisorCatalog.getSnapshot()
  assert.equal(catalog.status, 'ready')
  assert.equal(catalog.catalog.default.model, 'm')
  closeSettings()
  await update()
  assert.equal(requests(), 2)
  closeComposer()
  await update()
  assert.equal(requests(), 2)
  const closeReopened = settings.watchCatalog()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests(), 3)
  closeReopened()
  assert.deepEqual(
    registeredSlots.map((s) => ({ name: s.spec.name, key: s.spec.key, id: s.spec.id })),
    [
      { name: 'plugins.bundle.config', key: '@megapandas/dsh-advisor', id: undefined },
      { name: 'conversation.input.right', key: undefined, id: 'advisor' },
      { name: 'tool.call.toolview', key: 'advisor', id: undefined },
    ],
  )
})

test('CLI settings show inherited defaults and the shared timeout in both locales', async () => {
  const { registeredSlots, locales } = await webPlugin()
  const { component, spec } = registeredSlots[0]
  const { hooks, ...injected } = spec.inject()
  const value = {
    enabled: true, source: 'agy', codex: { model: 'other', reasoningEffort: '' },
    agy: { model: 'preview', reasoningEffort: 'high' },
  }
  for (const lang of ['zh', 'en']) {
    const html = renderToStaticMarkup(createElement(component, {
      ...injected, t: key => locales[lang][key],
      useAdvisorConfig: select => select({ status: 'ready', writable: true, value }),
      useAdvisorCatalog: select => select(hooks.advisorCatalog.getSnapshot()),
    }))
    assert.ok(html.includes(locales[lang]['source.label']))
    assert.match(html, /aria-pressed="true">Antigravity/)
    assert.ok(html.includes(locales[lang]['cli.hint']))
    assert.match(html, /type="number" min="5" max="1800"[^>]*value="600"/)
    assert.doesNotMatch(html, /preview|high|other|<select|Model ID|模型 ID|Max check rounds|最多查证轮数|Refresh models|刷新模型列表/)
  }
})

test('the Web tool view shows source, duration and CLI diagnostics without inventing check rounds', async () => {
  const { registeredSlots, locales } = await webPlugin()
  const { component } = registeredSlots[2]
  const route = { source: 'agy' }
  const props = {
    t: key => locales.en[key], callId: 'call',
    useDisclosure: () => ({ expanded: true }),
    useProjection: () => ({ call: { ...route, steps: [], currentAction: 'consulting' } }),
  }
  const args = { text: () => 'Can this race?' }
  const running = renderToStaticMarkup(createElement(component, { ...props, phase: 'start', block: { args } }))
  assert.match(running, /Antigravity · Consulting…/)
  assert.doesNotMatch(running, /undefined|Checks/)
  const block = {
    args, isError: true, content: [{ type: 'text', text: 'Error: Advisor consultation failed' }],
    meta: { ...route, durationMs: 1220, error: 'agy exited with code 7' },
  }
  const failed = renderToStaticMarkup(createElement(component, { ...props, phase: 'result', block }))
  assert.match(failed, /Antigravity · Consultation failed · 1.2s/)
  assert.match(failed, /Can this race\?/)
  assert.match(failed, /agy exited with code 7/)
})
