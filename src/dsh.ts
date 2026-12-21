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
import type { AdvisorEffectiveConfig, AdvisorPresentationMeta, AdvisorTraceStep } from './shared.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    advisor: true
  }
}

export interface AdvisorProgressUpdate {
  step?: number
  maxSteps?: number
  currentAction: string
  steps: AdvisorTraceStep[]
}

export interface DshResult {
  advice: string
  stepsUsed: number
  maxSteps: number
  truncatedByMaxSteps: boolean
  trace: AdvisorTraceStep[]
  usage?: AdvisorPresentationMeta['usage']
}

export interface DshDependencies {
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
  llm: DshDependencies['llm'],
  config: AdvisorEffectiveConfig,
  messages: RequestMessage[],
  tools: ToolSchema[],
  lastInspection: boolean,
  sessionId: SessionId | undefined,
  signal: AbortSignal,
): Promise<BlockAssembler> {
  const assembler = new BlockAssembler()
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

  const { finish } = assembler
  if (finish.kind === 'aborted' || finish.kind === 'error') {
    throw new Error(`Advisor model error: ${finish.failure.message}`)
  }
  if (finish.kind === 'max-tokens' && extractText(assembler.blocks())) {
    throw new Error('Advisor reached its output limit before finishing the answer')
  }
  return assembler
}

export async function runDsh(
  deps: DshDependencies,
  config: AdvisorEffectiveConfig,
  brief: string,
  outerExec: ToolRunContext,
  signal: AbortSignal,
  onProgress?: (progress: AdvisorProgressUpdate) => void,
): Promise<DshResult> {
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
      content: [{ type: 'text', text: brief }],
    },
  ]

  let stepsUsed = 0
  let truncatedByMaxSteps = false
  let finalText = ''

  while (true) {
    signal.throwIfAborted()
    const tools = truncatedByMaxSteps ? [] : advisorTools(outerExec)
    const step = truncatedByMaxSteps ? stepsUsed : stepsUsed + 1
    onProgress?.({
      step,
      maxSteps: config.maxSteps,
      currentAction: truncatedByMaxSteps ? 'synthesizing' : stepsUsed === 0 ? 'consulting' : 'analyzing',
      steps: [...trace],
    })

    const lastInspection = tools.length > 0 && step === config.maxSteps
    const turn = await runSingleLlmTurn(deps.llm, config, messages, tools, lastInspection, outerExec.agent?.id, signal)
    mergeUsage(usageAcc, turn.usage)
    const blocks = turn.blocks()
    const toolCalls = blocks.filter((b): b is ToolCallBlock => b.type === 'tool-call')
    if (!toolCalls.length) {
      finalText = extractText(blocks)
      break
    }
    if (!tools.length) {
      throw new Error('Advisor requested tools during a tool-free response')
    }

    // Keep adapter replay data aligned with the original blocks in private history.
    messages.push(turn.message({
      provider: config.provider,
      model: config.model,
      ...(turn.replayState !== undefined ? { replayState: turn.replayState } : {}),
    }))
    for (const call of toolCalls) {
      signal.throwIfAborted()
      const { summary, args } = describeCheck(call)
      onProgress?.({
        step,
        maxSteps: config.maxSteps,
        currentAction: `${call.name} · ${summary}`,
        steps: [...trace],
      })
      const result = await runCheck(deps.pipeline, outerExec, call, args, signal)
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

  return {
    advice: finalText,
    stepsUsed,
    maxSteps: config.maxSteps,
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
}
