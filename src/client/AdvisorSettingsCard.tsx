import { useEffect, useId, useState } from 'react'
import { AdvisorSourcePicker, CliModelFields, validCliModel } from './AdvisorSourceFields.tsx'
import { AdvisorModelFields } from './AdvisorModelFields.tsx'
import {
  DEFAULT_MAX_STEPS,
  DEFAULT_TIMEOUT_MS,
  MAX_MAX_STEPS,
  MAX_TIMEOUT_MS,
  MIN_MAX_STEPS,
  MIN_TIMEOUT_MS,
  normalizeBoundedInt,
  type AdvisorGlobalDefaults,
} from '../shared.ts'
import type { CatalogStoreState } from './catalog-store.ts'
import type {
  BundleConfigOwnerProps,
  ConfigFormSnapshot,
  TranslateFn,
} from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

export interface AdvisorSettingsInjected {
  watchCatalog: () => () => void
  useAdvisorConfig: <S>(selector: (s: ConfigFormSnapshot<AdvisorGlobalDefaults>) => S) => S
  useAdvisorCatalog: <S>(selector: (s: CatalogStoreState) => S) => S
  saveSettings: (next: AdvisorGlobalDefaults, expectedRevision: number | undefined) => Promise<boolean>
  refreshCatalog: () => void
}

export type AdvisorSettingsCardProps = BundleConfigOwnerProps & AdvisorSettingsInjected & {
  t: TranslateFn<AdvisorLocaleKey>
}

interface DraftState extends Omit<AdvisorGlobalDefaults, 'maxSteps' | 'timeoutMs'> {
  revision: number | undefined
  maxStepsText: string
  timeoutSecText: string
}

function toDraft({ value: val, revision }: ConfigFormSnapshot<AdvisorGlobalDefaults>): DraftState {
  const maxSteps = normalizeBoundedInt(val?.maxSteps, DEFAULT_MAX_STEPS, MIN_MAX_STEPS, MAX_MAX_STEPS)
  const timeoutMs = normalizeBoundedInt(val?.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
  return {
    revision,
    source: val?.source ?? 'dsh',
    codex: val?.codex ?? { model: '', reasoningEffort: '' },
    agy: val?.agy ?? { model: '', reasoningEffort: '' },
    enabled: val?.enabled === true,
    provider: (val?.provider ?? '').trim(),
    model: (val?.model ?? '').trim(),
    reasoningEffort: (val?.reasoningEffort ?? '').trim(),
    maxStepsText: String(maxSteps),
    timeoutSecText: String(Math.round(timeoutMs / 1000)),
  }
}

export function AdvisorSettingsCard(props: AdvisorSettingsCardProps) {
  const { t } = props
  const configSnap = props.useAdvisorConfig((s) => s)
  const catalogSnap = props.useAdvisorCatalog((s) => s)

  const maxStepsId = useId()
  const timeoutId = useId()

  const [changes, setChanges] = useState<DraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const [statusMessage, setStatusMessage] = useState<'saved' | 'error' | null>(null)
  const draft = changes ?? toDraft(configSnap)
  const { source } = draft
  const needsCatalog = source === 'dsh' && configSnap.status === 'ready'
  useEffect(() => needsCatalog ? props.watchCatalog() : undefined, [needsCatalog, props.watchCatalog])
  const selected = catalogSnap.catalog?.groups.find(g => g.id === draft.provider)?.models.find(m => m.id === draft.model)

  if (configSnap.status === 'unavailable') {
    return <p className="dsh-advisor-hint">{t('settings.unavailable')}</p>
  }

  const disabled = !configSnap.writable || saving || configSnap.status === 'loading'
  const updateDraft = (patch: Partial<DraftState>): void => {
    setStatusMessage(null)
    setChanges({ ...draft, ...patch })
  }

  const parsedSteps = Number(draft.maxStepsText)
  const parsedTimeoutSec = Number(draft.timeoutSecText)
  const stepsValid = Number.isInteger(parsedSteps) && parsedSteps >= MIN_MAX_STEPS && parsedSteps <= MAX_MAX_STEPS
  const timeoutValid = Number.isInteger(parsedTimeoutSec)
    && parsedTimeoutSec * 1000 >= MIN_TIMEOUT_MS
    && parsedTimeoutSec * 1000 <= MAX_TIMEOUT_MS

  const invalidSource = !stepsValid ? 'dsh'
    : !validCliModel(draft.codex.model) ? 'codex' : !validCliModel(draft.agy.model) ? 'agy' : null
  const canSave = !disabled && changes && !invalidSource && timeoutValid

  const handleSave = async (): Promise<void> => {
    if (!canSave) return
    setSaving(true)
    setStatusMessage(null)
    try {
      const ok = await props.saveSettings(
        {
          enabled: draft.enabled,
          source,
          codex: { ...draft.codex, model: draft.codex.model.trim() },
          agy: { ...draft.agy, model: draft.agy.model.trim() },
          provider: draft.provider,
          model: draft.model,
          reasoningEffort: draft.reasoningEffort,
          maxSteps: parsedSteps,
          timeoutMs: parsedTimeoutSec * 1000,
        },
        draft.revision,
      )
      if (ok) {
        setChanges(null)
        setStatusMessage('saved')
      } else {
        setStatusMessage('error')
      }
    } catch {
      setStatusMessage('error')
    } finally {
      setSaving(false)
    }
  }

  const handleDiscard = (): void => {
    setChanges(null)
    setStatusMessage(null)
  }

  return (
    <div className="dsh-advisor-settings">
      <label className="dsh-advisor-row dsh-advisor-heading">
        <span>
          <strong>{t('settings.enabled')}</strong>
          <span className="dsh-advisor-hint">{t('settings.enabledHint')}</span>
        </span>
        <input type="checkbox" role="switch" className="dsh-advisor-switch" checked={draft.enabled}
          disabled={disabled} onChange={e => updateDraft({ enabled: e.target.checked })} />
      </label>
      {!configSnap.writable && configSnap.status === 'ready' && (
        <p className="dsh-advisor-hint">{t('settings.readOnly')}</p>
      )}

      <AdvisorSourcePicker t={t} source={source} disabled={disabled} onChange={source => updateDraft({ source })} />
      {source === 'dsh' ? (
        <AdvisorModelFields t={t} catalog={catalogSnap} provider={draft.provider} model={draft.model}
          selected={selected} effort={draft.reasoningEffort} disabled={disabled} refresh={props.refreshCatalog}
          onModel={(provider, model, reasoningEffort) => updateDraft({ provider, model, reasoningEffort })}
          onEffort={reasoningEffort => updateDraft({ reasoningEffort })} />
      ) : (
        <CliModelFields t={t} source={source} profile={draft[source]} disabled={disabled}
          onChange={profile => updateDraft({ [source]: profile })} />
      )}
      {source === 'dsh' && draft.enabled && !draft.model && <p className="dsh-advisor-warn">{t('model.required')}</p>}
      {invalidSource && invalidSource !== source && (
        <p className="dsh-advisor-error" role="alert">
          {t(`source.${invalidSource}`)} · {invalidSource === 'dsh'
            ? t('settings.range', { min: MIN_MAX_STEPS, max: MAX_MAX_STEPS }) : t('cli.invalid')}
        </p>
      )}

      <div className="dsh-advisor-limits">
        {source === 'dsh' && (
          <div className="dsh-advisor-field">
            <label htmlFor={maxStepsId}>{t('settings.maxSteps')}</label>
            <input id={maxStepsId} type="number" min={MIN_MAX_STEPS} max={MAX_MAX_STEPS} step={1}
              className="dsh-advisor-input" value={draft.maxStepsText} disabled={disabled}
              aria-invalid={!stepsValid} aria-describedby={maxStepsId + '-hint'}
              onChange={e => updateDraft({ maxStepsText: e.target.value })} />
            <span id={maxStepsId + '-hint'} className="dsh-advisor-hint">
              {t('settings.range', { min: MIN_MAX_STEPS, max: MAX_MAX_STEPS })}
            </span>
          </div>
        )}
        <div className="dsh-advisor-field">
          <label htmlFor={timeoutId}>{t('settings.timeoutSec')}</label>
          <input id={timeoutId} type="number" min={MIN_TIMEOUT_MS / 1000} max={MAX_TIMEOUT_MS / 1000} step={1}
            className="dsh-advisor-input" value={draft.timeoutSecText} disabled={disabled}
            aria-invalid={!timeoutValid} aria-describedby={timeoutId + '-hint'}
            onChange={e => updateDraft({ timeoutSecText: e.target.value })} />
          <span id={timeoutId + '-hint'} className="dsh-advisor-hint">
            {t('settings.range', { min: MIN_TIMEOUT_MS / 1000, max: MAX_TIMEOUT_MS / 1000 })}
          </span>
        </div>
      </div>

      <div className="dsh-advisor-actions">
        {statusMessage === 'saved' && <span className="dsh-advisor-hint" role="status">{t('settings.saved')}</span>}
        {statusMessage === 'error' && <span className="dsh-advisor-error" role="alert">{t('settings.saveFailed')}</span>}
        <button type="button" className="dsh-advisor-btn" disabled={disabled || !changes} onClick={handleDiscard}>
          {t('settings.discard')}
        </button>
        <button type="button" className="dsh-advisor-btn dsh-advisor-btn-primary"
          disabled={!canSave} onClick={() => { void handleSave() }}>
          {saving ? t('settings.saving') : t('settings.save')}
        </button>
      </div>
    </div>
  )
}
