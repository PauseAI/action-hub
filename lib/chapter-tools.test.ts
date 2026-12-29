import { describe, it, expect } from 'vitest'
import { PURPOSES, ToolAnswersSchema, purposes, toolGaps, toolLabel } from './chapter-tools'

const blank = Object.fromEntries(PURPOSES.map((p) => [p.key, null]))
const answer = (tool: string, more: object = {}) => ({
  tool,
  otherName: null,
  link: null,
  note: null,
  ...more,
})
const problem = (purpose: string, a: object) => {
  const issue = ToolAnswersSchema.safeParse({ ...blank, [purpose]: a }).error?.issues[0]
  return issue && `${issue.path.join('.')}: ${issue.message}`
}
const NO_INVITES = 'Leave out invite links, as anyone who has one can join'

describe('what a chapter may answer', () => {
  it('refuses an invite wherever it is pasted, however it is written', () => {
    for (const invite of [
      'https://chat.whatsapp.com/Abc',
      'https://signal.group/#Abc',
      'https://DISCORD.gg/abc',
      'https://www.discord.com/invite/abc',
      'https://t.me/+abc',
      'https://join.slack.com/t/x/shared_invite/y',
    ]) {
      expect(problem('events', answer('luma', { link: invite })), invite).toBe(
        `events.link: ${NO_INVITES}`,
      )
      const note = `Join us: ${invite.replace('https://', '')}`
      expect(problem('website', answer('wix', { note })), note).toBe(`website.note: ${NO_INVITES}`)
      expect(problem('website', answer('other', { otherName: invite })), invite).toBe(
        `website.otherName: ${NO_INVITES}`,
      )
    }
  })

  it('does not mistake other addresses for invites', () => {
    for (const link of ['https://chat.me/x', 'https://part.me', 'https://t.media.org/x']) {
      expect(problem('events', answer('luma', { link })), link).toBeUndefined()
    }
  })

  it('takes no address of any kind for chat', () => {
    expect(problem('chat', answer('signal', { link: 'https://example.org' }))).toBe(
      `chat.link: ${NO_INVITES}`,
    )
    expect(problem('chat', answer('signal', { note: 'See http://example.org/join' }))).toBe(
      `chat.note: ${NO_INVITES}`,
    )
    for (const address of [
      'https://a.example/x',
      'pause.zulipchat.com/join/x',
      'zulip.example/x',
    ]) {
      expect(problem('chat', answer('other', { otherName: address })), address).toBe(
        `chat.otherName: ${NO_INVITES}`,
      )
      expect(problem('chat', answer('signal', { note: `At ${address}` })), address).toBe(
        `chat.note: ${NO_INVITES}`,
      )
    }
    expect(problem('chat', answer('other', { otherName: 'Element.io' }))).toBeUndefined()
    expect(
      problem('chat', answer('signal', { note: 'One group per city, e.g. the capital.' })),
    ).toBeUndefined()
  })

  it('takes only plain https links', () => {
    for (const link of [
      'javascript:alert(1)',
      'http://example.org',
      'example.org',
      'https://me:secret@example.org',
      'https:example.org/x',
      'https:/example.org/x',
      'https://',
    ]) {
      expect(problem('website', answer('wix', { link })), link).toBe(
        'website.link: Give a full address starting with https://',
      )
    }
  })

  it('takes only the tools offered for a purpose, and asks what "other" is', () => {
    expect(problem('chat', answer('trello'))).toMatch(/^chat\.tool: /)
    expect(problem('chat', answer('other'))).toBe('chat.otherName: Say what you use')
    expect(problem('chat', answer('other', { otherName: 'Matrix' }))).toBeUndefined()
  })

  it('drops what does not go with the tool chosen', () => {
    const parsed = ToolAnswersSchema.parse({
      ...blank,
      website: answer('nothing_yet', { link: 'https://example.org', note: ' Soon ' }),
      events: answer('luma', { otherName: 'Left over' }),
    })
    expect(parsed.website).toEqual(answer('nothing_yet', { note: 'Soon' }))
    expect(parsed.events).toEqual(answer('luma'))
  })
})

describe('showing the answers', () => {
  const chat = purposes.find((p) => p.key === 'chat')!

  it('names a tool, "other" by what it is, and one since dropped by its key', () => {
    expect(toolLabel(chat, { tool: 'signal', otherName: null })).toBe('Signal')
    expect(toolLabel(chat, { tool: 'other', otherName: 'Matrix' })).toBe('Matrix')
    expect(toolLabel(chat, { tool: 'icq', otherName: null })).toBe('icq')
  })

  it('tells "nothing yet" from not answered', () => {
    const { nothingYet, notAnswered } = toolGaps([
      { purpose: 'chat', tool: 'signal' },
      { purpose: 'events', tool: 'nothing_yet' },
    ])
    expect(nothingYet).toEqual(['Events'])
    expect(notAnswered).toHaveLength(PURPOSES.length - 2)
  })
})
