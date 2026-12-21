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
import z from '@deepseek-ai/schemastery'
import { createAdvisorPipeline } from './readonly-tools.ts'
import { AdvisorError, runAdvisorConsultation } from './advisor-runner.ts'
import {
  ADVISOR_COMMAND_HINT,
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
  advisorSources,
  applyAdvisorCommand,
  advisorProgressRecordSchema,
  advisorSessionOverrideSchema,
  advisorTurnPromptStateSchema,
  isAdvisorReady,
  mergeAdvisorConfig,
  parseAdvisorCommand,
  type AdvisorEffectiveConfig,
  type AdvisorGlobalDefaults,
  type AdvisorProgressMap,
  type AdvisorPresentationMeta,
  type AdvisorSource,
  type CliProfile,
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
  source: Volatile<AdvisorSource>
  codex: Volatile<CliProfile>
  agy: Volatile<CliProfile>
  enabled: Volatile<boolean>
  provider: Volatile<string>
  model: Volatile<string>
  reasoningEffort: Volatile<string>
  maxSteps: Volatile<number>
  timeoutMs: Volatile<number>
}

const cliProfile = () => z.object({
  model: z.string().default(''),
  reasoningEffort: z.string().default(''),
}).default({ model: '', reasoningEffort: '' }).volatile()

export const Config = z.object({
  source: z.union([...advisorSources]).default('dsh').volatile(),
  codex: cliProfile(),
  agy: cliProfile(),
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
    source: config.source.get(),
    codex: config.codex.get(),
    agy: config.agy.get(),
    enabled: config.enabled.get(),
    provider: config.provider.get(),
    model: config.model.get(),
    reasoningEffort: config.reasoningEffort.get(),
    maxSteps: config.maxSteps.get(),
    timeoutMs: config.timeoutMs.get(),
  }
}

function formatEffectiveStatus(effective: AdvisorEffectiveConfig): string {
  const scopeLabel = effective.overridden ? 'session override' : 'global default'
  const statusLabel = effective.enabled ? 'on' : 'off'
  const model = effective.source === 'dsh'
    ? effective.provider && effective.model ? `${effective.provider}/${effective.model}` : '(no model selected)'
    : `${effective.source} · ${effective.model || 'CLI default'}`
  const effort = effective.reasoningEffort ? ` (${effective.reasoningEffort})` : ''
  return `advisor ${statusLabel} · ${model}${effort} · ${scopeLabel}`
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
    stateVersion: 2,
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

  // DSH passes the same frozen arguments to execute and presentationMeta.
  // Keep UI data out of the value returned to programmatic tool callers.
  const presentation = new WeakMap<object, AdvisorPresentationMeta>()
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
      schema: { type: 'string' },
      render: (_args, advice) => [{ type: 'text', text: advice }],
      presentationMeta: args => presentation.get(args) ?? null,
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
      const currentTurnPrompt = turnPromptHandle.stateOf(session).prompt
      const callId = String(exec.callId)
      const startedAt = Date.now()
      const route = {
        source: effective.source, provider: effective.provider, model: effective.model,
        ...(effective.reasoningEffort ? { reasoningEffort: effective.reasoningEffort } : {}),
      }
      const report = (record: AdvisorProgressRecord) => {
        try {
          appendPluginRecord(session, RECORD_PROGRESS, record)
        } catch (error) {
          // The session may close while a cancelled call is draining.
          if (!exec.signal.aborted) console.warn('Cannot record advisor progress', error)
        }
      }
      try {
        const result = await runAdvisorConsultation(
          { llm: ctx.llm, pipeline }, effective, { ...args, question, currentTurnPrompt }, exec,
          progress => report({ status: 'running', entry: { callId, ...route, ...progress } }),
        )
        const { advice, ...details } = result
        presentation.set(args, { ...route, ...details, durationMs: Date.now() - startedAt })
        return advice
      } catch (error) {
        presentation.set(args, {
          ...route, durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : String(error),
        })
        exec.signal.throwIfAborted()
        if (error instanceof AdvisorError && error.code === 'ADVISOR_TIMEOUT') throw error
        throw new AdvisorError('Advisor consultation failed', 'ADVISOR_FAILED')
      } finally {
        report({ status: 'done', callId })
      }
    },
  })

  // The success projector does not run on errors.
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.definition !== advisorTool) return next()
    const result = await next()
    if (!result.isError) return result
    const meta = presentation.get(exec.arguments as object)
    return meta ? { ...result, meta } : result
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
      input: { hint: ADVISOR_COMMAND_HINT },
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
        const defaults = readGlobalDefaults(config)
        const active = current.source ?? defaults.source ?? 'dsh'
        const next = applyAdvisorCommand(current, active, parsed)
        const target = mergeAdvisorConfig(defaults, next)
        if (target.source === 'dsh' && parsed.kind === 'set' && (parsed.patch.model || parsed.patch.reasoningEffort)
          && target.provider && target.model) {
          try {
            const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
            if (target.reasoningEffort && !info.reasoning?.efforts.some(e => e.id === target.reasoningEffort)) {
              if (parsed.patch.reasoningEffort) {
                return {
                  kind: 'error',
                  text: `unsupported reasoning effort "${parsed.patch.reasoningEffort}" for ${target.provider}/${target.model}`,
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
