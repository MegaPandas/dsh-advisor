import { useId } from 'react'
import { advisorSources, type AdvisorSource } from '../shared.ts'
import type { TranslateFn } from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

export function AdvisorSourcePicker({ t, source, disabled, onChange }: {
  t: TranslateFn<AdvisorLocaleKey>
  disabled: boolean
  source: AdvisorSource
  onChange: (source: AdvisorSource) => void
}) {
  const id = useId()
  return (
    <div className="dsh-advisor-field">
      <span id={id}>{t('source.label')}</span>
      <div className="dsh-advisor-sources" role="group" aria-labelledby={id}>
        {advisorSources.map(item => (
          <button key={item} type="button" disabled={disabled} aria-pressed={item === source}
            onClick={() => onChange(item)}>
            {t(`source.${item}`)}
          </button>
        ))}
      </div>
      {source !== 'dsh' && <span className="dsh-advisor-hint">{t('cli.hint')}</span>}
    </div>
  )
}
