import { useId } from 'react'
import type { CatalogStoreState } from './catalog-store.ts'
import type { ModelCatalogModel, TranslateFn } from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

interface Props {
  t: TranslateFn<AdvisorLocaleKey>
  catalog: CatalogStoreState
  provider: string
  model: string
  selected: ModelCatalogModel | undefined
  effort: string
  disabled: boolean
  session?: boolean
  onModel: (provider: string, model: string, effort: string) => void
  onEffort: (effort: string) => void
  refresh: () => void
}

export function AdvisorModelFields(props: Props) {
  const { t, catalog, provider, model, selected, effort, disabled } = props
  const modelId = useId()
  const effortId = useId()
  const groups = catalog.catalog?.groups ?? []
  const route = provider && model ? `${provider}/${model}` : ''
  const efforts = selected?.reasoning?.efforts ?? []
  const missing = route !== '' && !selected

  const changeModel = (value: string) => {
    if (!value) return props.onModel('', '', '')
    const split = value.indexOf('/')
    const nextProvider = value.slice(0, split)
    const nextModel = value.slice(split + 1)
    const next = groups.find(group => group.id === nextProvider)?.models.find(m => m.id === nextModel)
    const keep = next?.reasoning?.efforts.some(e => e.id === effort)
    props.onModel(nextProvider, nextModel, keep ? effort : '')
  }

  return (
    <>
      <div className="dsh-advisor-field">
        <div className="dsh-advisor-row">
          <label htmlFor={modelId}>{t('model.label')}</label>
          <button type="button" className="dsh-advisor-refresh" title={t('model.refresh')}
            aria-label={t('model.refresh')} onClick={props.refresh} disabled={catalog.status === 'loading'}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"
              strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13 6a5.4 5.4 0 1 0 .1 3.6M13 2.5V6H9.5" />
            </svg>
          </button>
        </div>
        <select id={modelId} className="dsh-advisor-select" value={route}
          disabled={disabled || !catalog.catalog} onChange={e => changeModel(e.target.value)}>
          <option value="" disabled={props.session}>{t('model.placeholder')}</option>
          {missing && <option value={route} disabled>{catalog.status === 'ready' ? t('model.missing', { route }) : route}</option>}
          {groups.map(group => (
            <optgroup key={group.id} label={group.name}>
              {group.models.map(m => (
                <option key={m.id} value={`${group.id}/${m.id}`}>{m.name} · {group.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {catalog.status === 'loading' && !catalog.catalog && <p className="dsh-advisor-hint">{t('model.loading')}</p>}
        {catalog.status === 'ready' && !groups.length && <p className="dsh-advisor-hint">{t('model.empty')}</p>}
        {catalog.status === 'error' && (
          <p className="dsh-advisor-error" role="alert">{t('model.error')} {catalog.error}</p>
        )}
      </div>
      {(efforts.length > 0 || effort) && (
        <div className="dsh-advisor-field">
          <label htmlFor={effortId}>{t('model.effort')}</label>
          <select id={effortId} className="dsh-advisor-select" value={effort}
            disabled={disabled} onChange={e => props.onEffort(e.target.value)}>
            <option value="">{t('model.default')}</option>
            {effort && !efforts.some(e => e.id === effort) && (
              <option value={effort} disabled>{selected ? t('model.missing', { route: effort }) : effort}</option>
            )}
            {efforts.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </div>
      )}
    </>
  )
}
