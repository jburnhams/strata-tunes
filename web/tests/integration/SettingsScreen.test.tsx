import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vite-plus/test'
import { saveSettingsFails, settingsError } from '../../src/mocks/handlers'
import { openApp, screen, waitFor } from '../utils/render'
import { mock, server } from '../utils/server'

describe('Settings', () => {
  it('starts the form from what the server holds and saves a change', async () => {
    const { user } = openApp('/settings')
    const bars = await screen.findByRole('textbox', { name: 'Bars of overlap' })
    expect(bars).toHaveValue('8')
    expect(screen.getByRole('textbox', { name: 'Loudness (LUFS)' })).toHaveValue('-14')
    await user.clear(bars)
    await user.type(bars, '16')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText('Saved', { selector: '[role=status]' })).toBeInTheDocument()
    expect(mock.settings).toEqual({ bars: '16', target_lufs: '-14' })
  })

  it('says under the field what is wrong, saves nothing, and clears the message as it is fixed', async () => {
    const { user } = openApp('/settings')
    const bars = await screen.findByRole('textbox', { name: 'Bars of overlap' })
    await user.clear(bars)
    await user.type(bars, '1')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(bars).toHaveAccessibleDescription(/Use a whole number of bars from 2 to 32/)
    expect(bars).toBeInvalid()
    expect(mock.settings.bars).toBe('8')
    await user.type(bars, '0')
    expect(bars).not.toBeInvalid()
  })

  it('says why the server refused a change', async () => {
    server.use(
      http.put('*/api/settings', () =>
        HttpResponse.json({ detail: 'bars: must be a whole number from 2 to 32', payload: null }, { status: 400 }),
      ),
    )
    const { user } = openApp('/settings')
    await user.click(await screen.findByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText(/bars: must be a whole number from 2 to 32\.? The settings were not changed\./)).toBeInTheDocument()
  })

  it('says what happened when saving fails', async () => {
    server.use(saveSettingsFails)
    const { user } = openApp('/settings')
    await user.click(await screen.findByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText('The server could not answer (503). The settings were not changed.')).toBeInTheDocument()
  })

  it('keeps the tab in the URL, and the colour scheme choice changes the page', async () => {
    const { user, router } = openApp('/settings')
    await user.click(screen.getByRole('tab', { name: 'Appearance' }))
    expect(router.state.location.search).toBe('?tab=appearance')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    await waitFor(() => expect(document.documentElement).toHaveClass('dark'))
  })

  it('opens on a tab from a link', () => {
    openApp('/settings?tab=appearance')
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('radiogroup', { name: 'Colour scheme' })).toBeInTheDocument()
  })

  it('says the server could not answer', async () => {
    server.use(settingsError)
    openApp('/settings')
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not answer (503)')
  })

  it('saves a new loudness', async () => {
    const { user } = openApp('/settings')
    const lufs = await screen.findByRole('textbox', { name: 'Loudness (LUFS)' })
    await user.clear(lufs)
    await user.type(lufs, '-16')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(mock.settings.target_lufs).toBe('-16'))
  })
})
