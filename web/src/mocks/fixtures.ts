// Sample data for the mock server (handlers.ts): the same records answer the unit and integration
// tests, every Storybook story and the visual suite's screenshots, so a screen looks the same in
// each. Dates are fixed, so screenshots do not change from day to day.
import type { MixOut, MixSummary, Settings, SystemStatus, TrackOut } from '../api'

export const defaultSettings: Settings = { bars: '8', target_lufs: '-14' }

const curve = (base: number) => Array.from({ length: 24 }, (_, i) => Math.round((base + 0.2 * Math.sin(i / 3)) * 100) / 100)

function track(id: number, position: number, filename: string, bpm: number, key: string, energy: number, seconds: number): TrackOut {
  return {
    id,
    position,
    filename,
    size: Math.round(seconds * 40_000),
    state: 'ready',
    error: null,
    duration: seconds,
    bpm,
    key,
    lufs: -11.2 - id,
    energy,
    start_s: 0.4,
    end_s: seconds - 0.6,
    energy_curve: curve(energy),
  }
}

export const tracks: TrackOut[] = [
  track(1, 0, 'Night shift.flac', 118, '8A', 0.35, 231),
  track(2, 1, 'Kiln glow.mp3', 121, '8B', 0.55, 208),
  track(3, 2, 'Salt road.mp3', 124, '9A', 0.7, 247),
  track(4, 3, 'Loud neighbours.wav', 132, '10A', 0.9, 189),
]

export const handovers: MixOut['handovers'] = [
  { index: 0, at: 201.4, seconds: 15.7, beatmatched: true },
  { index: 1, at: 394.1, seconds: 15.5, beatmatched: true },
  { index: 2, at: 610.0, seconds: 8, beatmatched: false },
]

const created = '2026-11-09T09:12:00Z'

export const draftMix: MixOut = {
  id: 1,
  name: 'Friday kitchen set',
  created,
  state: 'draft',
  tracks: 4,
  seconds: null,
  error: null,
  track_list: tracks,
  handovers,
  planned_seconds: 782.4,
}

export const doneMix: MixOut = { ...draftMix, state: 'done', seconds: 782.1 }

export const mixSummaries: MixSummary[] = [
  { id: 2, name: 'Sunday run', created: '2026-11-08T18:40:00Z', state: 'done', tracks: 9, seconds: 2210.4 },
  { id: 1, name: 'Friday kitchen set', created, state: 'draft', tracks: 4, seconds: null },
]

export const GB = 1e9

const home = (total: number, free: number) => [{ name: 'home', path: '/home/ada/.app', exists: true, total_bytes: total, free_bytes: free }]

export const systemStatus: SystemStatus = {
  version: '0.1.0',
  commit: '1427b94c0ffee5ea1d2b3c4d5e6f708192a3b4c5',
  python: '3.13.1',
  platform: 'Linux-6.8.0-x86_64-with-glibc2.39',
  started_at: '2026-11-09T08:00:00Z',
  folders: home(512 * GB, 210.4 * GB),
  services: [],
  mixes: 2,
  tracks: 13,
  home_bytes: 1.4 * GB,
}

/** The same server with its disk past the "nearly full" threshold. */
export const systemNearlyFull: SystemStatus = { ...systemStatus, home_bytes: 24 * GB, folders: home(512 * GB, 20 * GB) }
