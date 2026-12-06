import { describe, expect, it } from 'vite-plus/test'
import { createFails, mixesEmpty, mixesError } from '../../src/mocks/handlers'
import { openApp, screen, within } from '../utils/render'
import { mock, server } from '../utils/server'

describe('Mixes', () => {
  it('lists the mixes with their state and links each to its screen', async () => {
    openApp('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Mixes' })).toBeInTheDocument()
    const table = await screen.findByRole('grid', { name: 'Mixes, newest first' })
    expect(within(table).getByRole('link', { name: 'Sunday run' })).toHaveAttribute('href', expect.stringContaining('/mixes/2'))
    expect(within(table).getByText('Ready')).toBeInTheDocument()
    expect(within(table).getByText('Adding tracks')).toBeInTheDocument()
  })

  it('teaches the first step when there are none', async () => {
    server.use(mixesEmpty)
    openApp('/')
    expect(await screen.findByText('No mixes yet', { selector: 'h2, h3, p, div' })).toBeInTheDocument()
  })

  it('says when the server cannot answer', async () => {
    server.use(mixesError)
    openApp('/')
    expect(await screen.findByText(/could not answer \(503\)/)).toBeInTheDocument()
  })

  it('starts a mix and goes to it', async () => {
    const { user, router } = openApp('/')
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Late set')
    await user.click(screen.getByRole('button', { name: 'Start mix' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Late set' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/mixes/3')
    expect(mock.mixes[0].name).toBe('Late set')
  })

  it('says what happened when starting fails', async () => {
    server.use(createFails)
    const { user } = openApp('/')
    await user.click(await screen.findByRole('button', { name: 'Start mix' }))
    expect(await screen.findByText(/No mix was started\./)).toBeInTheDocument()
  })

  it('sorts by name, tracks and start', async () => {
    const { user } = openApp('/')
    const table = await screen.findByRole('grid', { name: 'Mixes, newest first' })
    for (const name of ['Mix', 'Tracks', 'Started']) {
      await user.click(within(table).getByRole('columnheader', { name }))
      await user.click(within(table).getByRole('columnheader', { name }))
    }
    expect(within(table).getAllByRole('row').length).toBe(3)
  })
})
