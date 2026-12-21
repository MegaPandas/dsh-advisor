import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import * as zod from 'zod'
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
  const command = async input => {
    const { result } = await ctx.commands.execute(agent, '/advisor ' + input, [], signal)
    assert.equal(result.kind, 'success', result.text)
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
    fs.writeFileSync('brief', prompt)
    process.stdout.write('  Advice.\\n')
  `
  await installCli(t, 'codex', capture)
  await installCli(t, 'agy', capture)
  const llm = createScriptedLlm([() => chunksOf([
    { type: 'text-delta', index: 0, text: 'Advice.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])])
  const { command, consult, session, cwd, ctx, agent } = await advisorHost(t, {
    enabled: true, provider: 'mock', model: 'strong',
    codex: { model: 'alpha', reasoningEffort: 'high' },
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
    assert.equal(result.meta.model, source === 'codex' ? 'alpha' : '')
    assert.equal(result.meta.reasoningEffort, source === 'codex' ? 'high' : undefined)
    assert.equal(await fsp.readFile(path.join(cwd, 'brief'), 'utf8'), brief)
    await fsp.unlink(path.join(cwd, 'brief'))
  }
  assert.equal(llm.requests.length, 1)
  assert.deepEqual(ctx.sessionProjections.snapshot(session, ['dsh-advisor:progress']).values['dsh-advisor:progress'], {})
})

test('session switches preserve separate models, effort, toggle and reset to the CLI default', async t => {
  const { command } = await advisorHost(t, { enabled: true, source: 'agy' }, createScriptedLlm([]))
  assert.match(await command('status'), /agy · CLI default · global default/)
  assert.match(await command('codex product high'), /codex · product \(high\)/)
  assert.match(await command('agy preview low'), /agy · preview \(low\)/)
  assert.match(await command('off'), /advisor off · agy · preview/)
  assert.match(await command('on'), /advisor on · agy · preview/)
  assert.match(await command('mock/strong'), /mock\/strong · session/)
  assert.match(await command('codex'), /codex · product \(high\)/)
  assert.match(await command('effort default'), /product · session/)
  assert.match(await command('agy'), /agy · preview \(low\)/)
  assert.match(await command('dsh'), /mock\/strong · session/)
  assert.match(await command('reset'), /agy · CLI default · global default/)
})

test('failed CLI calls retain UI diagnostics without sharing the route or retrying through DSH', async t => {
  await installCli(t, 'agy', 'console.log("partial"); process.exitCode = 7')
  const llm = createScriptedLlm([])
  const { consult } = await advisorHost(t, { enabled: true, source: 'agy' }, llm)
  const result = await consult({ question: 'Analyze this.' })
  assert.equal(result.isError, true)
  assert.deepEqual(result.content, [{ type: 'text', text: 'Error: Advisor consultation failed' }])
  assert.equal(result.error.info.code, 'ADVISOR_FAILED')
  assert.equal(result.meta.source, 'agy')
  assert.match(result.meta.error, /agy exited with code 7/)
  assert.equal(llm.requests.length, 0)
})

test('built lib/client.js executes in __ModuleLoader__ and registers Settings, Composer, and ToolView slots', async () => {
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
    console,
  }
  vm.runInNewContext(clientCode, sandbox)

  assert.equal(registeredModules.length, 1)
  assert.equal(registeredModules[0].id, '@megapandas/dsh-advisor')

  const exported = registeredModules[0].factory((id) => {
    if (id === 'react') {
      return {
        useEffect() {},
        useId: () => 'id',
        useLayoutEffect() {},
        useMemo: (fn) => fn(),
        useRef: (v) => ({ current: v }),
        useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      }
    }
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'fragment' }
    if (id === 'zod') return zod
    throw new Error(`Unexpected external client require: ${id}`)
  })

  assert.equal(typeof exported.apply, 'function')
  assert.ok(Array.isArray(exported.inject))

  const fakeClientCtx = {
    effect(fn) { fn() },
    locale: { register: () => () => {} },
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
      $on: () => () => {},
      models: { catalog: async () => ({ ok: true, value: { default: { provider: 'mock', model: 'm' }, routableProviders: ['mock'], groups: [], failures: [] } }) },
      commands: { execute: async () => ({ ok: true, value: { commandId: '1', result: { kind: 'success' } } }) },
    },
    on: () => () => {},
    slots: {
      inject(_name, register) { return register() },
      register(spec, component) {
        registeredSlots.push({ spec, component })
        return () => {}
      },
    },
  }

  exported.apply(fakeClientCtx)
  assert.ok(exported.inject.includes('remote.models'))
  await new Promise(resolve => setImmediate(resolve))
  const catalog = registeredSlots[0].spec.inject().hooks.advisorCatalog.getSnapshot()
  assert.equal(catalog.status, 'ready')
  assert.equal(catalog.catalog.default.model, 'm')
  assert.deepEqual(
    registeredSlots.map((s) => ({ name: s.spec.name, key: s.spec.key, id: s.spec.id })),
    [
      { name: 'plugins.bundle.config', key: '@megapandas/dsh-advisor', id: undefined },
      { name: 'conversation.input.right', key: undefined, id: 'advisor' },
      { name: 'tool.call.toolview', key: 'advisor', id: undefined },
    ],
  )
})
