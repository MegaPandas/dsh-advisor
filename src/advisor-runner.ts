import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { runCli } from './cli.ts'
import { runDsh, type AdvisorProgressUpdate, type DshDependencies, type DshResult } from './dsh.ts'
import { isAdvisorReady, type AdvisorEffectiveConfig } from './shared.ts'

export type AdvisorErrorCode =
  | 'ADVISOR_NOT_CONFIGURED'
  | 'ADVISOR_TIMEOUT'
  | 'ADVISOR_LLM_ERROR'
  | 'ADVISOR_FAILED'
  | 'ADVISOR_CLI_ERROR'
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
}

function buildAdvisorUserBrief(input: AdvisorConsultationInput): string {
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

type ConsultationResult = DshResult | { advice: string }

export async function runAdvisorConsultation(
  deps: DshDependencies,
  config: AdvisorEffectiveConfig,
  input: AdvisorConsultationInput,
  outerExec: ToolRunContext,
  onProgress?: (progress: AdvisorProgressUpdate) => void,
): Promise<ConsultationResult> {
  if (!isAdvisorReady(config)) {
    throw new AdvisorError('Advisor is unavailable', 'ADVISOR_NOT_CONFIGURED')
  }

  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timeoutController.abort(new AdvisorError(
      `Advisor request timed out after ${config.timeoutMs}ms`,
      'ADVISOR_TIMEOUT',
    ))
  }, config.timeoutMs)
  const combinedSignal = AbortSignal.any([outerExec.signal, timeoutController.signal])

  try {
    combinedSignal.throwIfAborted()
    const brief = buildAdvisorUserBrief(input)
    let result: ConsultationResult
    if (config.source === 'dsh') {
      result = await runDsh(deps, config, brief, outerExec, combinedSignal, onProgress)
    } else {
      onProgress?.({ currentAction: 'consulting', steps: [] })
      const selection = { source: config.source, model: config.model, reasoningEffort: config.reasoningEffort }
      result = { advice: await runCli(selection, brief, outerExec.agent?.session.header.cwd, combinedSignal) }
    }
    combinedSignal.throwIfAborted()
    if (!result.advice.trim()) {
      throw new AdvisorError('Advisor returned an empty response', 'ADVISOR_EMPTY_RESPONSE')
    }
    return result
  } catch (error) {
    combinedSignal.throwIfAborted()
    if (error instanceof AdvisorError) throw error
    throw new AdvisorError(error instanceof Error ? error.message : String(error),
      config.source === 'dsh' ? 'ADVISOR_LLM_ERROR' : 'ADVISOR_CLI_ERROR', { cause: error })
  } finally {
    clearTimeout(timer)
  }
}
