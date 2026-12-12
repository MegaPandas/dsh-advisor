import { z } from 'zod'

export const PLUGIN_ID = 'dsh-advisor'
export const CONFIG_ENTRY_ID = 'advisor'
export const TOOL_NAME = 'advisor'
export const COMMAND_NAME = 'advisor'

export const RECORD_STATE = 'plugin:dsh-advisor/state' as const
export const RECORD_PROGRESS = 'plugin:dsh-advisor/progress' as const

export const PROJECTION_STATE_KEY = 'dsh-advisor:state' as const
export const PROJECTION_PROGRESS_KEY = 'dsh-advisor:progress' as const
export const PROJECTION_TURN_PROMPT_KEY = 'dsh-advisor:turnPrompt' as const

export const DEFAULT_MAX_STEPS = 5
export const MIN_MAX_STEPS = 1
export const MAX_MAX_STEPS = 12

export const DEFAULT_TIMEOUT_MS = 120_000
export const MIN_TIMEOUT_MS = 5_000
export const MAX_TIMEOUT_MS = 600_000

export interface AdvisorGlobalDefaults {
  enabled: boolean
  provider: string
  model: string
  reasoningEffort: string
  maxSteps: number
  timeoutMs: number
}

export interface AdvisorSessionOverrideState {
  hasOverride: boolean
  enabled?: boolean
  provider?: string
  model?: string
  /** Empty string explicitly clears any global effort override back to model default. */
  reasoningEffort?: string
}

export interface AdvisorEffectiveConfig {
  enabled: boolean
  provider: string
  model: string
  reasoningEffort?: string
  maxSteps: number
  timeoutMs: number
  overridden: boolean
}

export interface AdvisorTraceStep {
  tool: string
  summary: string
  ok: boolean
}

export interface AdvisorProgressEntry {
  callId: string
  model: string
  reasoningEffort?: string
  step: number
  maxSteps: number
  currentAction: string
  steps: AdvisorTraceStep[]
}

export type AdvisorProgressMap = Record<string, AdvisorProgressEntry>

export interface AdvisorPresentationMeta {
  provider: string
  model: string
  reasoningEffort?: string
  stepsUsed: number
  maxSteps: number
  durationMs: number
  truncatedByMaxSteps: boolean
  trace: AdvisorTraceStep[]
  usage?: {
    inputTokens: number
    outputTokens: number
    reasoningTokens?: number
    cacheReadTokens?: number
  }
}

export const advisorSessionOverrideSchema = z.object({
  hasOverride: z.boolean(),
  enabled: z.boolean().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
})

export const advisorTraceStepSchema = z.object({
  tool: z.string(),
  summary: z.string(),
  ok: z.boolean(),
})

export const advisorProgressEntrySchema = z.object({
  callId: z.string(),
  model: z.string(),
  reasoningEffort: z.string().optional(),
  step: z.number(),
  maxSteps: z.number(),
  currentAction: z.string(),
  steps: z.array(advisorTraceStepSchema),
})

export const advisorProgressMapSchema = z.record(z.string(), advisorProgressEntrySchema)

export const advisorTurnPromptStateSchema = z.object({
  turn: z.number(),
  prompt: z.string().nullable(),
})

export const advisorProgressRecordSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('running'),
    entry: advisorProgressEntrySchema,
  }),
  z.object({
    status: z.literal('done'),
    callId: z.string(),
  }),
])

export type AdvisorProgressRecord = z.infer<typeof advisorProgressRecordSchema>

export function normalizeBoundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.trunc(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

export function mergeAdvisorConfig(
  defaults: Partial<AdvisorGlobalDefaults> | undefined,
  override: AdvisorSessionOverrideState | undefined,
): AdvisorEffectiveConfig {
  const baseEnabled = defaults?.enabled === true
  const baseProvider = (defaults?.provider ?? '').trim()
  const baseModel = (defaults?.model ?? '').trim()
  const baseEffort = (defaults?.reasoningEffort ?? '').trim()
  const maxSteps = normalizeBoundedInt(defaults?.maxSteps, DEFAULT_MAX_STEPS, MIN_MAX_STEPS, MAX_MAX_STEPS)
  const timeoutMs = normalizeBoundedInt(defaults?.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)

  const hasOverride = override?.hasOverride === true
  if (!hasOverride) {
    return {
      enabled: baseEnabled,
      provider: baseProvider,
      model: baseModel,
      ...(baseEffort !== '' ? { reasoningEffort: baseEffort } : {}),
      maxSteps,
      timeoutMs,
      overridden: false,
    }
  }

  const enabled = override.enabled ?? baseEnabled
  const provider = (override.provider ?? baseProvider).trim()
  const model = (override.model ?? baseModel).trim()
  const effort = (override.reasoningEffort !== undefined ? override.reasoningEffort : baseEffort).trim()

  return {
    enabled,
    provider,
    model,
    ...(effort !== '' ? { reasoningEffort: effort } : {}),
    maxSteps,
    timeoutMs,
    overridden: true,
  }
}

export function isAdvisorReady(config: Pick<AdvisorEffectiveConfig, 'enabled' | 'provider' | 'model'>): boolean {
  return config.enabled && config.provider.trim() !== '' && config.model.trim() !== ''
}

export type ParsedAdvisorCommand =
  | { kind: 'status' }
  | { kind: 'reset' }
  | {
    kind: 'set'
    patch: {
      enabled?: boolean
      provider?: string
      model?: string
      reasoningEffort?: string
    }
  }
  | { kind: 'invalid'; usage: string }

export const ADVISOR_COMMAND_USAGE =
  'Usage: /advisor [status | on | off | reset | effort <level|default> | <provider>/<model> [effort]]'

export function parseAdvisorCommand(rawInput: string): ParsedAdvisorCommand {
  const trimmed = rawInput.trim()
  if (trimmed === '' || trimmed === 'status') {
    return { kind: 'status' }
  }

  const tokens = trimmed.split(/\s+/u)
  const first = tokens[0] ?? ''

  if (tokens.length === 1) {
    if (first === 'on') return { kind: 'set', patch: { enabled: true } }
    if (first === 'off') return { kind: 'set', patch: { enabled: false } }
    if (first === 'reset') return { kind: 'reset' }
  }

  if (first === 'effort') {
    if (tokens.length !== 2) return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
    const level = tokens[1]!.trim()
    if (level === '') return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
    return {
      kind: 'set',
      patch: { reasoningEffort: level === 'default' ? '' : level },
    }
  }

  if (tokens.length > 2) {
    return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
  }

  const slashIdx = first.indexOf('/')
  if (slashIdx <= 0 || slashIdx >= first.length - 1) {
    return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
  }

  const provider = first.slice(0, slashIdx).trim()
  const model = first.slice(slashIdx + 1).trim()
  if (provider === '' || model === '') {
    return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
  }

  const effortArg = tokens[1]?.trim()
  if (effortArg !== undefined && effortArg === '') {
    return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
  }

  return {
    kind: 'set',
    patch: {
      enabled: true,
      provider,
      model,
      ...(effortArg !== undefined ? { reasoningEffort: effortArg === 'default' ? '' : effortArg } : {}),
    },
  }
}

export function formatAdvisorToggleCommand(enabled: boolean): string {
  return enabled ? '/advisor on' : '/advisor off'
}

export function formatAdvisorModelCommand(provider: string, model: string, effort?: string): string {
  const trimmedEffort = effort?.trim()
  return trimmedEffort
    ? `/advisor ${provider}/${model} ${trimmedEffort}`
    : `/advisor ${provider}/${model}`
}

export function formatAdvisorEffortCommand(effort?: string): string {
  const trimmed = effort?.trim()
  return `/advisor effort ${trimmed && trimmed.length > 0 ? trimmed : 'default'}`
}

export function formatAdvisorResetCommand(): string {
  return '/advisor reset'
}
