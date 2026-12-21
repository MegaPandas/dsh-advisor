import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AdvisorSourcePicker, SessionCliFields } from './AdvisorSourceFields.tsx'
import { AdvisorModelFields } from './AdvisorModelFields.tsx'
import {
  formatAdvisorEffortCommand,
  formatAdvisorModelCommand,
  formatAdvisorResetCommand,
  formatAdvisorSourceCommand,
  formatAdvisorToggleCommand,
  isAdvisorReady,
  mergeAdvisorConfig,
  type AdvisorGlobalDefaults,
} from '../shared.ts'
import type { CatalogStoreState } from './catalog-store.ts'
import type {
  ComposerSlotCommonProps,
  ConfigFormSnapshot,
  ModelCatalogModel,
  TranslateFn,
} from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

export interface AdvisorComposerInjected {
  watchCatalog: () => () => void
  useAdvisorConfig: <S>(selector: (s: ConfigFormSnapshot<AdvisorGlobalDefaults>) => S) => S
  useAdvisorCatalog: <S>(selector: (s: CatalogStoreState) => S) => S
  runCommand: (line: string) => Promise<string | null>
  refreshCatalog: () => void
}

export type AdvisorComposerPillProps = ComposerSlotCommonProps & AdvisorComposerInjected & {
  t: TranslateFn<AdvisorLocaleKey>
}

interface PopoverPosition {
  right: number
  bottom?: number
  top?: number
  maxHeight: number
}

export function AdvisorComposerPill(props: AdvisorComposerPillProps) {
  const { t } = props
  const globalSnap = props.useAdvisorConfig((s) => s)
  const catalogSnap = props.useAdvisorCatalog((s) => s)
  const sessionOverride = props.useProjection('dsh-advisor:state')
  const mainSelectionProj = props.useProjection('modelSelection')

  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pos, setPos] = useState<PopoverPosition | null>(null)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const dialogId = useId()

  const effective = useMemo(
    () => mergeAdvisorConfig(globalSnap.value, sessionOverride),
    [globalSnap.value, sessionOverride],
  )
  const ready = isAdvisorReady(effective)
  const { source } = effective
  const needsCatalog = source === 'dsh' && globalSnap.status === 'ready' && (open || ready)
  useEffect(() => needsCatalog ? props.watchCatalog() : undefined, [needsCatalog, props.watchCatalog])

  const selectedModelMeta: ModelCatalogModel | undefined = useMemo(() => {
    if (!catalogSnap.catalog || !effective.provider || !effective.model) return undefined
    return catalogSnap.catalog.groups
      .find((g) => g.id === effective.provider)
      ?.models.find((m) => m.id === effective.model)
  }, [catalogSnap.catalog, effective.provider, effective.model])

  const activeMainModel = mainSelectionProj?.next ?? mainSelectionProj?.lastUsed ?? catalogSnap.catalog?.default ?? null

  const showSameModelWarning = useMemo(() => {
    if (effective.source !== 'dsh' || !ready || activeMainModel === null) return false
    if (effective.provider !== activeMainModel.provider || effective.model !== activeMainModel.model) {
      return false
    }
    const efforts = selectedModelMeta?.reasoning?.efforts ?? []
    if (efforts.length === 0) return true
    const defaultEffort = selectedModelMeta?.reasoning?.defaultEffort
    const advisorEffort = effective.reasoningEffort ?? defaultEffort
    const mainEffort = activeMainModel.reasoningEffort ?? defaultEffort
    const advisorRank = advisorEffort ? efforts.findIndex((e) => e.id === advisorEffort) : -1
    const mainRank = mainEffort ? efforts.findIndex((e) => e.id === mainEffort) : -1
    return advisorRank <= mainRank
  }, [ready, activeMainModel, effective.source, effective.provider, effective.model, effective.reasoningEffort, selectedModelMeta])

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const updatePosition = (): void => {
      const btn = triggerRef.current
      if (!btn || !popoverRef.current) return
      const rect = btn.getBoundingClientRect()
      const margin = 12
      const width = popoverRef.current.offsetWidth
      const right = Math.max(margin, Math.min(window.innerWidth - rect.right, window.innerWidth - width - margin))
      const above = rect.top
      const below = window.innerHeight - rect.bottom
      const maxHeight = Math.max(above, below) - margin - 8
      setPos(above >= below
        ? { right, maxHeight, bottom: window.innerHeight - rect.top + 8 }
        : { right, maxHeight, top: rect.bottom + 8 })
    }
    updatePosition()
    popoverRef.current?.focus({ preventScroll: true })
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: Event): void => {
      const { target } = event
      if (target instanceof Node && (triggerRef.current?.contains(target) || popoverRef.current?.contains(target))) {
        return
      }
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const dispatchCommand = async (line: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const failure = await props.runCommand(line)
      if (failure !== null) setError(failure)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const modelName = selectedModelMeta?.name ?? effective.model
  const effort = effective.reasoningEffort ?? ''
  const effortName = selectedModelMeta?.reasoning?.efforts.find(e => e.id === effort)?.name ?? effort
  const missing = source === 'dsh' && ready && catalogSnap.status === 'ready' && !selectedModelMeta
  const label = !effective.enabled ? t('pill.off')
    : source !== 'dsh' ? t(`source.${source}`)
      : !ready ? t('pill.choose')
        : missing ? t('pill.missing') : modelName
  const title = [t('popover.title'), label, ready && source !== 'dsh' && modelName, ready && effortName].filter(Boolean).join(' · ')

  return (
    <>
      <button ref={triggerRef} type="button" className="dsh-advisor-pill"
        data-state={!effective.enabled ? 'off' : !ready || missing ? 'missing' : 'ready'}
        aria-label={title} title={title} aria-expanded={open} aria-haspopup="dialog"
        aria-controls={open ? dialogId : undefined} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5.5 14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-5l-5.5 3.5z" />
          <path d="M6 7h8m-8 3h5" />
        </svg>
        <span className="dsh-advisor-pill-label">{t('tool.title')} · {label}</span>
        {ready && !missing && effortName && <span className="dsh-advisor-effort">{effortName}</span>}
      </button>
      {open && createPortal(
        <div ref={popoverRef} id={dialogId} tabIndex={-1} className="dsh-advisor-popover"
          role="dialog" aria-label={t('popover.title')} style={pos ?? undefined}>
          <label className="dsh-advisor-row dsh-advisor-heading">
            <span>
              <strong>{t('popover.title')}</strong>
              <span className="dsh-advisor-hint">
                {effective.overridden ? t('popover.session') : t('popover.inherited')}
              </span>
            </span>
            <input type="checkbox" className="dsh-advisor-switch" role="switch" aria-label={t('popover.toggle')}
              checked={effective.enabled} disabled={busy}
              onChange={e => { void dispatchCommand(formatAdvisorToggleCommand(e.target.checked)) }} />
          </label>
          <AdvisorSourcePicker t={t} source={source} disabled={busy}
            onChange={value => { void dispatchCommand(formatAdvisorSourceCommand(value)) }} />
          {source === 'dsh' ? (
            <AdvisorModelFields session t={t} catalog={catalogSnap} provider={effective.provider} model={effective.model}
              selected={selectedModelMeta} effort={effort} disabled={busy} refresh={props.refreshCatalog}
              onModel={(provider, model, nextEffort) => {
                void dispatchCommand(formatAdvisorModelCommand(provider, model, nextEffort || 'default'))
              }}
              onEffort={value => { void dispatchCommand(formatAdvisorEffortCommand(value)) }} />
          ) : (
            <SessionCliFields key={JSON.stringify([props.sessionId, source, effective.model, effort])}
              t={t} source={source} disabled={busy} profile={{ model: effective.model, reasoningEffort: effort }}
              onChange={profile => { void dispatchCommand(formatAdvisorSourceCommand(source, profile)) }} />
          )}
          {!effective.enabled && <p className="dsh-advisor-hint">{t('popover.offHint')}</p>}
          {effective.enabled && !ready && <p className="dsh-advisor-warn">{t('model.required')}</p>}
          {showSameModelWarning && !missing && (
            <p className="dsh-advisor-warn" role="status">{t('popover.sameModelWarn')}</p>
          )}
          {error && <p className="dsh-advisor-error" role="alert">{error}</p>}
          {effective.overridden && (
            <button type="button" className="dsh-advisor-btn" disabled={busy}
              onClick={() => { void dispatchCommand(formatAdvisorResetCommand()) }}>
              {t('popover.reset')}
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
