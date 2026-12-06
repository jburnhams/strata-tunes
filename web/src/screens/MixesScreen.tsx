// The one question: "Which mixes have I made, and which one do I open?" The finding says how many
// there are and what the latest is; then the way to start another (a name and one button) and the
// table of mixes, newest first, each a link into its own screen.
//
// A remote read is useLoad -> DataView with a skeleton shaped like the table and an empty state that
// teaches the next action; making one is useAsyncAction -> AsyncButton, which then goes to the new mix.
import { useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  AsyncButton,
  type Column,
  DataTable,
  DataView,
  EmptyState,
  Field,
  format,
  Input,
  PageHeader,
  Status,
  TableSkeleton,
  TextLink,
  useAsyncAction,
  useLoad,
} from 'strata-react'
import { api, keys, type MixSummary } from '../api'

const states: Record<MixSummary['state'], { tone: 'neutral' | 'info' | 'success' | 'danger'; word: string }> = {
  draft: { tone: 'neutral', word: 'Adding tracks' },
  rendering: { tone: 'info', word: 'Being made' },
  done: { tone: 'success', word: 'Ready' },
  failed: { tone: 'danger', word: 'Failed' },
}

/** The page's finding: how many mixes, and the latest, or what to do when there are none. */
export function describeMixes(mixes: MixSummary[]): string {
  const latest = mixes[0]
  if (!latest) return 'No mixes yet. Start one below, then add the tracks to join.'
  const ready = mixes.filter(m => m.state === 'done').length
  return `${format.count(mixes.length, 'mix', 'mixes')}, ${ready} ready to play. The latest is “${latest.name}”, started ${format.dateTime(latest.created)}.`
}

export function MixesScreen() {
  const load = useLoad({ queryKey: keys.mixes, queryFn: () => api.get('/api/mixes') })
  const columns: Column<MixSummary>[] = [
    {
      key: 'name',
      header: 'Mix',
      cell: m => <TextLink to={`/mixes/${m.id}`}>{m.name}</TextLink>,
      truncate: true,
      sort: (a, b) => a.name.localeCompare(b.name),
    },
    { key: 'state', header: 'State', cell: m => <Status tone={states[m.state].tone}>{states[m.state].word}</Status> },
    { key: 'tracks', header: 'Tracks', numeric: true, cell: m => format.integer(m.tracks), sort: (a, b) => a.tracks - b.tracks },
    {
      key: 'length',
      header: 'Length',
      numeric: true,
      // `value` makes DataTable print the missing dash for null, so `cell` only sees a length.
      cell: m => format.runningTime(Number(m.seconds)),
      value: m => m.seconds,
    },
    {
      key: 'started',
      header: 'Started',
      cell: m => format.dateTime(m.created),
      sort: (a, b) => a.created.localeCompare(b.created),
      className: 'whitespace-nowrap',
    },
  ]
  return (
    <>
      <PageHeader
        title="Mixes"
        scope="Kept in the app’s database"
        finding={load.status === 'ready' ? { text: describeMixes(load.data) } : undefined}
      />
      <NewMix />
      <section aria-labelledby="kept" className="grid gap-3">
        <h2 id="kept" className="type-heading">
          Your mixes
        </h2>
        <DataView
          state={load}
          isEmpty={m => m.length === 0}
          skeleton={<TableSkeleton rows={4} columns={5} />}
          empty={
            <EmptyState title="No mixes yet">A mix is a set of tracks joined into one. Start one above, then upload the tracks.</EmptyState>
          }
        >
          {mixes => <DataTable caption="Mixes, newest first" columns={columns} rows={mixes} rowKey={m => String(m.id)} sortParam="sort" />}
        </DataView>
      </section>
    </>
  )
}

/** Start a mix. Its own component so typing does not re-render the table. */
export function NewMix() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const start = useAsyncAction(async () => {
    const made = await api.post('/api/mixes', { json: { name: name.trim() || null } })
    await queryClient.invalidateQueries({ queryKey: keys.mixes })
    setName('')
    void navigate(`/mixes/${made.id}`)
  })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void start.run()
  }
  return (
    <section aria-labelledby="new" className="grid gap-3">
      <h2 id="new" className="type-heading">
        Start a mix
      </h2>
      <form onSubmit={onSubmit} noValidate className="grid max-w-xl gap-4">
        <Field label="Name" hint="Leave it empty to name it by the date.">
          <Input value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <AsyncButton
            type="submit"
            variant="default"
            phase={start.phase}
            error={start.error}
            labels={{ idle: 'Start mix', pending: 'Starting…', done: 'Started' }}
          />
          {start.phase === 'error' && <p className="type-body-sm text-danger">{start.error} No mix was started.</p>}
        </div>
      </form>
    </section>
  )
}
