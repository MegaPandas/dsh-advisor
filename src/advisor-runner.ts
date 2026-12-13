import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  BlockAssembler,
  ReasoningEffortId,
  createToolResultMessage,
  type ContentBlock,
  type LlmRuntime,
  type RequestMessage,
  type TextBlock,
  type TokenUsage,
  type ToolCallBlock,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { advisorTools, describeCheck, runCheck } from './readonly-tools.ts'
import { isAdvisorReady, type AdvisorEffectiveConfig, type AdvisorPresentationMeta, type AdvisorTraceStep } from './shared.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    advisor: true
  }
}

export type AdvisorErrorCode =
  | 'ADVISOR_NOT_CONFIGURED'
  | 'ADVISOR_TIMEOUT'
  | 'ADVISOR_LLM_ERROR'
  | 'ADVISOR_EMPTY_RESPONSE'

export class AdvisorError extends HarnessError {
  constructor(message: string, code: AdvisorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

export interface AdvisorConsultationInput {
  question: string
  context?: string
  files?: string[]
  currentTurnPrompt?: string | null
  sessionId?: SessionId
}

export interface AdvisorProgressUpdate {
  step: number
  maxSteps: number
  currentAction: string
  steps: AdvisorTraceStep[]
}

export interface AdvisorConsultationResult extends AdvisorPresentationMeta {
  advice: string
}

export interface AdvisorRunnerDeps {
  llm: Pick<LlmRuntime, 'prepareCall'>
  pipeline: ToolExecutionPipeline
}

const ADVISOR_SYSTEM_PROMPT = [
  'You are an independent, read-only technical advisor providing a crisp second opinion to a primary coding agent.',
  '',
  'Your responsibilities:',
  '1. Verify claims and check for blind spots rather than agreeing with the caller\'s assumptions.',
  '2. Use the available read-only tools to check the brief when needed. Rely on the supplied context for Git changes. Identify any evidence you could not verify.',
  '3. Surface concrete risks, counterexamples, missed constraints, or simpler alternatives, citing exact file paths and line numbers you observed.',
  '4. Keep your final recommendation concise and high-signal (~300-700 tokens): lead with your direct verdict, then key risks/evidence, then concrete next steps.',
  '',
  'File checks:',
  '- Read a small, relevant range with limit. Use line numbers from the brief or grep matches when available. Otherwise start at line 1.',
  '- Never guess a large offset to discover file length or read the tail. For the last N lines, use offset=max(1, totalLines - N + 1). If the length is unknown and another round will be available, read with limit=1 to get the line count.',
  '- If more evidence is needed, follow the suggested continuation offset. If the output was cut off, resume from the last visible line with a smaller limit. Stop at end of file.',
  '',
  'Constraints:',
  '- You are strictly read-only. Never claim to have edited files or executed tests/builds.',
  '- Do not invent file paths, symbol names, or behaviors you did not observe in the brief or tool outputs.',
].join('\n')

export function buildAdvisorUserBrief(input: AdvisorConsultationInput): string {
  const sections: string[] = []

  if (input.currentTurnPrompt && input.currentTurnPrompt.trim() !== '') {
    sections.push(`## Current User Request\n${input.currentTurnPrompt.trim()}`)
  }

  sections.push(`## Question for Advisor\n${input.question.trim()}`)

  if (input.context && input.context.trim() !== '') {
    sections.push(`## Context & Constraints Provided by Primary Agent\n${input.context.trim()}`)
  }

  if (input.files && input.files.length > 0) {
    const uniqueFiles = [...new Set(input.files.map((f) => f.trim()).filter(Boolean))]
    if (uniqueFiles.length > 0) {
      sections.push(`## Suggested Files / Entry Points\n${uniqueFiles.map((f) => `- ${f}`).join('\n')}`)
    }
  }

  return sections.join('\n\n')
}

function mergeUsage(
  acc: { inputTokens: number; outputTokens: number; reasoningTokens: number; cacheReadTokens: number; seen: boolean },
  usage: TokenUsage | undefined,
): void {
  if (!usage) return
  acc.seen = true
  acc.inputTokens += usage.inputTokens
  acc.outputTokens += usage.outputTokens
  acc.reasoningTokens += usage.reasoningTokens ?? 0
  acc.cacheReadTokens += usage.cacheReadTokens ?? 0
}

function extractText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim()
}

async function runSingleLlmTurn(
  llm: AdvisorRunnerDeps['llm'],
  config: AdvisorEffectiveConfig,
  messages: RequestMessage[],
  tools: ToolSchema[],
  lastInspection: boolean,
  sessionId: SessionId | undefined,
  signal: AbortSignal,
): Promise<BlockAssembler> {
  const assembler = new BlockAssembler()
  try {
    const prepared = await llm.prepareCall({
      provider: config.provider,
      model: config.model,
      ...(config.reasoningEffort ? { reasoningEffort: ReasoningEffortId(config.reasoningEffort) } : {}),
    }, signal)
    const stream = prepared.stream({
      ...prepared.config,
      messages: [...messages],
      system: lastInspection
        ? ADVISOR_SYSTEM_PROMPT + '\nThis is the last inspection round. Only request evidence you can use directly. Skip probes that require a follow-up read.'
        : ADVISOR_SYSTEM_PROMPT,
      ...(tools.length ? { tools } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      purpose: 'advisor',
      signal,
    })
    for await (const chunk of stream) {
      signal.throwIfAborted()
      assembler.push(chunk)
    }
    signal.throwIfAborted()
  } catch (error: unknown) {
    signal.throwIfAborted()
    const message = error instanceof Error ? error.message : String(error)
    throw new AdvisorError(`Advisor request failed: ${message}`, 'ADVISOR_LLM_ERROR', { cause: error })
  }

  const { finish } = assembler
  if (finish.kind === 'aborted' || finish.kind === 'error') {
    throw new AdvisorError(`Advisor model error: ${finish.failure.message}`, 'ADVISOR_LLM_ERROR')
  }
  if (finish.kind === 'max-tokens' && extractText(assembler.blocks())) {
    throw new AdvisorError('Advisor reached its output limit before finishing the answer', 'ADVISOR_LLM_ERROR')
  }
  return assembler
}

export async function runAdvisorConsultation(
  deps: AdvisorRunnerDeps,
  config: AdvisorEffectiveConfig,
  input: AdvisorConsultationInput,
  outerExec: ToolRunContext,
  onProgress?: (progress: AdvisorProgressUpdate) => void,
): Promise<AdvisorConsultationResult> {
  if (!isAdvisorReady(config)) {
    throw new AdvisorError('Advisor is not enabled or missing provider/model configuration', 'ADVISOR_NOT_CONFIGURED')
  }

  const startedAt = Date.now()
  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timeoutController.abort(new AdvisorError(
      `Advisor request timed out after ${config.timeoutMs}ms`,
      'ADVISOR_TIMEOUT',
    ))
  }, config.timeoutMs)
  const combinedSignal = AbortSignal.any([outerExec.signal, timeoutController.signal])

  const trace: AdvisorTraceStep[] = []
  const usageAcc = {
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    seen: false,
  }

  const messages: RequestMessage[] = [
    {
      role: 'user',
      content: [{ type: 'text', text: buildAdvisorUserBrief(input) }],
    },
  ]

  try {
    let stepsUsed = 0
    let truncatedByMaxSteps = false
    let finalText = ''

    while (true) {
      combinedSignal.throwIfAborted()
      const tools = truncatedByMaxSteps ? [] : advisorTools(outerExec)
      const step = truncatedByMaxSteps ? stepsUsed : stepsUsed + 1
      onProgress?.({
        step,
        maxSteps: config.maxSteps,
        currentAction: truncatedByMaxSteps ? 'synthesizing' : stepsUsed === 0 ? 'consulting' : 'analyzing',
        steps: [...trace],
      })

      const lastInspection = tools.length > 0 && step === config.maxSteps
      const turn = await runSingleLlmTurn(deps.llm, config, messages, tools, lastInspection, input.sessionId, combinedSignal)
      mergeUsage(usageAcc, turn.usage)
      const blocks = turn.blocks()
      const toolCalls = blocks.filter((b): b is ToolCallBlock => b.type === 'tool-call')
      if (!toolCalls.length) {
        finalText = extractText(blocks)
        break
      }
      if (!tools.length) {
        throw new AdvisorError('Advisor requested tools during a tool-free response', 'ADVISOR_LLM_ERROR')
      }

      // Keep adapter replay data aligned with the original blocks in private history.
      messages.push(turn.message({
        provider: config.provider,
        model: config.model,
        ...(turn.replayState !== undefined ? { replayState: turn.replayState } : {}),
      }))
      for (const call of toolCalls) {
        combinedSignal.throwIfAborted()
        const { summary, args } = describeCheck(call)
        onProgress?.({
          step,
          maxSteps: config.maxSteps,
          currentAction: `${call.name} · ${summary}`,
          steps: [...trace],
        })
        const result = await runCheck(deps.pipeline, outerExec, call, args, combinedSignal)
        trace.push({ tool: call.name, summary, ok: result.ok })
        messages.push(createToolResultMessage({
          callId: call.id,
          content: [{ type: 'text', text: result.output }],
          isError: !result.ok,
        }))
      }

      stepsUsed += 1
      if (stepsUsed >= config.maxSteps) {
        truncatedByMaxSteps = true
        messages.push({
          role: 'user',
          content: [{
            type: 'text',
            text: 'Read-only inspection step limit reached. Synthesize your final concise advice from the evidence gathered so far.',
          }],
        })
      }
    }

    if (finalText === '') {
      throw new AdvisorError(
        `Advisor (${config.provider}/${config.model}) returned an empty response (reasoning may have exhausted output tokens)`,
        'ADVISOR_EMPTY_RESPONSE',
      )
    }

    return {
      advice: finalText,
      provider: config.provider,
      model: config.model,
      ...(config.reasoningEffort !== undefined ? { reasoningEffort: config.reasoningEffort } : {}),
      stepsUsed,
      maxSteps: config.maxSteps,
      durationMs: Date.now() - startedAt,
      truncatedByMaxSteps,
      trace,
      ...(usageAcc.seen
        ? {
          usage: {
            inputTokens: usageAcc.inputTokens,
            outputTokens: usageAcc.outputTokens,
            ...(usageAcc.reasoningTokens > 0 ? { reasoningTokens: usageAcc.reasoningTokens } : {}),
            ...(usageAcc.cacheReadTokens > 0 ? { cacheReadTokens: usageAcc.cacheReadTokens } : {}),
          },
        }
        : {}),
    }
  } finally {
    clearTimeout(timer)
  }
}
