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
export const DEFAULT_TIMEOUT_MS = 600_000
export const MIN_TIMEOUT_MS = 5_000
export const MAX_TIMEOUT_MS = 1_800_000

export const advisorSources = ['dsh', 'codex', 'agy'] as const
export type AdvisorSource = typeof advisorSources[number]
const sourceSchema = z.enum(advisorSources)

const cliProfileSchema = z.object({ model: z.string(), reasoningEffort: z.string() })
export type CliProfile = z.infer<typeof cliProfileSchema>

export interface AdvisorGlobalDefaults {
  source: AdvisorSource
  codex: CliProfile
  agy: CliProfile
  enabled: boolean
  provider: string
  model: string
  reasoningEffort: string
  maxSteps: number
  timeoutMs: number
}

export type AdvisorSessionOverrideState = z.infer<typeof advisorSessionOverrideSchema>

export interface AdvisorEffectiveConfig {
  source: AdvisorSource
  enabled: boolean
  provider: string
  model: string
  reasoningEffort?: string
  maxSteps: number
  timeoutMs: number
  overridden: boolean
}

export const advisorSessionOverrideSchema = z.object({
  hasOverride: z.boolean(),
  enabled: z.boolean().optional(),
  source: sourceSchema.optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  codex: cliProfileSchema.partial().optional(),
  agy: cliProfileSchema.partial().optional(),
})

export const advisorTurnPromptStateSchema = z.object({
  turn: z.number(),
  prompt: z.string().nullable(),
})

const traceSchema = z.object({ tool: z.string(), summary: z.string(), ok: z.boolean() })
export type AdvisorTraceStep = z.infer<typeof traceSchema>

const routeSchema = z.object({
  source: sourceSchema,
  provider: z.string(),
  model: z.string(),
  reasoningEffort: z.string().optional(),
})

export const advisorProgressEntrySchema = routeSchema.extend({
  callId: z.string(),
  step: z.number().optional(),
  maxSteps: z.number().optional(),
  currentAction: z.string(),
  steps: z.array(traceSchema),
})

export const advisorProgressMapSchema = z.record(z.string(), advisorProgressEntrySchema)
export type AdvisorProgressMap = z.infer<typeof advisorProgressMapSchema>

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

export type AdvisorPresentationMeta = z.infer<typeof routeSchema> & {
  durationMs: number
  error?: string
  stepsUsed?: number
  maxSteps?: number
  truncatedByMaxSteps?: boolean
  trace?: AdvisorTraceStep[]
  usage?: {
    inputTokens: number
    outputTokens: number
    reasoningTokens?: number
    cacheReadTokens?: number
  }
}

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
  const session = override?.hasOverride ? override : undefined
  const source = session?.source ?? defaults?.source ?? 'dsh'
  const profile = source === 'dsh' ? {
    model: session?.model ?? defaults?.model,
    reasoningEffort: session?.reasoningEffort ?? defaults?.reasoningEffort,
  } : { ...defaults?.[source], ...session?.[source] }
  const effort = profile.reasoningEffort?.trim()
  return {
    enabled: session?.enabled ?? defaults?.enabled ?? false,
    source,
    provider: source === 'dsh' ? (session?.provider ?? defaults?.provider ?? '').trim() : '',
    model: profile.model?.trim() ?? '',
    ...(effort ? { reasoningEffort: effort } : {}),
    maxSteps: normalizeBoundedInt(defaults?.maxSteps, DEFAULT_MAX_STEPS, MIN_MAX_STEPS, MAX_MAX_STEPS),
    timeoutMs: normalizeBoundedInt(defaults?.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    overridden: !!session,
  }
}

export function isAdvisorReady(config: AdvisorEffectiveConfig): boolean {
  return config.enabled && (config.source !== 'dsh' || !!(config.provider && config.model))
}

export type ParsedAdvisorCommand =
  | { kind: 'status' }
  | { kind: 'reset' }
  | { kind: 'source'; source: AdvisorSource; profile?: CliProfile }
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

export const ADVISOR_COMMAND_HINT =
  '[status | on | off | reset | effort <level|default> | dsh | <provider>/<model> [effort] | codex|agy [model|default [effort]]]'
export const ADVISOR_COMMAND_USAGE = `Usage: /advisor ${ADVISOR_COMMAND_HINT}`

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

  if (first === 'dsh' && tokens.length === 1) return { kind: 'source', source: first }
  if (first === 'codex' || first === 'agy') {
    if (tokens.length === 1) return { kind: 'source', source: first }
    if (tokens.length > 3) return { kind: 'invalid', usage: ADVISOR_COMMAND_USAGE }
    const [, model, effort] = tokens
    return {
      kind: 'source',
      source: first,
      profile: {
        model: model === 'default' ? '' : model!,
        reasoningEffort: !effort || effort === 'default' ? '' : effort,
      },
    }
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

export function applyAdvisorCommand(
  current: AdvisorSessionOverrideState,
  source: AdvisorSource,
  command: Extract<ParsedAdvisorCommand, { kind: 'set' | 'source' }>,
): AdvisorSessionOverrideState {
  const next = { ...current, hasOverride: true }
  if (command.kind === 'source') {
    next.source = command.source
    next.enabled = true
    if (command.source !== 'dsh' && command.profile) next[command.source] = command.profile
    return next
  }
  const { patch } = command
  if (patch.model) return { ...next, ...patch, source: 'dsh' }
  if (source !== 'dsh' && patch.reasoningEffort !== undefined) {
    next[source] = { ...current[source], reasoningEffort: patch.reasoningEffort }
    return next
  }
  return { ...next, ...patch }
}

export function formatAdvisorSourceCommand(source: AdvisorSource, profile?: CliProfile): string {
  if (source === 'dsh' || !profile) return `/advisor ${source}`
  return `/advisor ${source} ${profile.model.trim() || 'default'} ${profile.reasoningEffort || 'default'}`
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
