import { useId, useState } from 'react'
import { advisorSources, type AdvisorSource, type CliProfile } from '../shared.ts'
import type { TranslateFn } from './dsh-client-types.d.ts'
import type { AdvisorLocaleKey } from './locales.ts'

interface FieldProps {
  t: TranslateFn<AdvisorLocaleKey>
  disabled: boolean
}

export function AdvisorSourcePicker({ t, source, disabled, onChange }: FieldProps & {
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
    </div>
  )
}

interface CliFieldProps extends FieldProps {
  source: 'codex' | 'agy'
  profile: CliProfile
  onChange: (profile: CliProfile) => void
}

// Session commands use whitespace to separate a model ID from the effort.
export function validCliModel(model: string): boolean {
  const id = model.trim()
  return id !== 'default' && !/\s/u.test(id)
}

export function CliModelFields({ t, disabled, source, profile, onChange }: CliFieldProps) {
  const modelId = useId()
  const effortId = useId()
  const { model, reasoningEffort } = profile
  const valid = validCliModel(model)
  const efforts = source === 'agy'
    ? ['none', 'low', 'medium', 'high', 'xhigh', 'max']
    : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
  if (reasoningEffort && !efforts.includes(reasoningEffort)) efforts.push(reasoningEffort)

  return (
    <>
      <div className="dsh-advisor-field">
        <label htmlFor={modelId}>{t('cli.model')}</label>
        <input id={modelId} className="dsh-advisor-input" placeholder={t('cli.default')}
          autoComplete="off" spellCheck={false} value={model} disabled={disabled}
          aria-invalid={!valid} aria-describedby={modelId + '-hint'}
          onChange={e => onChange({ ...profile, model: e.target.value })} />
        <span id={modelId + '-hint'} className="dsh-advisor-hint">{t(valid ? 'cli.hint' : 'cli.invalid')}</span>
      </div>
      <div className="dsh-advisor-field">
        <label htmlFor={effortId}>{t('model.effort')}</label>
        <select id={effortId} className="dsh-advisor-select" value={reasoningEffort} disabled={disabled}
          onChange={e => onChange({ ...profile, reasoningEffort: e.target.value })}>
          <option value="">{t('cli.default')}</option>
          {efforts.map(level => <option key={level} value={level}>{level}</option>)}
        </select>
      </div>
    </>
  )
}

export function SessionCliFields(props: CliFieldProps) {
  const [draft, setDraft] = useState(props.profile)
  const changed = draft.model !== props.profile.model || draft.reasoningEffort !== props.profile.reasoningEffort
  return (
    <>
      <CliModelFields {...props} profile={draft} onChange={setDraft} />
      {changed && (
        <button type="button" className="dsh-advisor-btn dsh-advisor-btn-primary"
          disabled={props.disabled || !validCliModel(draft.model)} onClick={() => props.onChange(draft)}>
          {props.t('cli.apply')}
        </button>
      )}
    </>
  )
}
