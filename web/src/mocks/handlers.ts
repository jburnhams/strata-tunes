// The mock server: MSW handlers for every endpoint the app calls, answering like a healthy server.
// One set serves the jsdom tests (Node, tests/utils/server.ts), Storybook (a service worker,
// .storybook/preview.tsx) and the visual suite (Node, strata-visual.config.ts), so the app's real
// fetch, query and DataView code runs in all three and nothing is a module mock.
//
// The named handlers below each replace one route to put a test, story or screenshot into another
// state: `server.use(mixesError)` in a test, `msw.use(mixesError)` in a story's beforeEach,
// `states: { error: [mixesError] }` in the visual config.
import { delay, HttpResponse, http } from 'msw'
import type { MixOut, MixSummary, Settings, TrackOut } from '../api'
import { defaultSettings, doneMix, tracks, draftMix, mixSummaries, systemNearlyFull as nearlyFull, systemStatus } from './fixtures'

/** What the mock server holds. Writes change it, so a test can add a track and see it listed. */
export const mock = {
  settings: { ...defaultSettings } as Settings,
  mixes: [...mixSummaries] as MixSummary[],
  mix: { ...draftMix } as MixOut,
}

/** Back to the healthy state: call between tests and stories. */
export function resetMock() {
  mock.settings = { ...defaultSettings }
  mock.mixes = [...mixSummaries]
  mock.mix = { ...draftMix }
}

// Matched as paths, so they answer whatever origin and base the app runs under.
const at = (path: string) => `*${path}`

/** The endpoints, as the server's paths (src/app/server/app.py; the same keys as api.generated.ts). */
export const paths = {
  health: '/api/health',
  system: '/api/system',
  settings: '/api/settings',
  mixes: '/api/mixes',
  mix: '/api/mixes/:id',
  tracks: '/api/mixes/:id/tracks',
  autoOrder: '/api/mixes/:id/order/auto',
  render: '/api/mixes/:id/render',
  track: '/api/tracks/:id',
} as const

const refused = (detail: string, status = 400) => HttpResponse.json({ detail, payload: null }, { status })
const down = () => new HttpResponse(null, { status: 503, statusText: 'Service Unavailable' })

export const handlers = [
  http.get(at(paths.health), () => HttpResponse.json({ ok: true, version: systemStatus.version, commit: systemStatus.commit })),
  http.get(at(paths.system), () => HttpResponse.json(systemStatus)),
  http.get(at(paths.settings), () => HttpResponse.json(mock.settings)),
  http.put(at(paths.settings), async ({ request }) => {
    const body = (await request.json()) as Partial<Settings>
    if (body.bars !== undefined && !(Number(body.bars) >= 2 && Number(body.bars) <= 32))
      return refused('bars: must be a whole number from 2 to 32')
    mock.settings = { ...mock.settings, ...body }
    return HttpResponse.json(mock.settings)
  }),
  http.get(at(paths.mixes), () => HttpResponse.json(mock.mixes)),
  http.post(at(paths.mixes), async ({ request }) => {
    const b = (await request.json()) as { name?: string | null }
    const id = Math.max(0, ...mock.mixes.map(m => m.id)) + 1
    const made: MixSummary = {
      id,
      name: (b.name ?? '').trim() || 'Mix of 09 Nov 2026 09:30',
      created: '2026-11-09T09:30:00Z',
      state: 'draft',
      tracks: 0,
      seconds: null,
    }
    mock.mixes = [made, ...mock.mixes]
    mock.mix = { ...made, error: null, track_list: [], handovers: [], planned_seconds: null }
    return HttpResponse.json(made)
  }),
  http.get(at(paths.mix), () => HttpResponse.json(mock.mix)),
  http.put(at(paths.tracks), ({ request }) => {
    const name = new URL(request.url).searchParams.get('filename') ?? 'track'
    const id = Math.max(0, ...mock.mix.track_list.map(t => t.id)) + 1
    const added: TrackOut = {
      id,
      position: mock.mix.track_list.length,
      filename: name,
      size: 1000,
      state: 'ready',
      error: null,
      duration: 200,
      bpm: 120,
      key: '8A',
      lufs: -12,
      energy: 0.5,
      start_s: 0.3,
      end_s: 199,
      energy_curve: [0.5],
    }
    mock.mix = { ...mock.mix, tracks: mock.mix.tracks + 1, track_list: [...mock.mix.track_list, added] }
    return HttpResponse.json(added)
  }),
  http.delete(at(paths.track), ({ params }) => {
    const found = mock.mix.track_list.find(t => t.id === Number(params.id))
    if (!found) return refused(`There is no track ${String(params.id)}.`, 404)
    mock.mix = { ...mock.mix, tracks: mock.mix.tracks - 1, track_list: mock.mix.track_list.filter(t => t !== found) }
    return HttpResponse.json(found)
  }),
  http.post(at(paths.autoOrder), () => {
    mock.mix = {
      ...mock.mix,
      track_list: [...mock.mix.track_list].sort((a, b) => (a.bpm ?? 0) - (b.bpm ?? 0)).map((t, i) => ({ ...t, position: i })),
    }
    return HttpResponse.json(mock.mix)
  }),
  http.post(at(paths.render), () => {
    mock.mix = { ...mock.mix, state: 'done', seconds: mock.mix.planned_seconds }
    return HttpResponse.json({ ...mock.mixes[0], state: 'rendering' })
  }),
  http.get('*/api/mixes/:id/audio', () => new HttpResponse(null, { status: 404 })),
]

// States. A request that never answers is "loading"; 503 is a server that is down. The app's query
// client retries once, so an error shows after about a second (tests turn retries off).
export const mixesLoading = http.get(at(paths.mixes), () => delay('infinite'))
export const mixesEmpty = http.get(at(paths.mixes), () => HttpResponse.json([]))
export const mixesError = http.get(at(paths.mixes), down)
export const createFails = http.post(at(paths.mixes), down)

export const mixLoading = http.get(at(paths.mix), () => delay('infinite'))
export const mixError = http.get(at(paths.mix), down)
export const mixEmpty = http.get(at(paths.mix), () =>
  HttpResponse.json({ ...draftMix, tracks: 0, track_list: [], handovers: [], planned_seconds: null }),
)
export const mixAnalysing = http.get(at(paths.mix), () =>
  HttpResponse.json({
    ...draftMix,
    track_list: draftMix.track_list.map((t, i) =>
      i < 2 ? t : { ...t, state: 'analysing', bpm: null, key: null, lufs: null, duration: null, energy: null, energy_curve: [] },
    ),
    handovers: [],
    planned_seconds: null,
  }),
)
export const mixFailedTrack = http.get(at(paths.mix), () =>
  HttpResponse.json({
    ...draftMix,
    track_list: draftMix.track_list.map((t, i) =>
      i === 3 ? { ...t, state: 'failed', error: 'no steady beat was found in this track, so it cannot be mixed', bpm: null, key: null } : t,
    ),
  }),
)
export const mixRendering = http.get(at(paths.mix), () => HttpResponse.json({ ...draftMix, state: 'rendering' }))
export const mixDone = http.get(at(paths.mix), () => HttpResponse.json(doneMix))
export const mixRenderFailed = http.get(at(paths.mix), () =>
  HttpResponse.json({ ...draftMix, state: 'failed', error: 'ffmpeg failed (exit 1): Invalid data found when processing input' }),
)
export const uploadFails = http.put(at(paths.tracks), () =>
  refused('Salt road.mp3 is not an audio file this app can read. Upload MP3, WAV, FLAC, M4A or OGG.'),
)

export const uploadDown = http.put(at(paths.tracks), down)
export const orderFails = http.post(at(paths.autoOrder), () => refused('Only 1 track is analysed; ordering needs at least 2.'))
export const renderFails = http.post(at(paths.render), () => refused('Add at least two analysed tracks to make a mix.'))
export const analyseAgain = http.post('*/api/tracks/:id/analyse', () => HttpResponse.json(tracks[3]))

export const systemLoading = http.get(at(paths.system), () => delay('infinite'))
export const systemError = http.get(at(paths.system), down)
export const systemNearlyFull = http.get(at(paths.system), () => HttpResponse.json(nearlyFull))

export const settingsLoading = http.get(at(paths.settings), () => delay('infinite'))
export const settingsError = http.get(at(paths.settings), down)
export const saveSettingsFails = http.put(at(paths.settings), down)
/** A server installed from a wheel (no source commit) whose home folder's disk could not be read. */
export const systemUnread = http.get(at(paths.system), () => HttpResponse.json({ ...systemStatus, commit: null, folders: [] }))
