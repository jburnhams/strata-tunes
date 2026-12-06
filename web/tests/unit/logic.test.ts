import { readFileSync } from 'node:fs'
import { colorSchemeScript, format } from 'strata-react'
import { describe, expect, it } from 'vite-plus/test'
import { isBusy, mixSettingsProblem } from '../../src/api'
import { doneMix, draftMix, mixSummaries, systemNearlyFull, systemStatus, tracks } from '../../src/mocks/fixtures'
import { describeMix, describeHandover } from '../../src/screens/MixScreen'
import { describeMixes } from '../../src/screens/MixesScreen'
import { describeDisk, homeDisk, ofSize } from '../../src/screens/SystemScreen'

describe('api helpers', () => {
  it('checks the settings the way the server does', () => {
    expect(mixSettingsProblem.bars('8')).toBeUndefined()
    expect(mixSettingsProblem.bars('1')).toBe('Use a whole number of bars from 2 to 32.')
    expect(mixSettingsProblem.bars('2.5')).toBeDefined()
    expect(mixSettingsProblem.lufs('-14')).toBeUndefined()
    expect(mixSettingsProblem.lufs('')).toBe('Use a loudness from -30 to -5 LUFS.')
    expect(mixSettingsProblem.lufs('3')).toBeDefined()
  })

  it('says a mix is busy while a track is analysed or the mix is made', () => {
    expect(isBusy(draftMix)).toBe(false)
    expect(isBusy({ ...draftMix, state: 'rendering' })).toBe(true)
    expect(isBusy({ ...draftMix, track_list: [{ ...tracks[0], state: 'analysing' }] })).toBe(true)
    expect(isBusy(doneMix)).toBe(false)
  })
})

describe('the Mixes finding', () => {
  it('counts mixes and names the latest, or says what to do first', () => {
    expect(describeMixes([])).toBe('No mixes yet. Start one below, then add the tracks to join.')
    expect(describeMixes(mixSummaries)).toMatch(/^2\smixes, 1 ready to play\. The latest is “Sunday run”/)
  })
})

describe('the Mix finding', () => {
  it('copes with a missing length, reason or plan', () => {
    expect(describeMix({ ...doneMix, seconds: null })).toMatch(/^Ready to play: 4\stracks joined into 0:00\.$/)
    expect(describeMix({ ...draftMix, state: 'failed', error: null })).toBe('The mix could not be made.')
    expect(describeMix({ ...draftMix, planned_seconds: null })).toMatch(/^4\stracks analysed, 0:00 long/)
  })

  it('says where the mix stands', () => {
    expect(describeMix({ ...draftMix, track_list: [], handovers: [] })).toBe('No tracks yet. Add the tracks to join below.')
    expect(describeMix({ ...draftMix, track_list: [tracks[0], { ...tracks[1], state: 'analysing' }] })).toMatch(
      /^1\strack of 2 analysed so far\.$/,
    )
    expect(describeMix({ ...draftMix, track_list: [tracks[0]], handovers: [] })).toBe(
      'One track analysed. Add at least one more to make a mix.',
    )
    expect(describeMix(draftMix)).toMatch(/^4\stracks analysed, 13:02 long\. 2 of 3 joins are beat-matched/)
    expect(describeMix(doneMix)).toMatch(/^Ready to play: 4\stracks joined into 13:02\.$/)
    expect(describeMix({ ...draftMix, state: 'rendering' })).toMatch(/^Joining the tracks now/)
    expect(describeMix({ ...draftMix, state: 'failed', error: 'ffmpeg failed' })).toBe('The mix could not be made. ffmpeg failed')
  })

  it('names a hand-over by placeholders when its tracks are not in the list', () => {
    expect(describeHandover({ ...draftMix, track_list: [] }, 0)).toMatch(/^a track into the next, at /)
  })

  it('describes each hand-over by track names, time and how', () => {
    expect(describeHandover(draftMix, 0)).toMatch(/^Night shift\.flac into Kiln glow\.mp3, at 3:21: beat-matched over 0:15\.$/)
    expect(describeHandover(draftMix, 2)).toMatch(/crossfaded over 0:08, tempos too far apart to match\.$/)
  })
})

describe('the System finding', () => {
  it("reads the home folder's disk and names the threshold crossed", () => {
    expect(homeDisk(systemStatus)).toEqual({ size: 512e9, used: 512e9 - 210.4e9, free: 210.4e9 })
    expect(
      homeDisk({
        ...systemStatus,
        folders: [{ name: 'home', path: '/x', exists: false, free_bytes: null, total_bytes: null }],
      }),
    ).toBeUndefined()
    expect(ofSize(301.6e9, 512e9)).toBe(`${format.bytes(301.6e9, 'GB')} of ${format.bytes(512e9, 'GB')}`)
    expect(describeDisk(systemStatus)).toBe(`Everything is running. The data disk is 59% full, with ${format.bytes(210.4e9)} free.`)
    expect(describeDisk(systemNearlyFull)).toMatch(/^The data disk is 96% full, .* Free space before uploads stop saving\.$/)
    const filling = {
      ...systemStatus,
      folders: [{ name: 'home', path: '/x', exists: true, total_bytes: 100, free_bytes: 15 }],
    }
    expect(describeDisk(systemStatus, false)).toBe(
      `The server is not answering. When last read, the data disk was 59% full, with ${format.bytes(210.4e9)} free.`,
    )
    expect(describeDisk(filling)).toBe(`The data disk is 85% full, with ${format.bytes(15)} free. Nothing needs doing yet.`)
    const unread = { ...systemStatus, folders: [] }
    expect(describeDisk(unread)).toBe('Everything is running. The data disk could not be read.')
    expect(describeDisk(unread, false)).toBe('The server is not answering.')
  })
})

describe('index.html', () => {
  it('inlines the colour-scheme script ThemeProvider expects, so a dark page does not flash light', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    expect(html).toContain(`<script>${colorSchemeScript()}</script>`)
  })
})
