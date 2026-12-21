import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ADVISOR_COMMAND_USAGE,
  DEFAULT_MAX_STEPS,
  formatAdvisorEffortCommand,
  formatAdvisorModelCommand,
  formatAdvisorResetCommand,
  formatAdvisorSourceCommand,
  formatAdvisorToggleCommand,
  isAdvisorReady,
  mergeAdvisorConfig,
  parseAdvisorCommand,
} from '../src/shared.ts'

test('mergeAdvisorConfig applies defaults, bounds, and session overrides', () => {
  const defaults = {
    enabled: false,
    provider: 'openai',
    model: 'gpt-5',
    reasoningEffort: 'medium',
    maxSteps: 99,
    timeoutMs: 100,
  }

  const base = mergeAdvisorConfig(defaults, undefined)
  assert.deepEqual(base, {
    source: 'dsh',
    enabled: false,
    provider: 'openai',
    model: 'gpt-5',
    reasoningEffort: 'medium',
    maxSteps: 12,
    timeoutMs: 5_000,
    overridden: false,
  })
  assert.equal(isAdvisorReady(base), false)

  const overridden = mergeAdvisorConfig(defaults, {
    hasOverride: true,
    enabled: true,
    provider: 'anthropic',
    model: 'claude-opus-4',
    reasoningEffort: '',
  })
  assert.deepEqual(overridden, {
    source: 'dsh',
    enabled: true,
    provider: 'anthropic',
    model: 'claude-opus-4',
    maxSteps: 12,
    timeoutMs: 5_000,
    overridden: true,
  })
  assert.equal(isAdvisorReady(overridden), true)

  const fallback = mergeAdvisorConfig(undefined, undefined)
  assert.equal(fallback.maxSteps, DEFAULT_MAX_STEPS)
  assert.equal(fallback.timeoutMs, 600_000)
  assert.equal(mergeAdvisorConfig({ timeoutMs: 120_000 }, undefined).timeoutMs, 120_000)
  assert.equal(mergeAdvisorConfig({ timeoutMs: 1_800_000 }, undefined).timeoutMs, 1_800_000)
  assert.equal(mergeAdvisorConfig({ timeoutMs: 1_801_000 }, undefined).timeoutMs, 1_800_000)
  assert.equal(isAdvisorReady(fallback), false)
})

test('parseAdvisorCommand handles all valid and invalid forms', () => {
  assert.deepEqual(parseAdvisorCommand(''), { kind: 'status' })
  assert.deepEqual(parseAdvisorCommand('  status  '), { kind: 'status' })
  assert.deepEqual(parseAdvisorCommand('on'), { kind: 'set', patch: { enabled: true } })
  assert.deepEqual(parseAdvisorCommand('off'), { kind: 'set', patch: { enabled: false } })
  assert.deepEqual(parseAdvisorCommand('reset'), { kind: 'reset' })
  assert.deepEqual(parseAdvisorCommand('effort high'), { kind: 'set', patch: { reasoningEffort: 'high' } })
  assert.deepEqual(parseAdvisorCommand('effort default'), { kind: 'set', patch: { reasoningEffort: '' } })

  assert.deepEqual(parseAdvisorCommand('openai/o3'), {
    kind: 'set',
    patch: { enabled: true, source: 'dsh', provider: 'openai', model: 'o3' },
  })
  assert.deepEqual(parseAdvisorCommand('openrouter/anthropic/claude-opus-4 high'), {
    kind: 'set',
    patch: { enabled: true, source: 'dsh', provider: 'openrouter', model: 'anthropic/claude-opus-4', reasoningEffort: 'high' },
  })
  assert.deepEqual(parseAdvisorCommand('custom:relay/deepseek-r1 default'), {
    kind: 'set',
    patch: { enabled: true, source: 'dsh', provider: 'custom:relay', model: 'deepseek-r1', reasoningEffort: '' },
  })

  for (const bad of ['foo', 'on extra', 'effort', 'effort a b', '/model', 'provider/', 'a/b c d']) {
    assert.deepEqual(parseAdvisorCommand(bad), { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE })
  }
})

test('formatAdvisor*Command round-trips through parseAdvisorCommand', () => {
  assert.deepEqual(
    parseAdvisorCommand(formatAdvisorToggleCommand(true).replace('/advisor ', '')),
    { kind: 'set', patch: { enabled: true } },
  )
  assert.deepEqual(
    parseAdvisorCommand(formatAdvisorToggleCommand(false).replace('/advisor ', '')),
    { kind: 'set', patch: { enabled: false } },
  )
  assert.deepEqual(
    parseAdvisorCommand(formatAdvisorModelCommand('openrouter', 'anthropic/claude-opus-4', 'high').replace('/advisor ', '')),
    { kind: 'set', patch: { enabled: true, source: 'dsh', provider: 'openrouter', model: 'anthropic/claude-opus-4', reasoningEffort: 'high' } },
  )
  assert.deepEqual(
    parseAdvisorCommand(formatAdvisorEffortCommand('').replace('/advisor ', '')),
    { kind: 'set', patch: { reasoningEffort: '' } },
  )
  assert.deepEqual(
    parseAdvisorCommand(formatAdvisorResetCommand().replace('/advisor ', '')),
    { kind: 'reset' },
  )
})

test('source commands enable the selected advisor without model or effort arguments', () => {
  for (const source of ['dsh', 'codex', 'agy']) {
    assert.equal(formatAdvisorSourceCommand(source), '/advisor ' + source)
    assert.deepEqual(parseAdvisorCommand(source), { kind: 'set', patch: { enabled: true, source } })
  }
  for (const command of ['codex product', 'agy default medium']) {
    assert.deepEqual(parseAdvisorCommand(command), { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE })
  }
})
