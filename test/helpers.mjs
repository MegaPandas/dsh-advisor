import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import SessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'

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

export async function installServices(ctx) {
  await ctx.plugin(SessionData)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  ctx.tools.setRoot(new NativeToolRegistry())
}

export async function createSession(ctx, id, meta, seed) {
  const data = await ctx.sessionData.create(id, meta, { seed, inheritedEventCount: 0 })
  ctx.effect(() => () => data.close())
  const session = ctx.sessions.prepare(data, { mode: seed ? 'restore' : 'create' })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  return session
}
