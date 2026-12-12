import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export function registerRead(ctx, dir) {
  return ctx.tools.register(defineTool({
    name: 'read',
    description: 'Read a fixture file',
    parameters: { file_path: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    execute: ({ file_path }) => readFile(join(dir, file_path), 'utf8'),
  }))
}

export function createScriptedLlm(handlers, providers = [{ id: 'mock', name: 'Mock' }]) {
  const requests = []
  let callIndex = 0

  const resolveModelInfo = async (provider, model) => {
    const prov = providers.find((p) => p.id === provider)
    if (!prov) throw new Error(`Unknown provider "${provider}"`)
    const modelMeta = prov.models?.find((m) => m.id === model)
    if (prov.models && !modelMeta) throw new Error(`Unknown model "${model}"`)
    return {
      provider,
      id: model,
      name: modelMeta?.name ?? model,
      ...(modelMeta?.reasoning ? { reasoning: modelMeta.reasoning } : {}),
    }
  }

  return {
    requests,
    resolveModelInfo,
    async prepareCall(config, signal) {
      signal?.throwIfAborted?.()
      await resolveModelInfo(config.provider, config.model)
      return {
        config: Object.freeze({ ...config }),
        stream: (options) => this.stream(options),
      }
    },
    stream(options) {
      requests.push(options)
      const handler = handlers[callIndex++]
      if (!handler) {
        throw new Error(`Unexpected LLM call #${callIndex}`)
      }
      return handler(options)
    },
  }
}

export function makeSyntheticExec(signal) {
  return {
    callId: ToolCallId('outer-call-1'),
    rootCallId: ToolCallId('outer-call-1'),
    token: {},
    name: 'advisor',
    arguments: {},
    signal,
    deferContext() {},
    concludeTurn() {},
  }
}
