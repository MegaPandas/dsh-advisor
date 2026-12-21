import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { CONFIG_ENTRY_ID, PLUGIN_ID, TOOL_NAME, type AdvisorGlobalDefaults } from '../shared.ts'
import { AdvisorComposerPill } from './AdvisorComposerPill.tsx'
import { AdvisorSettingsCard } from './AdvisorSettingsCard.tsx'
import { AdvisorToolRow } from './AdvisorToolRow.tsx'
import { createCatalogStore } from './catalog-store.ts'
import type { ClientContext } from './dsh-client-types.d.ts'
import { en, NS, zh } from './locales.ts'
import cssText from './styles.css'

const STYLE_TAG_ID = `${PLUGIN_ID}/styles.css`

function injectPluginStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_TAG_ID)}]`) !== null) {
    return
  }
  const style = document.createElement('style')
  style.dataset.plugin = PLUGIN_ID
  style.dataset.pluginCss = STYLE_TAG_ID
  style.textContent = cssText
  document.head.appendChild(style)
}

export const inject = [
  'slots',
  'remote',
  'remote.models',
  'remote.commands',
  'locale',
  'configForms',
] as const

export function apply(ctx: ClientContext): void {
  injectPluginStyles()

  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-advisor: locales')

  const catalogStore = createCatalogStore(ctx)
  ctx.effect(() => () => { catalogStore.dispose() }, 'dsh-advisor: model catalog')

  const configForm = ctx.configForms.get<AdvisorGlobalDefaults>(CONFIG_ENTRY_ID)

  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: '@megapandas/dsh-advisor',
    locale: NS,
    inject: () => ({
      hooks: {
        advisorConfig: configForm,
        advisorCatalog: catalogStore,
      },
      watchCatalog: catalogStore.watch,
      refreshCatalog: catalogStore.refresh,
      saveSettings: async (next: AdvisorGlobalDefaults, expectedRevision: number | undefined) => {
        const ops: SettingsPathOpView[] = [
          { op: 'set', path: ['source'], value: next.source },
          { op: 'set', path: ['codex'], value: next.codex },
          { op: 'set', path: ['agy'], value: next.agy },
          { op: 'set', path: ['enabled'], value: next.enabled },
          { op: 'set', path: ['provider'], value: next.provider },
          { op: 'set', path: ['model'], value: next.model },
          { op: 'set', path: ['reasoningEffort'], value: next.reasoningEffort },
          { op: 'set', path: ['maxSteps'], value: next.maxSteps },
          { op: 'set', path: ['timeoutMs'], value: next.timeoutMs },
        ]
        return configForm.mutate(ops, expectedRevision)
      },
    }),
  }, AdvisorSettingsCard))

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: CONFIG_ENTRY_ID,
    order: 10,
    locale: NS,
    inject: (sessionId: SessionId) => ({
      hooks: {
        advisorConfig: configForm,
        advisorCatalog: catalogStore,
      },
      watchCatalog: catalogStore.watch,
      refreshCatalog: catalogStore.refresh,
      runCommand: async (line: string): Promise<string | null> => {
        const result = await ctx.remote.commands.execute(sessionId, line, [])
        if (!result.ok) return `${result.error.message} (${result.error.code})`
        if (result.value === undefined) return `Unknown command: ${line}`
        const execution = result.value as { result?: { kind?: string; text?: string } }
        if (execution.result?.kind === 'error') {
          return execution.result.text ?? 'Advisor command failed'
        }
        return null
      },
    }),
  }, AdvisorComposerPill))

  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: TOOL_NAME,
    locale: NS,
  }, AdvisorToolRow))
}
