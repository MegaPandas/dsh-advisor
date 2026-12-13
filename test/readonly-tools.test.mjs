import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as advisor from '../lib/index.js'
import { createSession, createScriptedLlm, installServices } from './helpers.mjs'

test('advisor uses admitted DSH tools, honors policy and guards, and never opens approval', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  let approvals = 0
  ctx.provide('approval', { request: async () => { approvals++; return 'allowed-once' } })
  const checks = ['read', 'grep', 'glob', 'read', 'write', 'bash', 'git_inspect', 'advisor', 'read']
  const llm = createScriptedLlm([
    async function* () {
      for (const [index, name] of checks.entries()) {
        yield {
          type: 'tool-call-delta', name, index, id: 'check-' + index,
          argumentsDelta: JSON.stringify({ target: String(index) }),
        }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
    async function* () {
      yield { type: 'text-delta', index: 0, text: 'Final advice.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  ])
  ctx.provide('llm', llm)
  await installServices(ctx)
  await ctx.plugin(advisor, { enabled: true, provider: 'mock', model: 'strong' })

  const calls = []
  for (const name of ['read', 'grep', 'glob', 'write', 'bash', 'git_inspect']) {
    ctx.tools.register(defineTool({
      name,
      description: 'Host ' + name,
      parameters: { target: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: value }] },
      async execute({ target }) {
        calls.push([name, target])
        return 'unfiltered'
      },
    }))
  }
  const session = await createSession(ctx, 'test')
  const agent = { id: session.id, session, ctx }
  const current = createScope(ctx, agent)
  await current.ctx.inject(['tools'], scoped => { scoped.tools.restrict({ deny: ['glob'] }) })
  const other = createScope(ctx, {})
  const observed = []
  other.ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'other session only' }))
  current.ctx.on('tools/pre-execute', async (exec, next) => {
    observed.push(exec)
    if (exec.arguments.target === '0') return { kind: 'ask', reason: 'requires approval' }
    if (exec.arguments.target === '3') return { kind: 'deny', reason: 'host denied' }
    return next()
  })
  ctx.tools.guard(exec => exec.name === 'grep' ? 'host guard' : undefined)
  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (exec.name === 'read' && !result.isError) return { kind: 'accept', content: [{ type: 'text', text: 'host content' }] }
    return next()
  })
  const signal = new AbortController().signal
  const toolStep = ToolStep.capture(ctx.tools, agent)
  const batch = await ctx.tools.execute({
    agent, signal, toolStep,
    calls: [{ type: 'tool-call', id: 'outer', name: 'advisor', arguments: '{"question":"review"}' }],
  })

  assert.deepEqual(batch.results[0].result.content, [{ type: 'text', text: 'Final advice.' }])
  assert.deepEqual(llm.requests[0].tools.map(tool => tool.name), ['read', 'grep'])
  assert.equal(llm.requests[0].tools[0].description, 'Host read')
  assert.equal(approvals, 0)
  assert.deepEqual(calls, [['read', '8']])
  assert.deepEqual(observed.map(exec => exec.name), ['advisor', 'read', 'grep', 'read', 'read'])
  for (const exec of observed.slice(1)) {
    assert.equal(exec.parent.token, observed[0].token)
    assert.notEqual(exec.token, exec.parent.token)
    assert.equal(exec.rootCallId, 'outer')
    assert.notEqual(exec.signal, observed[0].signal)
  }
  const replies = llm.requests[1].messages.filter(m => m.role === 'tool')
  assert.equal(replies.length, checks.length)
  assert.match(replies[0].content[0].text, /requires approval/)
  assert.match(replies[1].content[0].text, /host guard/)
  assert.match(replies[3].content[0].text, /host denied/)
  assert.ok(replies.slice(0, -1).every(m => m.isError))
  assert.equal(replies.at(-1).content[0].text, 'host content')
})

test('advisor cannot execute a replacement read tool introduced after step capture', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const llm = createScriptedLlm([
    async function* () {
      yield { type: 'tool-call-delta', index: 0, id: 'check', name: 'read', argumentsDelta: '{}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
    async function* () {
      yield { type: 'text-delta', index: 0, text: 'No evidence.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  ])
  ctx.provide('llm', llm)
  await installServices(ctx)
  await ctx.plugin(advisor, { enabled: true, provider: 'mock', model: 'strong' })
  const session = await createSession(ctx, 'replacement')
  const agent = { id: session.id, session, ctx }
  const calls = []
  const register = description => ctx.tools.register(defineTool({
    name: 'read', description, parameters: {},
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() {
      calls.push(description)
      return description
    },
  }))
  const remove = register('original')
  const toolStep = ToolStep.capture(ctx.tools, agent)
  remove()
  register('replacement')
  await ctx.tools.execute({
    agent, toolStep, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: 'outer', name: 'advisor', arguments: '{"question":"review"}' }],
  })
  assert.deepEqual(calls, [])
  assert.equal(llm.requests[1].messages.at(-1).isError, true)
})
