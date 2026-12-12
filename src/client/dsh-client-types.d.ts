import type { ReactNode } from 'react'
import type { Context as CordisContext } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent/types'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionViewValue } from '@deepseek-ai/dsh-session-projection/types'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import type {} from '../index.ts'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    modelSelection: {
      readonly lastUsed: ModelSelection | null
      readonly next: ModelSelection | null
    }
  }
}

export interface HostObservable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export type SnapshotSelectorHook<T> = <S>(
  selector: (snapshot: T) => S,
  equal?: (left: S, right: S) => boolean,
) => S

export type TranslateFn<Keys extends string = string> = (
  key: Keys,
  params?: Record<string, string | number>,
) => string

export interface ConfigFormSnapshot<T> {
  status: 'loading' | 'ready' | 'unavailable'
  value: T | undefined
  base: unknown
  user: unknown
  revision: number | undefined
  writable: boolean
}

export interface ConfigForm<T> {
  getSnapshot(): ConfigFormSnapshot<T>
  subscribe(listener: () => void): () => void
  mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number): Promise<boolean>
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
}

export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
}

export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

export interface ModelCatalog {
  readonly default: ModelSelection
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

export type RemoteResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message: string; readonly code: string } }

export interface PartialArgumentsView {
  text(key: string): string | undefined
}

export interface ToolArgsView {
  text(key: string): string | undefined
}

export interface PreparingToolCall {
  readonly phase: 'preparing'
  readonly callId: string
  readonly name: string
  readonly args: PartialArgumentsView
}

export interface StartedToolCall {
  readonly phase: 'start'
  readonly callId: string
  readonly name: string
  readonly argsRaw: string
  readonly args: ToolArgsView
  readonly time: number
}

export interface ToolResultNode {
  readonly kind: 'tool-result'
  readonly seq: number
  readonly time: number
  readonly callId: string
  readonly name: string
  readonly args: ToolArgsView
  readonly call: { readonly name: string; readonly argsRaw: string } | null
  readonly callTime: number | null
  readonly content: readonly ContentBlock[]
  readonly isError: boolean
  readonly error?: { readonly name: string; readonly code: string; readonly reason?: string }
  readonly meta?: unknown
}

export type UseDisclosure = () => {
  expanded: boolean
  setExpanded: (open: boolean) => void
  toggle: () => void
}

export type UseProjection = <K extends keyof import('@deepseek-ai/dsh-session-projection/types').SessionProjectionMap>(
  key: K,
) => SessionProjectionViewValue<import('@deepseek-ai/dsh-session-projection/types').SessionProjectionMap[K]> | undefined

export interface OpenFileOptions {
  readonly line?: number
}

export interface ComposerSlotCommonProps {
  sessionId: SessionId
  useProjection: UseProjection
}

export interface BundleConfigOwnerProps {
  view: 'page'
}

export interface ToolCallOwnerCommonProps {
  sessionId: SessionId
  useProjection: UseProjection
  useDisclosure: UseDisclosure
  callId: string
  toolName: string
  cwd?: string
  home?: string
  openFile: (path: string, options?: OpenFileOptions) => void
}

export type ToolCallViewProps = ToolCallOwnerCommonProps & (
  | { readonly phase: 'preparing'; readonly block: PreparingToolCall }
  | { readonly phase: 'start'; readonly block: StartedToolCall }
  | { readonly phase: 'result'; readonly block: ToolResultNode }
)

export interface ClientSlotRegistration<Props = unknown> {
  name: string
  id?: string
  key?: string
  order?: number
  locale?: string
  inject?: (scope?: any) => Record<string, unknown>
}

export interface ClientContext extends CordisContext {
  slots: {
    inject(slotName: string, register: () => () => void): () => void
    register<P>(spec: ClientSlotRegistration<P>, component: (props: P) => ReactNode): () => void
  }
  locale: {
    register(ns: string, dicts: Record<string, Record<string, string>>): () => void
    bind<Keys extends string = string>(ns: string): TranslateFn<Keys>
  }
  configForms: {
    get<T>(entryId: string): ConfigForm<T>
  }
  remote: {
    $on(event: string, listener: (...args: unknown[]) => void): () => void
    session: {
      modelCatalog(signal?: AbortSignal): Promise<RemoteResult<ModelCatalog>>
    }
    commands: {
      execute(sessionId: SessionId, line: string, attachments: readonly unknown[]): Promise<RemoteResult<unknown>>
    }
  }
  on(event: 'connection/reset', listener: () => void): () => void
}
