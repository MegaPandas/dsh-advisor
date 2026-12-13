import type { Context, Volatile } from '@deepseek-ai/cordis'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import z from '@deepseek-ai/schemastery'
import { createAdvisorPipeline } from './readonly-tools.ts'
import { AdvisorError, runAdvisorConsultation, type AdvisorProgressUpdate } from './advisor-runner.ts'
import {
  COMMAND_NAME,
  DEFAULT_MAX_STEPS,
  DEFAULT_TIMEOUT_MS,
  MAX_MAX_STEPS,
  MAX_TIMEOUT_MS,
  MIN_MAX_STEPS,
  MIN_TIMEOUT_MS,
  PLUGIN_ID,
  PROJECTION_PROGRESS_KEY,
  PROJECTION_STATE_KEY,
  PROJECTION_TURN_PROMPT_KEY,
  RECORD_PROGRESS,
  RECORD_STATE,
  TOOL_NAME,
  advisorProgressMapSchema,
  advisorProgressRecordSchema,
  advisorSessionOverrideSchema,
  advisorTurnPromptStateSchema,
  isAdvisorReady,
  mergeAdvisorConfig,
  normalizeBoundedInt,
  parseAdvisorCommand,
  type AdvisorEffectiveConfig,
  type AdvisorGlobalDefaults,
  type AdvisorProgressMap,
  type AdvisorProgressRecord,
  type AdvisorSessionOverrideState,
} from './shared.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [RECORD_STATE]: AdvisorSessionOverrideState
    [RECORD_PROGRESS]: AdvisorProgressRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    [PROJECTION_STATE_KEY]: AdvisorSessionOverrideState
    [PROJECTION_PROGRESS_KEY]: SessionProjectionSummaryExcluded<AdvisorProgressMap>
  }
}

export const name = PLUGIN_ID

export const inject = [
  'tools',
  'llm',
  'systemPrompt',
  'sessionProjections',
] as const

export interface Config {
  enabled: Volatile<boolean>
  provider: Volatile<string>
  model: Volatile<string>
  reasoningEffort: Volatile<string>
  maxSteps: Volatile<number>
  timeoutMs: Volatile<number>
}

export const Config = z.object({
  enabled: z.boolean().default(false).volatile().description('Enable advisor by default for new sessions'),
  provider: z.string().default('').volatile().description('Default advisor provider id'),
  model: z.string().default('').volatile().description('Default advisor model id'),
  reasoningEffort: z.string().default('').volatile().description('Default advisor reasoning effort (empty uses model default)'),
  maxSteps: z.number().step(1).min(MIN_MAX_STEPS).max(MAX_MAX_STEPS).default(DEFAULT_MAX_STEPS).volatile()
    .description('Maximum read-only inspection steps per advisor consultation'),
  timeoutMs: z.number().step(1000).min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).default(DEFAULT_TIMEOUT_MS).volatile()
    .description('Timeout budget in milliseconds for one advisor consultation'),
})

const MAIN_MODEL_ADVISOR_GUIDANCE = [
  '## Advisor Tool (`advisor`)',
  'You have access to a read-only second-opinion `advisor` tool backed by a configured advisor model.',
  '',
  'When to consult `advisor` proactively:',
  '- Before committing to a high-cost architectural or schema trade-off.',
  '- When debugging hits a dead end or you suspect a hidden assumption/blind spot.',
  '- Before or right after a high-risk change (data migration, concurrency, auth/permissions, or public contract change).',
  '- Whenever the user explicitly asks you to consult or review with the advisor.',
  '',
  'Discipline:',
  '- Do not call `advisor` for trivial edits, simple lookups, or questions directly answerable by running a quick check.',
  '- Ask one well-framed question with concrete constraints, rejected attempts, runtime errors not on disk, and key `files` hints; avoid ping-ponging follow-up calls on the same sub-problem.',
  '- The advisor receives the current user request and can use available read-only file tools. Include relevant Git diffs and status in the brief. Evaluate its advice critically before acting.',
].join('\n')

function extractHumanMessageText(content: readonly { type: string; text?: string }[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      const trimmed = block.text.trim()
      if (trimmed !== '') parts.push(trimmed)
    }
  }
  return parts.join('\n\n')
}

function readGlobalDefaults(config: Config): AdvisorGlobalDefaults {
  return {
    enabled: config.enabled.get() === true,
    provider: (config.provider.get() ?? '').trim(),
    model: (config.model.get() ?? '').trim(),
    reasoningEffort: (config.reasoningEffort.get() ?? '').trim(),
    maxSteps: normalizeBoundedInt(config.maxSteps.get(), DEFAULT_MAX_STEPS, MIN_MAX_STEPS, MAX_MAX_STEPS),
    timeoutMs: normalizeBoundedInt(config.timeoutMs.get(), DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
  }
}

function formatEffectiveStatus(effective: AdvisorEffectiveConfig): string {
  const scopeLabel = effective.overridden ? 'session override' : 'global default'
  const statusLabel = effective.enabled ? 'on' : 'off'
  const routeLabel = effective.provider && effective.model
    ? `${effective.provider}/${effective.model}${effective.reasoningEffort ? ` (${effective.reasoningEffort})` : ''}`
    : '(no model selected)'
  return `advisor ${statusLabel} · ${routeLabel} · ${scopeLabel}`
}

function sameProgressSteps(
  a: readonly { tool: string; summary: string; ok: boolean }[],
  b: readonly { tool: string; summary: string; ok: boolean }[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.tool !== b[i]!.tool || a[i]!.summary !== b[i]!.summary || a[i]!.ok !== b[i]!.ok) return false
  }
  return true
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  ctx.inject(['settings'], (settingsCtx) => {
    const disposePresentation = settingsCtx.settings.configure({ auto: false })
    settingsCtx.effect(() => disposePresentation, 'dsh-advisor: settings presentation')
  })

  const turnPromptHandle = await ctx.sessionProjections.register({
    key: PROJECTION_TURN_PROMPT_KEY,
    stateVersion: 1,
    stateSchema: advisorTurnPromptStateSchema,
    init: () => ({ turn: 0, prompt: null as string | null }),
    apply: (state, event: SessionEvent) => {
      if (event.type === 'turn/start') {
        return { turn: event.data.turn, prompt: null }
      }
      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        const text = extractHumanMessageText(event.data.content)
        if (text === '') return state
        return state.prompt === null
          ? { turn: state.turn, prompt: text }
          : state
      }
      return state
    },
  })

  const stateHandle: ProjectionHandle<AdvisorSessionOverrideState> = await ctx.sessionProjections.register({
    key: PROJECTION_STATE_KEY,
    stateVersion: 1,
    stateSchema: advisorSessionOverrideSchema,
    init: (): AdvisorSessionOverrideState => ({ hasOverride: false }),
    apply: (state, event: SessionEvent) => {
      const record = pluginRecordOf(event)
      if (record?.type !== RECORD_STATE) return state
      const parsed = advisorSessionOverrideSchema.safeParse(record.data)
      return parsed.success ? parsed.data : state
    },
    wire: {
      viewSchema: advisorSessionOverrideSchema,
      view: (state) => state,
    },
  })

  await ctx.sessionProjections.register({
    key: PROJECTION_PROGRESS_KEY,
    stateVersion: 1,
    stateSchema: advisorProgressMapSchema,
    init: (): AdvisorProgressMap => ({}),
    apply: (state, event: SessionEvent) => {
      if (event.type === 'turn/end') {
        return Object.keys(state).length === 0 ? state : {}
      }
      const record = pluginRecordOf(event)
      if (record?.type !== RECORD_PROGRESS) return state
      const parsed = advisorProgressRecordSchema.safeParse(record.data)
      if (!parsed.success) return state
      if (parsed.data.status === 'running') {
        return { ...state, [parsed.data.entry.callId]: parsed.data.entry }
      }
      if (!(parsed.data.callId in state)) return state
      const next = { ...state }
      delete next[parsed.data.callId]
      return next
    },
    wire: {
      viewSchema: advisorProgressMapSchema,
      view: (state) => state,
      summary: false,
    },
  })

  const resolveEffectiveConfig = (session: Session): AdvisorEffectiveConfig => {
    const defaults = readGlobalDefaults(config)
    const override = stateHandle.stateOf(session)
    return mergeAdvisorConfig(defaults, override)
  }

  const pipeline = createAdvisorPipeline(ctx)

  const advisorTool = defineTool({
    name: TOOL_NAME,
    description: [
      'Consult the configured read-only advisor model for a second opinion on architecture, debugging dead ends, or high-risk changes.',
      'The advisor sees the current user request and can use available read-only file tools. Supply relevant Git changes in context.',
    ].join(' '),
    parameters: {
      question: {
        type: 'string',
        required: true,
        description: 'Specific decision, failure, or review question for the advisor.',
      },
      context: {
        type: 'string',
        description: 'Constraints, rejected attempts, design options, relevant diffs, and runtime/build errors not on disk.',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional workspace-relative file paths or entry points for the advisor to inspect first.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          advice: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          model: { type: 'string', required: true },
          reasoningEffort: { type: 'string' },
          stepsUsed: { type: 'integer', required: true },
          maxSteps: { type: 'integer', required: true },
          durationMs: { type: 'integer', required: true },
          truncatedByMaxSteps: { type: 'boolean', required: true },
          trace: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                tool: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                ok: { type: 'boolean', required: true },
              },
            },
          },
          usage: {
            type: 'object',
            additionalProperties: false,
            properties: {
              inputTokens: { type: 'integer', required: true },
              outputTokens: { type: 'integer', required: true },
              reasoningTokens: { type: 'integer' },
              cacheReadTokens: { type: 'integer' },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.advice }],
      presentationMeta: (_args, value): JsonValue => ({
        provider: value.provider,
        model: value.model,
        ...(value.reasoningEffort !== undefined ? { reasoningEffort: value.reasoningEffort } : {}),
        stepsUsed: value.stepsUsed,
        maxSteps: value.maxSteps,
        durationMs: value.durationMs,
        truncatedByMaxSteps: value.truncatedByMaxSteps,
        trace: value.trace,
        ...(value.usage !== undefined ? { usage: value.usage } : {}),
      }),
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (exec.agent === undefined) {
        throw new AdvisorError('advisor requires an active agent session', 'ADVISOR_NOT_CONFIGURED')
      }
      const question = args.question.trim()
      if (question === '') {
        throw new AdvisorError('advisor question must not be empty', 'ADVISOR_NOT_CONFIGURED')
      }

      const session = exec.agent.session
      const effective = resolveEffectiveConfig(session)
      if (!isAdvisorReady(effective)) {
        throw new AdvisorError('advisor is disabled or missing provider/model configuration', 'ADVISOR_NOT_CONFIGURED')
      }

      const currentTurnPrompt = turnPromptHandle.stateOf(session).prompt
      const callId = String(exec.callId)

      let lastAction = ''
      let lastStep = -1
      let lastSteps: readonly { tool: string; summary: string; ok: boolean }[] = []

      const emitProgress = (progress: AdvisorProgressUpdate): void => {
        if (
          progress.currentAction === lastAction
          && progress.step === lastStep
          && sameProgressSteps(progress.steps, lastSteps)
        ) {
          return
        }
        lastAction = progress.currentAction
        lastStep = progress.step
        lastSteps = progress.steps
        try {
          appendPluginRecord(session, RECORD_PROGRESS, {
            status: 'running',
            entry: {
              callId,
              model: effective.model,
              ...(effective.reasoningEffort !== undefined ? { reasoningEffort: effective.reasoningEffort } : {}),
              step: progress.step,
              maxSteps: progress.maxSteps,
              currentAction: progress.currentAction,
              steps: progress.steps,
            },
          })
        } catch {
          // Progress records must never abort or fail the consultation itself.
        }
      }

      try {
        return await runAdvisorConsultation(
          { llm: ctx.llm, pipeline },
          effective,
          {
            question,
            ...(args.context !== undefined ? { context: args.context } : {}),
            ...(args.files !== undefined ? { files: args.files } : {}),
            currentTurnPrompt,
            sessionId: exec.agent.id,
          },
          exec,
          emitProgress,
        )
      } finally {
        try {
          appendPluginRecord(session, RECORD_PROGRESS, {
            status: 'done',
            callId,
          })
        } catch {
          // Session may already be closed or disposed on cancellation.
        }
      }
    },
  })

  // Unscoped catalog queries need the definition even before a session enables it.
  const visible = (scope?: object) => scope === undefined ||
    ('session' in scope && isAdvisorReady(resolveEffectiveConfig(scope.session as Session)))
  ctx.tools.include({
    get: (name, scope) => name === TOOL_NAME && visible(scope) ? advisorTool : undefined,
    getAll: scope => visible(scope) ? [advisorTool] : [],
  })

  ctx.systemPrompt.section({
    name: PLUGIN_ID,
    order: 3200,
    interpolate: false,
    text: (context) => {
      if (context.agent === undefined) return ''
      const declared = context.toolStep?.declares(advisorTool) ?? ctx.tools.get(TOOL_NAME, context.agent) === advisorTool
      return declared ? MAIN_MODEL_ADVISOR_GUIDANCE : ''
    },
  })

  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.commands.register({
      definitionId: CommandDefinitionId(PLUGIN_ID),
      name: COMMAND_NAME,
      description: 'Configure the read-only advisor for the current session',
      input: { hint: '[status|on|off|reset|effort <level|default>|<provider>/<model> [effort]]' },
      handler: async ({ agent, rawInput, signal }) => {
        const parsed = parseAdvisorCommand(rawInput)
        if (parsed.kind === 'invalid') {
          return { kind: 'error', text: parsed.usage }
        }

        if (parsed.kind === 'status') {
          return { kind: 'success', text: formatEffectiveStatus(resolveEffectiveConfig(agent.session)) }
        }

        if (parsed.kind === 'reset') {
          appendPluginRecord(agent.session, RECORD_STATE, { hasOverride: false })
          return { kind: 'success', text: `reset to ${formatEffectiveStatus(resolveEffectiveConfig(agent.session))}` }
        }

        const current = stateHandle.stateOf(agent.session)
        const { patch } = parsed
        const next: AdvisorSessionOverrideState = { ...current, ...patch, hasOverride: true }
        const target = mergeAdvisorConfig(readGlobalDefaults(config), next)
        if ((patch.model || patch.reasoningEffort) && target.provider && target.model) {
          try {
            const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
            if (target.reasoningEffort && !info.reasoning?.efforts.some(e => e.id === target.reasoningEffort)) {
              if (patch.reasoningEffort) {
                return {
                  kind: 'error',
                  text: `unsupported reasoning effort "${patch.reasoningEffort}" for ${target.provider}/${target.model}`,
                }
              }
              // Do not carry an incompatible session or global effort to a new model.
              next.reasoningEffort = ''
            }
          } catch (error: unknown) {
            signal.throwIfAborted()
            const message = error instanceof Error ? error.message : String(error)
            return { kind: 'error', text: `model "${target.provider}/${target.model}" unavailable: ${message}` }
          }
        }

        appendPluginRecord(agent.session, RECORD_STATE, next)
        const updated = resolveEffectiveConfig(agent.session)
        const missingModelHint = updated.enabled && !isAdvisorReady(updated)
          ? ' (select an advisor model in Settings or /advisor <provider>/<model>)'
          : ''
        return { kind: 'success', text: `${formatEffectiveStatus(updated)}${missingModelHint}` }
      },
    })
  })
}
