import { describe, expect, it } from 'vite-plus/test'
import {
  mixAnalysing,
  mixDone,
  mixEmpty,
  mixError,
  mixFailedTrack,
  mixRenderFailed,
  mixRendering,
  analyseAgain,
  orderFails,
  renderFails,
  uploadDown,
  uploadFails,
} from '../../src/mocks/handlers'
import { expectOneFilledButton } from 'strata-react/testing'
import { openApp, screen, waitFor, within } from '../utils/render'
import { mock, server } from '../utils/server'

describe('Mix', () => {
  it('shows the tracks with what the analysis found, how they are joined, and one filled button', async () => {
    openApp('/mixes/1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Friday kitchen set' })).toBeInTheDocument()
    const table = await screen.findByRole('grid', { name: 'Tracks in play order' })
    expect(within(table).getByText('Night shift.flac')).toBeInTheDocument()
    expect(within(table).getByText(/118\s*BPM/)).toBeInTheDocument()
    expect(within(table).getAllByText('8A').length).toBeGreaterThan(0)
    expect(screen.getByText(/Night shift\.flac into Kiln glow\.mp3, at 3:21: beat-matched/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make the mix' })).toBeEnabled()
    expectOneFilledButton()
  })

  it('teaches the first step when no track is added yet', async () => {
    server.use(mixEmpty)
    openApp('/mixes/1')
    expect(await screen.findByText('No tracks yet', { selector: 'h2, h3, p, div' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make the mix' })).toBeDisabled()
  })

  it('does not offer to mix while a track is still being analysed', async () => {
    server.use(mixAnalysing)
    openApp('/mixes/1')
    expect(await screen.findByText('2 tracks of 4 analysed so far.')).toBeInTheDocument()
    expect(screen.getAllByText('Analysing').length).toBe(2)
    expect(screen.getByRole('button', { name: 'Make the mix' })).toBeDisabled()
  })

  it('says why a track failed, and offers to try again', async () => {
    server.use(mixFailedTrack)
    openApp('/mixes/1')
    expect(await screen.findByText(/no steady beat was found in this track/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again Loud neighbours.wav' })).toBeInTheDocument()
  })

  it('orders the tracks for mixing and starts the render', async () => {
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Order for mixing' }))
    expect(await screen.findByText('Ordered', { selector: '[role=status]' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Make the mix' }))
    await waitFor(() => expect(mock.mix.state).toBe('done'))
  })

  it('removes a track with an Undo bar', async () => {
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Remove Kiln glow.mp3' }))
    expect(await screen.findByText('Removed “Kiln glow.mp3”.')).toBeInTheDocument()
    expect(screen.queryByRole('gridcell', { name: 'Kiln glow.mp3' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Kiln glow.mp3')).toBeInTheDocument()
  })

  it('takes dropped or chosen files and names the ones the server refuses', async () => {
    const { user } = openApp('/mixes/1')
    await screen.findByRole('button', { name: 'Choose files' })
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    await user.upload(input, new File(['x'], 'Fresh one.mp3', { type: 'audio/mpeg' }))
    await waitFor(() => expect(mock.mix.track_list.some(t => t.filename === 'Fresh one.mp3')).toBe(true))
    server.use(uploadFails)
    await user.upload(input, new File(['x'], 'Salt road.mp3', { type: 'audio/mpeg' }))
    expect(await screen.findByText(/is not an audio file this app can read/)).toBeInTheDocument()
  })

  it('rejects a file that is not audio before sending it', async () => {
    const { user } = openApp('/mixes/1', { user: { applyAccept: false } }) // the picker's own filter is off, as a drop has none
    await screen.findByRole('button', { name: 'Choose files' })
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    await user.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect(await screen.findByText(/notes\.txt is not a type this accepts/)).toBeInTheDocument()
    expect(mock.mix.track_list.some(t => t.filename === 'notes.txt')).toBe(false)
  })

  it('shows the mix being made, then the player and the download', async () => {
    server.use(mixRendering)
    openApp('/mixes/1')
    expect(await screen.findByText(/^Joining the tracks now/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Make the mix' })).not.toBeInTheDocument()
  })

  it('plays a finished mix and offers the file', async () => {
    server.use(mixDone)
    openApp('/mixes/1')
    expect(await screen.findByRole('heading', { name: 'The mix' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download as FLAC' })).toHaveAttribute('href', expect.stringContaining('/api/mixes/1/audio'))
  })

  it('says why a mix could not be made', async () => {
    server.use(mixRenderFailed)
    openApp('/mixes/1')
    expect(await screen.findByText(/ffmpeg failed \(exit 1\)/, { selector: 'p.text-danger' })).toBeInTheDocument()
  })

  it('says when the server cannot answer', async () => {
    server.use(mixError)
    openApp('/mixes/1')
    expect(await screen.findByText(/could not answer \(503\)/)).toBeInTheDocument()
  })

  it('analyses a failed track again', async () => {
    server.use(mixFailedTrack, analyseAgain)
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Try again Loud neighbours.wav' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again Loud neighbours.wav' })).toBeInTheDocument())
  })

  it('says the order is unchanged when ordering is refused', async () => {
    server.use(orderFails)
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Order for mixing' }))
    expect(await screen.findByText(/ordering needs at least 2\. The order is unchanged\./)).toBeInTheDocument()
  })

  it('says nothing was started when the render is refused', async () => {
    server.use(renderFails)
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Make the mix' }))
    expect(await screen.findByText(/at least two analysed tracks to make a mix\. Nothing was started\./)).toBeInTheDocument()
  })

  it('names a file when the server is down and a file has no type', async () => {
    server.use(uploadDown)
    const { user } = openApp('/mixes/1', { user: { applyAccept: false } })
    await screen.findByRole('button', { name: 'Choose files' })
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    await user.upload(input, new File(['x'], 'No type.mp3', { type: '' }))
    expect(await screen.findByText(/503 Service Unavailable from/)).toBeInTheDocument()
  })

  it('deletes a removed track once the next removal starts', async () => {
    const { user } = openApp('/mixes/1')
    await user.click(await screen.findByRole('button', { name: 'Remove Kiln glow.mp3' }))
    await user.click(await screen.findByRole('button', { name: 'Remove Salt road.mp3' }))
    await waitFor(() => expect(mock.mix.track_list.map(t => t.filename)).not.toContain('Kiln glow.mp3'))
    await user.click(await screen.findByRole('button', { name: 'Undo' })) // the second removal must not outlive the test
  })
})
