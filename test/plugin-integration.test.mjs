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
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as advisorPlugin from '../lib/index.js'
import { createScriptedLlm, makeSyntheticExec, registerRead } from './helpers.mjs'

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

  await ctx.plugin(SystemPrompt)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(ToolsService)
  await ctx.plugin(CommandRuntime)
  registerRead(ctx, dir)
  await ctx.plugin(advisorPlugin)

  try {
    assert.equal(settingsPresentation.auto, false)

    // Minimal tool executor so SystemPrompt.assemble() can inspect tools cleanly
    ctx.tools.setExecutor({
      describe: (defs) => ({ schemas: defs }),
      async execute() { throw new Error('unused') },
    })

    const sessionA = ctx.sessions.create('session-a', { meta: { cwd: dir } })
    const sessionB = ctx.sessions.create('session-b', { meta: { cwd: dir } })
    const makeAgent = (session) => ({ id: session.id, session, ctx })
    const agentA = makeAgent(sessionA)
    const agentB = makeAgent(sessionB)
    const modelSel = { provider: 'mock', model: 'strong' }
    const ac = new AbortController()

    // 1. Default off: advisor tool & rendered system prompt hidden on both sessions
    const toolsOffA = await ctx.tools.resolve({ agent: agentA, modelSelection: modelSel, signal: ac.signal })
    assert.equal(toolsOffA.view(agentA).has('advisor'), false)
    const promptOffA = await ctx.systemPrompt.assemble({ agent: agentA, modelSelection: modelSel, toolSet: toolsOffA, signal: ac.signal })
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
    const toolsOnA = await ctx.tools.resolve({ agent: agentA, modelSelection: modelSel, signal: ac.signal })
    assert.equal(toolsOnA.view(agentA).has('advisor'), true)
    const promptOnA = await ctx.systemPrompt.assemble({ agent: agentA, modelSelection: modelSel, toolSet: toolsOnA, signal: ac.signal })
    assert.equal(renderPrompt(promptOnA).includes('Advisor Tool'), true)

    const toolsOffB = await ctx.tools.resolve({ agent: agentB, modelSelection: modelSel, signal: ac.signal })
    assert.equal(toolsOffB.view(agentB).has('advisor'), false)

    // 3. Emitted plugin records are marked ignorable for V4 reload and preserve Session A state on restore
    const stateEvents = sessionA.snapshotEvents().filter((e) => e.type === 'plugin:dsh-advisor/state')
    assert.ok(stateEvents.length >= 2)
    for (const ev of stateEvents) {
      assert.equal(ev.ignorable, true)
      assert.ok(pluginRecordOf(ev))
    }

    const restoredA = ctx.sessions.prepare('restored-a', {
      seed: sessionA.snapshotEvents(),
      meta: { ...sessionA.header, id: 'restored-a' },
      inheritedEventCount: 0,
      eventState: 'shared-frozen',
    })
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

    const advisorDef = toolsOnA.view(agentA).get('advisor')
    const execCtx = {
      ...makeSyntheticExec(ac.signal),
      agent: agentA,
      toolSet: toolsOnA,
    }
    const toolResult = await advisorDef.execute({
      question: 'Could this migration lock writes?',
      context: 'Zero-downtime deployment required',
      files: ['migration.sql'],
    }, execCtx)

    assert.equal(toolResult.advice, 'Backfill role or allow NULL first; verify lock timeout.')
    assert.equal(toolResult.model, 'strong')
    assert.equal(toolResult.reasoningEffort, 'high')
    assert.deepEqual(toolResult.trace, [{ tool: 'read', summary: 'migration.sql', ok: true }])
    assert.match(llm.requests[1].messages.at(-1).content[0].text, /ALTER TABLE/)
    assert.deepEqual(advisorDef.output.render({}, toolResult), [{ type: 'text', text: toolResult.advice }])

    // Verify Turn 2 prompt (not Turn 1) was injected into advisor LLM request
    const sentPrompt = llm.requests[0].messages[0].content[0].text
    assert.match(sentPrompt, /Review turn 2 migration plan/)
    assert.doesNotMatch(sentPrompt, /Turn 1 old objective/)

    // Verify progress projection cleared on settlement and presentationMeta returns clean trace
    assert.deepEqual(
      ctx.sessionProjections.snapshot(sessionA, ['dsh-advisor:progress']).values['dsh-advisor:progress'],
      {},
    )
    const meta = advisorDef.output.presentationMeta({}, toolResult)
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
    const toolsAfterReset = await ctx.tools.resolve({ agent: agentA, modelSelection: modelSel, signal: ac.signal })
    assert.equal(toolsAfterReset.view(agentA).has('advisor'), false)
  } finally {
    await ctx.fiber.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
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
  assert.equal(registeredModules[0].id, 'dsh-advisor')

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
      session: { modelCatalog: async () => ({ ok: true, value: { default: { provider: 'mock', model: 'm' }, routableProviders: ['mock'], groups: [], failures: [] } }) },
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
  assert.deepEqual(
    registeredSlots.map((s) => ({ name: s.spec.name, key: s.spec.key, id: s.spec.id })),
    [
      { name: 'plugins.bundle.config', key: 'dsh-advisor', id: undefined },
      { name: 'conversation.input.right', key: undefined, id: 'advisor' },
      { name: 'tool.call.toolview', key: 'advisor', id: undefined },
    ],
  )
})
