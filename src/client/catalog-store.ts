import type { ClientContext, HostObservable, ModelCatalog } from './dsh-client-types.d.ts'

export interface CatalogStoreState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  catalog: ModelCatalog | null
  error: string | null
}

export interface CatalogStore extends HostObservable<CatalogStoreState> {
  refresh(): void
  dispose(): void
}

export function createCatalogStore(ctx: ClientContext): CatalogStore {
  let state: CatalogStoreState = {
    status: 'idle',
    catalog: null,
    error: null,
  }
  const listeners = new Set<() => void>()
  let generation = 0
  let disposed = false
  let loading = false

  const emit = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }

  const load = async (): Promise<void> => {
    if (disposed || loading) return
    loading = true
    const currentGen = ++generation
    state = {
      status: 'loading',
      catalog: state.catalog,
      error: null,
    }
    emit()

    try {
      const response = await ctx.remote.session.modelCatalog()
      if (disposed || currentGen !== generation) return
      if (response.ok) {
        state = {
          status: 'ready',
          catalog: response.value,
          error: null,
        }
      } else {
        state = {
          status: 'error',
          catalog: state.catalog,
          error: response.error.message,
        }
      }
    } catch (error: unknown) {
      if (disposed || currentGen !== generation) return
      state = {
        status: 'error',
        catalog: state.catalog,
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      loading = false
      if (!disposed) emit()
    }
  }

  const refresh = (): void => {
    if (disposed) return
    generation += 1
    loading = false
    void load()
  }

  void load()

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
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh,
    dispose: () => {
      disposed = true
      for (const dispose of disposers) {
        dispose()
      }
      listeners.clear()
    },
  }
}
