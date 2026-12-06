import type { Meta, StoryObj } from '@storybook/react-vite'
import { mixAnalysing, mixDone, mixEmpty, mixError, mixFailedTrack, mixLoading, mixRenderFailed, mixRendering } from '../src/mocks/handlers'
import { AppAt } from './app-at'

// The Mix screen in each state of a mix and of its tracks.
const meta = { title: 'Screens/Mix', render: () => <AppAt route="/mixes/1" />, tags: ['visual-wide'] } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {}
export const NoTracks: Story = { beforeEach: ({ msw }) => msw.use(mixEmpty) }
export const Analysing: Story = { beforeEach: ({ msw }) => msw.use(mixAnalysing) }
export const TrackFailed: Story = { beforeEach: ({ msw }) => msw.use(mixFailedTrack) }
export const BeingMade: Story = { beforeEach: ({ msw }) => msw.use(mixRendering) }
/** The player needs the audio file; the mock serves none, so this shows the player's own empty state. */
export const Done: Story = { beforeEach: ({ msw }) => msw.use(mixDone), tags: ['no-visual'] }
export const MakingFailed: Story = { beforeEach: ({ msw }) => msw.use(mixRenderFailed) }
export const Loading: Story = { beforeEach: ({ msw }) => msw.use(mixLoading) }
export const ServerError: Story = { beforeEach: ({ msw }) => msw.use(mixError) }
export const Phone: Story = { tags: ['visual-phone'] }
