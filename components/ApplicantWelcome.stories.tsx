import type { Meta, StoryObj } from '@storybook/react'
import ApplicantWelcome from './ApplicantWelcome'

const meta: Meta<typeof ApplicantWelcome> = {
  title: 'Home/ApplicantWelcome',
  component: ApplicantWelcome,
  args: {
    name: 'Ann Applicant',
    chapterName: 'PauseAI UK',
    waiting: { projects: 12, matching: 3, requests: 5 },
    hasSkills: true,
    hasBio: true,
  },
}

export default meta
type Story = StoryObj<typeof ApplicantWelcome>

export const WorkWaiting: Story = {}

export const JustSignedUp: Story = {
  args: { waiting: { projects: 4, matching: 0, requests: 0 }, hasSkills: false, hasBio: false },
}

export const NothingOpen: Story = {
  args: { chapterName: null, waiting: { projects: 0, matching: 0, requests: 0 } },
}
