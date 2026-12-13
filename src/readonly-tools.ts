import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId, type ToolCallBlock, type ToolSchema } from '@deepseek-ai/dsh-llm'
import { projectToolSchema, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

const READONLY_TOOLS = ['read', 'grep', 'glob']
const MAX_RESULT_CHARS = 16_000

export function createAdvisorPipeline(ctx: Context): ToolExecutionPipeline {
  // Recheck the declared definition at dispatch, with no interactive approval channel.
  return new ToolExecutionPipeline(ctx.isolate('approval'), {
    get(name, scope, step) {
      const tool = ctx.tools.get(name, scope)
      return tool && step?.declares(tool) ? tool : undefined
    },
  })
}

export function advisorTools(exec: ToolRunContext): ToolSchema[] {
  return READONLY_TOOLS.flatMap((name) => {
    const tool = exec.toolStep?.declarations.find(entry => entry.name === name)
    return tool ? [projectToolSchema(tool, true)] : []
  })
}

export function describeCheck(call: ToolCallBlock): { summary: string; args: unknown } {
  let args: unknown
  try {
    args = JSON.parse(call.arguments)
  } catch {
    // DSH validates malformed arguments and produces a tool error.
    args = call.arguments
  }
  let summary = call.name
  if (typeof args === 'object' && args !== null) {
    if (call.name === 'read' && 'file_path' in args && typeof args.file_path === 'string') {
      summary = args.file_path
      if ('offset' in args && typeof args.offset === 'number') summary += `:${args.offset}`
    } else if ('pattern' in args && typeof args.pattern === 'string') {
      summary = args.pattern
    }
  }
  return { summary, args }
}

export async function runCheck(
  pipeline: ToolExecutionPipeline,
  outer: ToolRunContext,
  call: ToolCallBlock,
  args: unknown,
  signal: AbortSignal,
): Promise<{ ok: boolean; output: string }> {
  if (!READONLY_TOOLS.includes(call.name) || !outer.toolStep?.declarations.some(entry => entry.name === call.name)) {
    return { ok: false, output: `Tool "${call.name}" is unavailable to the advisor.` }
  }

  const prepared = await pipeline.prepare({
    callId: ToolCallId(`${outer.callId}:${call.id}`),
    rootCallId: outer.rootCallId,
    parent: { token: outer.token, host: outer.host },
    agent: outer.agent,
    toolStep: outer.toolStep,
    name: call.name,
    arguments: args,
    signal,
  })
  const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  const result = await pipeline.complete(prepared.exec, dispatched)
  signal.throwIfAborted()
  const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  const output = text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n[Truncated. Request a narrower result.]`
    : text
  return { ok: !result.isError, output }
}
