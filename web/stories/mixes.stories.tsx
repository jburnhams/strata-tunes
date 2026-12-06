import type { Meta, StoryObj } from '@storybook/react-vite'
import { createFails, mixesEmpty, mixesError, mixesLoading } from '../src/mocks/handlers'
import { AppAt } from './app-at'

// The Mixes screen in each server state.
const meta = { title: 'Screens/Mixes', render: () => <AppAt route="/" />, tags: ['visual-wide'] } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {}
export const Empty: Story = { beforeEach: ({ msw }) => msw.use(mixesEmpty) }
export const Loading: Story = { beforeEach: ({ msw }) => msw.use(mixesLoading) }
export const ServerError: Story = { beforeEach: ({ msw }) => msw.use(mixesError) }
/** Starting fails; press Start mix to see it. */
export const StartFails: Story = { beforeEach: ({ msw }) => msw.use(createFails), tags: ['no-visual'] }
export const Phone: Story = { tags: ['visual-phone'] }
