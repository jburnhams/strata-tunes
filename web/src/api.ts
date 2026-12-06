// The server's endpoints, typed from the server itself. `./app openapi` writes web/openapi.json from the
// FastAPI routes, and `npm run api-types` (strata-react's strata-api-types) turns it into
// api.generated.ts, which is committed and never edited: a route or model change on the Python side
// shows up here as a type error, and CI fails a stale file on both sides.
//
// Reads go through useLoad / useJob and writes through useAsyncAction; both call `api`, a
// createTypedApi over the generated paths. It puts the app's base before every path (the server gives
// every page a relative <base> back to its root, so the app works behind a reverse proxy), and a
// non-2xx answer throws HttpError with the server's own sentence (`detail`) as its `reason`.
import { createTypedApi } from 'strata-react'
import type { paths, Schema } from './api.generated'

export type Settings = Schema<'AppSettings'>
export type MixSummary = Schema<'MixSummary'>
export type MixOut = Schema<'MixOut'>
export type TrackOut = Schema<'TrackOut'>
export type Handover = Schema<'HandoverOut'>
export type Folder = Schema<'Folder'>
/** `GET /api/system`: strata-python's SystemInfo plus this app's own numbers (src/app/system.py AppNumbers),
 *  merged into one schema by `add_system`, so nothing here is written by hand. */
export type SystemStatus = Schema<'StrataTunesSystemInfo'>

export const api = createTypedApi<paths>()

/** The query keys the screens share, so a write can invalidate every read it changes. */
export const keys = {
  system: ['system'],
  settings: ['settings'],
  mixes: ['mixes'],
  mix: (id: number) => ['mixes', id],
} as const

/** The kinds of file the picker offers and the drop zone takes (the server reads anything ffmpeg can). */
export const audioAccept = ['audio/*', '.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.wma'] as const

/** Whether a mix is still being worked on: a track is being analysed or the mix is being joined. */
export function isBusy(mix: MixOut): boolean {
  return mix.state === 'rendering' || mix.track_list.some(t => t.state === 'analysing')
}

/** Bar-lined "m:ss" for a length in seconds. */
export const mixSettingsProblem = {
  bars: (v: string): string | undefined => {
    const n = Number(v)
    return Number.isInteger(n) && n >= 2 && n <= 32 ? undefined : 'Use a whole number of bars from 2 to 32.'
  },
  lufs: (v: string): string | undefined => {
    const n = Number(v)
    return Number.isFinite(n) && v.trim() !== '' && n >= -30 && n <= -5 ? undefined : 'Use a loudness from -30 to -5 LUFS.'
  },
}
