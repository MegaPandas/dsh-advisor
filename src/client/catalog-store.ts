import type { ClientContext, HostObservable, ModelCatalog } from './dsh-client-types.d.ts'

export interface CatalogStoreState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  catalog: ModelCatalog | null
  error: string | null
}

export interface CatalogStore extends HostObservable<CatalogStoreState> {
  watch(): () => void
  refresh(): void
  dispose(): void
}

export function createCatalogStore(ctx: ClientContext): CatalogStore {
  let state: CatalogStoreState = { status: 'idle', catalog: null, error: null }
  const listeners = new Set<() => void>()
  let viewers = 0
  let stale = true
  let disposed = false

  const publish = (next: CatalogStoreState) => {
    state = next
    for (const listener of listeners) listener()
  }

  const load = async (): Promise<void> => {
    if (disposed || !viewers || !stale || state.status === 'loading') return
    stale = false
    publish({ status: 'loading', catalog: state.catalog, error: null })
    let next: CatalogStoreState
    try {
      const response = await ctx.remote.models.catalog()
      next = response.ok
        ? { status: 'ready', catalog: response.value, error: null }
        : { status: 'error', catalog: state.catalog, error: response.error.message }
    } catch (error) {
      next = { status: 'error', catalog: state.catalog, error: error instanceof Error ? error.message : String(error) }
    }
    if (disposed) return
    // An update during the request invalidates its response. Fetch once for all waiting views.
    if (stale) {
      state = { status: 'idle', catalog: null, error: null }
      if (viewers) return load()
    } else {
      publish(next)
    }
  }

  const refresh = (): void => {
    if (disposed || stale) return
    stale = true
    if (viewers) queueMicrotask(load)
  }

  const disposers = [
    ctx.on('connection/reset', refresh),
    ctx.remote.$on('llm/adapters-updated', refresh),
    ctx.remote.$on('llm/models-updated', refresh),
    ctx.remote.$on('settings/document-updated', refresh),
    ctx.remote.$on('credentials/record-updated', refresh),
    ctx.remote.$on('credentials/reference-updated', refresh),
  ]

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    watch() {
      viewers++
      void load()
      return () => { viewers-- }
    },
    refresh,
    dispose() {
      disposed = true
      for (const dispose of disposers) dispose()
      listeners.clear()
    },
  }
}
