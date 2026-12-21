import type { AdvisorPresentationMeta } from '../shared.ts'
import type { ToolCallViewProps, TranslateFn } from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

export type AdvisorToolRowProps = ToolCallViewProps & {
  t: TranslateFn<AdvisorLocaleKey>
}

function parseReadTarget(summary: string): { path: string; line?: number } {
  const match = /^(.*?):(\d+)(?:-\d+)?$/u.exec(summary)
  if (match && match[1]) {
    return { path: match[1], line: Number(match[2]) }
  }
  return { path: summary }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function readMeta(meta: unknown): Partial<AdvisorPresentationMeta> | undefined {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  return meta as Partial<AdvisorPresentationMeta>
}

export function AdvisorToolRow(props: AdvisorToolRowProps) {
  const { t, block, callId, openFile } = props
  const { expanded, toggle } = props.useDisclosure()
  const progress = props.useProjection('dsh-advisor:progress')?.[callId]
  const question = block.args.text('question')?.trim()
  const result = props.phase === 'result' ? props.block : undefined
  const meta = readMeta(result?.meta)
  const trace = result ? (Array.isArray(meta?.trace) ? meta.trace : []) : progress?.steps ?? []
  const advice = result?.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
  const error = result?.isError ? meta?.error || result.error?.reason || advice || t('tool.failed') : undefined

  const route = result ? meta : progress
  const summaryParts = [
    route?.source && t(`source.${route.source}`),
    route?.model,
    route?.reasoningEffort,
  ]
  if (result) {
    if (error) summaryParts.push(t('tool.failed'))
    if (trace.length) summaryParts.push(t('tool.checks', { count: trace.length }))
    if (typeof meta?.durationMs === 'number') summaryParts.push(formatDuration(meta.durationMs))
  } else {
    const { currentAction, step, maxSteps } = progress ?? {}
    if (step && maxSteps) summaryParts.push(`${step}/${maxSteps}`)
    summaryParts.push(currentAction === 'synthesizing' ? t('tool.synthesizing')
      : currentAction === 'analyzing' ? t('tool.analyzing')
        : !currentAction || currentAction === 'consulting' ? t('tool.consulting') : currentAction)
  }
  const summary = summaryParts.filter(Boolean).join(' · ')

  return (
    <div className="dsh-advisor-tool">
      <button type="button" className="dsh-advisor-tool-head" aria-expanded={expanded} onClick={toggle}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 3.5 4.5 4.5L6 12.5" />
        </svg>
        <strong>{t('tool.title')}</strong>
        {!result && <span className="dsh-advisor-pulse" aria-hidden="true" />}
        <span className="dsh-advisor-tool-summary" title={summary} data-error={!!error}>{summary}</span>
      </button>
      {expanded && (
        <div className="dsh-advisor-tool-body">
          {question && <div>
            <strong>{t('tool.question')}</strong>
            <p>{question}</p>
          </div>}
          {error ? <p className="dsh-advisor-error" role="alert">{error}</p> : advice && (
            <div>
              <strong>{t('tool.advice')}</strong>
              <p>{advice}</p>
            </div>
          )}
          {meta?.truncatedByMaxSteps && <p className="dsh-advisor-hint">{t('tool.truncated')}</p>}
          {trace.length > 0 && (
            <div>
              <strong>{t('tool.checks', { count: trace.length })}</strong>
              <ul className="dsh-advisor-trace">
                {trace.map((step, index) => {
                  const target = step.ok && (step.tool === 'read' || step.tool === 'read_file')
                    ? parseReadTarget(step.summary) : undefined
                  return (
                    <li key={index}>
                      <code>{step.tool}</code>
                      {target ? (
                        <button type="button" className="dsh-advisor-link"
                          onClick={() => openFile(target.path, target.line ? { line: target.line } : undefined)}>
                          {step.summary}
                        </button>
                      ) : <span>{step.summary}</span>}
                      {!step.ok && <span className="dsh-advisor-error">{t('tool.checkFailed')}</span>}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
