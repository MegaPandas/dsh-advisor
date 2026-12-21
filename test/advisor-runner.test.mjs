import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { AdvisorError, runAdvisorConsultation } from '../src/advisor-runner.ts'
import { createAdvisorPipeline } from '../src/readonly-tools.ts'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { createScriptedLlm, installServices, makeSyntheticExec, registerRead } from './helpers.mjs'

async function setup(t, dir) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await installServices(ctx)
  registerRead(ctx, dir)
  const agent = { id: 'session', ctx }
  const exec = makeSyntheticExec(new AbortController().signal)
  const toolStep = ToolStep.capture(ctx.tools, agent)
  return { pipeline: createAdvisorPipeline(ctx), exec: { ...exec, agent, toolStep } }
}

async function* chunksOf(chunks) {
  for (const c of chunks) {
    yield c
  }
}

test('advisor keeps model replay private and returns only final advice with check progress', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-advisor-runner-'))
  await fsp.writeFile(path.join(dir, 'config.ts'), 'export const port = 8080\n', 'utf8')

  const { pipeline, exec } = await setup(t, dir)
  const replayState = { response: { id: 'r1' }, blocks: [{ id: 'b1' }, { id: 'b2' }] }
  const llm = createScriptedLlm([
    () => chunksOf([
      { type: 'reasoning-delta', index: 0, text: 'secret internal cot step 1' },
      { type: 'tool-call-delta', index: 1, id: 'tc-1', name: 'read', argumentsDelta: '{"file_path":"config.ts"}' },
      { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, reasoningTokens: 15 } },
      { type: 'finish', reason: { kind: 'tool-calls' }, replayState },
    ]),
    () => chunksOf([
      { type: 'reasoning-delta', index: 0, text: 'secret internal cot step 2' },
      { type: 'text-delta', index: 1, text: 'Port 8080 is hardcoded in config.ts:1. Make it configurable.' },
      { type: 'usage', usage: { inputTokens: 150, outputTokens: 30, reasoningTokens: 20 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
  ])

  const progressUpdates = []
  try {
    const result = await runAdvisorConsultation(
      { llm, pipeline },
      {
        enabled: true, source: 'dsh',
        provider: 'mock',
        model: 'strong',
        reasoningEffort: 'high',
        maxSteps: 5,
        timeoutMs: 10_000,
        overridden: false,
      },
      {
        question: 'Is config.ts hardcoded?',
        context: 'Reviewing deployment readiness',
        files: ['config.ts'],
        currentTurnPrompt: 'Check config before deploy',
      },
      exec,
      (p) => progressUpdates.push(p),
    )

    assert.equal(result.advice, 'Port 8080 is hardcoded in config.ts:1. Make it configurable.')
    assert.doesNotMatch(result.advice, /secret internal cot/)
    assert.equal(result.stepsUsed, 1)
    assert.equal(result.truncatedByMaxSteps, false)
    assert.deepEqual(result.trace, [{ tool: 'read', summary: 'config.ts', ok: true }])
    assert.deepEqual(result.usage, { inputTokens: 250, outputTokens: 50, reasoningTokens: 35 })
    assert.ok(progressUpdates.some((p) => p.currentAction === 'read · config.ts'))
    assert.doesNotMatch(JSON.stringify({ result, progressUpdates }), /secret internal cot|response|export const/)
    const secondReqMessages = llm.requests[1].messages
    const assistantMsg = secondReqMessages.find((m) => m.role === 'assistant')
    assert.deepEqual(assistantMsg.content.map(b => b.type), ['reasoning', 'tool-call'])
    assert.deepEqual(assistantMsg.source.replayState, replayState)
    assert.match(secondReqMessages.at(-1).content[0].text, /export const port = 8080/)
    assert.match(llm.requests[0].messages[0].content[0].text, /Check config before deploy/)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('runAdvisorConsultation switches to tool-free synthesis at maxSteps', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-advisor-maxsteps-'))
  await fsp.writeFile(path.join(dir, 'a.txt'), 'hello\n', 'utf8')
  const { pipeline, exec } = await setup(t, dir)

  const llm = createScriptedLlm([
    () => chunksOf([
      { type: 'tool-call-delta', index: 0, id: 'tc-1', name: 'read', argumentsDelta: '{"file_path":"a.txt"}' },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ]),
    () => chunksOf([
      { type: 'text-delta', index: 0, text: 'Synthesized final advice after maxSteps.' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
  ])

  try {
    const result = await runAdvisorConsultation(
      { llm, pipeline },
      {
        enabled: true, source: 'dsh',
        provider: 'mock',
        model: 'strong',
        maxSteps: 1,
        timeoutMs: 10_000,
        overridden: false,
      },
      { question: 'Inspect a.txt' },
      exec,
    )

    assert.equal(result.truncatedByMaxSteps, true)
    assert.equal(result.stepsUsed, 1)
    assert.equal(result.advice, 'Synthesized final advice after maxSteps.')
    assert.deepEqual(llm.requests[0].tools.map(t => t.name), ['read'])
    assert.match(llm.requests[0].system, /last inspection round/)
    assert.doesNotMatch(llm.requests[1].system, /last inspection round/)
    assert.equal(llm.requests[1].tools, undefined)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('consultation timeout reaches DSH policy while a check is pending', { timeout: 2000 }, async (t) => {
  const { pipeline, exec } = await setup(t, process.cwd())
  let policyAborted = false
  exec.agent.ctx.on('tools/pre-execute', async (check, next) => {
    await new Promise(resolve => check.signal.addEventListener('abort', resolve, { once: true }))
    policyAborted = check.signal.aborted
    return next()
  })
  const llm = createScriptedLlm([
    () => chunksOf([
      { type: 'tool-call-delta', index: 0, id: 'tc-1', name: 'read', argumentsDelta: '{"file_path":"README.md"}' },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ]),
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm, pipeline },
      { enabled: true, source: 'dsh', provider: 'mock', model: 'strong', maxSteps: 1, timeoutMs: 50 },
      { question: 'Review the project' },
      exec,
    ),
    (err) => err instanceof AdvisorError && err.code === 'ADVISOR_TIMEOUT',
  )
  assert.equal(policyAborted, true)
  assert.equal(llm.requests.length, 1)
})

test('runAdvisorConsultation distinguishes timeout, caller abort, LLM errors, and empty response', async () => {
  const baseCfg = {
    enabled: true, source: 'dsh',
    provider: 'mock',
    model: 'strong',
    maxSteps: 3,
    timeoutMs: 50,
    overridden: false,
  }

  // 1. Timeout throws AdvisorError(ADVISOR_TIMEOUT)
  const slowLlm = createScriptedLlm([
    async function* (opts) {
      await new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
      })
    },
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm: slowLlm },
      baseCfg,
      { question: 'slow' },
      makeSyntheticExec(new AbortController().signal),
    ),
    (err) => err instanceof AdvisorError && err.code === 'ADVISOR_TIMEOUT',
  )

  // 2. Caller abort propagates AbortError (not ADVISOR_TIMEOUT)
  const callerAc = new AbortController()
  const abortLlm = createScriptedLlm([
    async function* (opts) {
      setTimeout(() => callerAc.abort(new DOMException('Cancelled by user', 'AbortError')), 15)
      await new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true })
      })
    },
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm: abortLlm },
      { ...baseCfg, timeoutMs: 5_000 },
      { question: 'abort' },
      makeSyntheticExec(callerAc.signal),
    ),
    (err) => !(err instanceof AdvisorError) && err?.name === 'AbortError',
  )

  // 3. LLM terminal error finish chunk
  const errLlm = createScriptedLlm([
    () => chunksOf([
      { type: 'finish', reason: { kind: 'error', failure: { message: 'rate limited', code: 'RATE_LIMIT' } } },
    ]),
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm: errLlm },
      { ...baseCfg, timeoutMs: 5_000 },
      { question: 'err' },
      makeSyntheticExec(new AbortController().signal),
    ),
    (err) => err instanceof AdvisorError && err.code === 'ADVISOR_LLM_ERROR' && /rate limited/.test(err.message),
  )

  // 4. Empty response (only reasoning, no text)
  const emptyLlm = createScriptedLlm([
    () => chunksOf([
      { type: 'reasoning-delta', index: 0, text: 'only thinking' },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ]),
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm: emptyLlm },
      { ...baseCfg, timeoutMs: 5_000 },
      { question: 'empty' },
      makeSyntheticExec(new AbortController().signal),
    ),
    (err) => err instanceof AdvisorError && err.code === 'ADVISOR_EMPTY_RESPONSE',
  )

  const partial = createScriptedLlm([
    () => chunksOf([
      { type: 'text-delta', index: 0, text: 'incomplete' },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ]),
  ])
  await assert.rejects(
    () => runAdvisorConsultation(
      { llm: partial }, baseCfg, { question: 'partial' }, makeSyntheticExec(new AbortController().signal),
    ),
    (err) => err instanceof AdvisorError && err.code === 'ADVISOR_LLM_ERROR' && /output limit/.test(err.message),
  )
  assert.equal(partial.requests[0].tools, undefined)
})
