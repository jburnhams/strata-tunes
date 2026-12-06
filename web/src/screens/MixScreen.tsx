// The one question: "Is this set of tracks ready to be one mix, and what will the joins sound like?"
// The finding answers it in a sentence; then the next questions in the order a person asks them:
// which tracks (add files; each shows what the analysis found: tempo, key, loudness), in what order
// (the server can order them for mixing), how they will be joined (each hand-over, beat-matched or a
// plain crossfade), and finally the mix itself to play and keep.
//
// Strata patterns used: the read is useJob -> DataView (polled every two seconds while a track is
// being analysed or the mix is being made, then read once more); adding files is useFileIntake with
// `process` uploading each file as the request body, so a bad file is named with the server's reason;
// ordering and making the mix are useAsyncAction -> AsyncButton; removing a track is useUndoable (the
// file is deleted when the Undo bar's time runs out); one filled button at a time: "Order for mixing"
// steps down to outline once the tracks are in a good order, and "Make the mix" is the filled one.
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'react-router'
import {
  AsyncButton,
  type Column,
  DataTable,
  DataView,
  EmptyState,
  FileButton,
  FileDropZone,
  FileOutcomes,
  fetchJson,
  format,
  HttpError,
  MediaPlayer,
  PageHeader,
  RowAction,
  Status,
  TableSkeleton,
  TextLink,
  UndoBar,
  useAsyncAction,
  useFileIntake,
  useJob,
  useUndoable,
} from 'strata-react'
import { api, audioAccept, isBusy, keys, type MixOut, type TrackOut } from '../api'

/** strata-react 1.3's typed client asks for a `json` on every write, even one the server reads no body for (fixed in 2.x, issue #305). */
const noBody = { json: undefined }

const trackStates: Record<TrackOut['state'], { tone: 'info' | 'success' | 'danger'; word: string }> = {
  analysing: { tone: 'info', word: 'Analysing' },
  ready: { tone: 'success', word: 'Ready' },
  failed: { tone: 'danger', word: 'Failed' },
}

/** The page's finding: where the mix stands, in the person's words. */
export function describeMix(mix: MixOut): string {
  const ready = mix.track_list.filter(t => t.state === 'ready').length
  const total = mix.track_list.length
  if (mix.state === 'done') return `Ready to play: ${format.count(total, 'track')} joined into ${format.runningTime(mix.seconds ?? 0)}.`
  if (mix.state === 'rendering') return 'Joining the tracks now. This takes about a tenth of the mix’s length.'
  if (mix.state === 'failed') return `The mix could not be made. ${mix.error ?? ''}`.trim()
  if (total === 0) return 'No tracks yet. Add the tracks to join below.'
  if (ready < total) return `${format.count(ready, 'track')} of ${total} analysed so far.`
  if (ready < 2) return 'One track analysed. Add at least one more to make a mix.'
  const matched = mix.handovers.filter(h => h.beatmatched).length
  return `${format.count(total, 'track')} analysed, ${format.runningTime(mix.planned_seconds ?? 0)} long. ${matched} of ${mix.handovers.length} joins are beat-matched; the rest are crossfades.`
}

/** One sentence per hand-over: between which tracks, at what time, and how. */
export function describeHandover(mix: MixOut, index: number): string {
  const ready = mix.track_list.filter(t => t.state === 'ready')
  const h = mix.handovers[index]
  const from = ready[h.index]?.filename ?? 'a track'
  const to = ready[h.index + 1]?.filename ?? 'the next'
  const how = h.beatmatched
    ? `beat-matched over ${format.runningTime(h.seconds)}`
    : `crossfaded over ${format.runningTime(h.seconds)}, tempos too far apart to match`
  return `${from} into ${to}, at ${format.runningTime(h.at)}: ${how}.`
}

export function MixScreen() {
  const id = Number(useParams().id)
  const load = useJob({
    queryKey: keys.mix(id),
    queryFn: () => api.get('/api/mixes/{mix_id}', { path: { mix_id: id } }),
    isRunning: isBusy,
    invalidates: [keys.mixes, keys.system],
  })
  return (
    <DataView
      state={load}
      isEmpty={() => false}
      skeleton={<TableSkeleton rows={4} columns={6} />}
      empty={<EmptyState title="No such mix">It may have been removed.</EmptyState>}
    >
      {mix => <MixBody mix={mix} poll={load.poll} />}
    </DataView>
  )
}

function MixBody({ mix, poll }: { mix: MixOut; poll: () => void }) {
  const queryClient = useQueryClient()
  const undoable = useUndoable()
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: keys.mix(mix.id) })
    await queryClient.invalidateQueries({ queryKey: keys.mixes })
  }
  const locked = mix.state === 'rendering' || mix.state === 'done'

  const intake = useFileIntake({
    accept: audioAccept,
    acceptLabel: 'MP3, WAV, FLAC, M4A or OGG files',
    multiple: true,
    process: async file => {
      // The file itself is the request body (the server streams it to disk). strata-react 1.3's typed client has no raw body, so
      // this one write goes through fetchJson; a refusal still throws HttpError with the server's sentence.
      try {
        await fetchJson(api.url(`/api/mixes/${mix.id}/tracks?filename=${encodeURIComponent(file.name)}`), {
          method: 'PUT',
          body: file,
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
        })
      } catch (e) {
        // The file's outcome shows the error's message, so it must be the server's sentence, not "the server could not answer (400)".
        throw e instanceof HttpError && e.reason ? new Error(e.reason) : e
      }
      await refresh()
      poll()
    },
  })

  const rows = mix.track_list.filter(t => !undoable.isRemoved(String(t.id)))
  const ready = rows.filter(t => t.state === 'ready').length
  const canMix = ready >= 2 && ready === rows.length && !locked && intake.pending === 0 // a file still arriving would be left out (and refused)

  const order = useAsyncAction(async () => {
    await api.post('/api/mixes/{mix_id}/order/auto', { path: { mix_id: mix.id }, ...noBody })
    await refresh()
  })
  const make = useAsyncAction(async () => {
    await undoable.flush() // a removal still in its Undo window is made real first, so the render sees the tracks the person sees
    await api.post('/api/mixes/{mix_id}/render', { path: { mix_id: mix.id }, ...noBody })
    await refresh()
    poll()
  })

  const remove = (t: TrackOut) =>
    undoable.schedule({
      id: String(t.id),
      ids: [String(t.id)],
      message: `Removed “${t.filename}”.`,
      failure: `“${t.filename}” is back: removing it did not go through.`,
      commit: async () => {
        try {
          await api.delete('/api/tracks/{track_id}', { path: { track_id: t.id }, ...noBody })
        } finally {
          await refresh()
        }
      },
    })
  const again = async (t: TrackOut) => {
    await api.post('/api/tracks/{track_id}/analyse', { path: { track_id: t.id }, ...noBody })
    await refresh()
    poll()
  }

  const columns: Column<TrackOut>[] = [
    { key: 'n', header: 'Order', numeric: true, cell: t => String(t.position + 1) },
    { key: 'file', header: 'Track', cell: t => t.filename, truncate: true },
    { key: 'bpm', header: 'Tempo', numeric: true, cell: t => (t.bpm === null ? format.missing : `${format.decimal(t.bpm)} BPM`) },
    { key: 'key', header: 'Key', cell: t => t.key ?? format.missing },
    { key: 'lufs', header: 'Loudness', numeric: true, cell: t => (t.lufs === null ? format.missing : `${format.decimal(t.lufs)} LUFS`) },
    { key: 'len', header: 'Length', numeric: true, cell: t => (t.duration === null ? format.missing : format.runningTime(t.duration)) },
    {
      key: 'state',
      header: 'State',
      cell: t => (
        <span className="grid gap-1">
          <Status tone={trackStates[t.state].tone}>{trackStates[t.state].word}</Status>
          {t.error && <span className="type-caption text-danger">{t.error}</span>}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      cell: t =>
        locked ? null : (
          <span className="flex gap-1">
            {t.state === 'failed' && <RowAction label="Try again" subject={t.filename} onClick={() => void again(t)} />}
            <RowAction label="Remove" subject={t.filename} onClick={() => remove(t)} />
          </span>
        ),
    },
  ]

  return (
    <>
      <PageHeader
        title={mix.name}
        scope={`Started ${format.dateTime(mix.created)}`}
        finding={{ text: describeMix({ ...mix, track_list: rows }) }}
      />

      {mix.state === 'done' && (
        <section aria-labelledby="play" className="grid gap-3">
          <h2 id="play" className="type-heading">
            The mix
          </h2>
          <MediaPlayer label={mix.name} kind="audio" src={api.url(`/api/mixes/${mix.id}/audio`)} />
          <p>
            <TextLink href={api.url(`/api/mixes/${mix.id}/audio`)} download>
              Download as FLAC
            </TextLink>
          </p>
        </section>
      )}

      {mix.state === 'failed' && <p className="type-body text-danger">{mix.error}</p>}

      {!locked && (
        <section aria-labelledby="add" className="grid gap-3">
          <h2 id="add" className="type-heading">
            Add tracks
          </h2>
          <FileDropZone onFiles={intake.add} acceptLabel="MP3, WAV, FLAC, M4A or OGG files" title="Drop the tracks here">
            <FileButton accept={audioAccept} multiple onFiles={intake.add} variant="outline">
              Choose files
            </FileButton>
          </FileDropZone>
          <FileOutcomes intake={intake} />
        </section>
      )}

      <section aria-labelledby="tracks" className="grid gap-3">
        <h2 id="tracks" className="type-heading">
          Tracks, in play order
        </h2>
        {rows.length === 0 ? (
          <EmptyState title="No tracks yet">Add the files above. Each is analysed for tempo, key and loudness as it arrives.</EmptyState>
        ) : (
          <DataTable caption="Tracks in play order" columns={columns} rows={rows} rowKey={t => String(t.id)} />
        )}
        {!locked && (
          <div className="flex flex-wrap items-center gap-3">
            <AsyncButton
              variant="outline"
              disabled={!canMix}
              phase={order.phase}
              error={order.error}
              onClick={() => void order.run()}
              labels={{ idle: 'Order for mixing', pending: 'Ordering…', done: 'Ordered' }}
            />
            <AsyncButton
              variant="default"
              disabled={!canMix}
              phase={make.phase}
              error={make.error}
              onClick={() => void make.run()}
              labels={{ idle: 'Make the mix', pending: 'Starting…', done: 'Started' }}
            />
            {order.phase === 'error' && <p className="type-body-sm text-danger">{order.error} The order is unchanged.</p>}
            {make.phase === 'error' && <p className="type-body-sm text-danger">{make.error} Nothing was started.</p>}
          </div>
        )}
      </section>

      {mix.handovers.length > 0 && (
        <section aria-labelledby="joins" className="grid gap-3">
          <h2 id="joins" className="type-heading">
            How the tracks are joined
          </h2>
          <ol className="grid gap-1.5 type-body">
            {mix.handovers.map((h, i) => (
              <li key={h.index}>{describeHandover(mix, i)}</li>
            ))}
          </ol>
        </section>
      )}
      <UndoBar undoable={undoable} />
    </>
  )
}
