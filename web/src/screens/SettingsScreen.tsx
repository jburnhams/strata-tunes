// The one question: "How is the app set up, and how do I change it?" Two tabs whose choice lives
// in the URL (?tab=appearance), so a link can open either one. General is a form over the server's
// settings: the fields start from what the server holds (rendered inside DataView's ready state,
// so they are never blank while loading), problems are said under the field they belong to (the
// action's `validate`), a fixed set of values is a ChoiceGroup typed by the server's enum, and
// saving is one AsyncButton through Saving… and Saved. Appearance is Strata's ColorSchemeChoice,
// which ThemeProvider (main.tsx) keeps in this browser.
import { useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import {
  AsyncButton,
  ColorSchemeChoice,
  DataView,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Skeleton,
  Tabs,
  useAsyncAction,
  useLoad,
} from 'strata-react'
import { api, keys, mixSettingsProblem, type Settings } from '../api'

const tabs = [
  { value: 'general', label: 'General' },
  { value: 'appearance', label: 'Appearance' },
]

export function SettingsScreen() {
  return (
    <>
      <PageHeader title="Settings" scope="Saved on this computer, for every browser that opens the app" />
      <Tabs param="tab" items={tabs} label="Settings">
        {tab => (tab === 'appearance' ? <Appearance /> : <General />)}
      </Tabs>
    </>
  )
}

function General() {
  const load = useLoad({ queryKey: keys.settings, queryFn: () => api.get('/api/settings') })
  return (
    <DataView
      state={load}
      isEmpty={() => false}
      skeleton={<FormSkeleton />}
      empty={<EmptyState title="No settings">The server sent none.</EmptyState>}
    >
      {s => <SettingsForm current={s} />}
    </DataView>
  )
}

/** Mirrors the form: two fields with their hints, then the button. Heights are
 *  the controls' own (--control-h), so the skeleton follows the app's density. */
function FormSkeleton() {
  return (
    <div className="grid max-w-xl gap-6" aria-hidden>
      <div className="grid gap-1.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-(--control-h) w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <div className="grid gap-1.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-(--control-h) w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <Skeleton className="h-(--control-h) w-32" />
    </div>
  )
}

export function SettingsForm({ current }: { current: Settings }) {
  const queryClient = useQueryClient()
  const [bars, setBars] = useState(current.bars)
  const [lufs, setLufs] = useState(current.target_lufs)

  const save = useAsyncAction(
    async () => {
      await api.put('/api/settings', { json: { bars: bars.trim(), target_lufs: lufs.trim() } })
      await queryClient.invalidateQueries({ queryKey: keys.settings })
      await queryClient.invalidateQueries({ queryKey: keys.mixes })
    },
    { validate: () => ({ bars: mixSettingsProblem.bars(bars), target_lufs: mixSettingsProblem.lufs(lufs) }) },
  )

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void save.run()
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid max-w-xl gap-6">
      <Field
        label="Bars of overlap"
        hint="How long two tracks play together when their tempos match, 2 to 32 bars. Eight is a club’s usual."
        error={save.fieldErrors.bars}
      >
        <Input
          value={bars}
          inputMode="numeric"
          onChange={e => {
            setBars(e.target.value)
            save.clearFieldError('bars')
          }}
          autoComplete="off"
        />
      </Field>
      <Field
        label="Loudness (LUFS)"
        hint="Every track is brought to this level before mixing, from -30 to -5. -14 is what streaming services play at."
        error={save.fieldErrors.target_lufs}
      >
        <Input
          value={lufs}
          inputMode="decimal"
          onChange={e => {
            setLufs(e.target.value)
            save.clearFieldError('target_lufs')
          }}
          autoComplete="off"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <AsyncButton
          type="submit"
          variant="default"
          phase={save.phase}
          error={save.error}
          labels={{ idle: 'Save settings', pending: 'Saving…', done: 'Saved' }}
        />
        {save.phase === 'error' && <p className="type-body-sm text-danger">{save.error} The settings were not changed.</p>}
      </div>
    </form>
  )
}

function Appearance() {
  return (
    <div className="grid max-w-xl gap-3">
      <ColorSchemeChoice legend="Colour scheme" />
      <p className="type-body-sm text-muted-foreground">Kept in this browser only.</p>
    </div>
  )
}
