import { describe, it, expect } from 'vitest'
import { failureFrom } from './email-delivery'

const named = (name: string, extra: object = {}) =>
  Object.assign(new Error('raw detail'), { name, ...extra })

describe('failureFrom', () => {
  it.each([
    ['UnrecognizedClientException', 'credentials'],
    ['CredentialsProviderError', 'credentials'],
    ['AccessDeniedException', 'credentials'],
    ['MessageRejected', 'rejected'],
    ['MailFromDomainNotVerifiedException', 'rejected'],
    ['NotFoundException', 'configuration'],
    ['TooManyRequestsException', 'throttled'],
    ['SendingPausedException', 'paused'],
    ['TimeoutError', 'unavailable'],
    ['SomethingNew', 'unknown'],
    ['constructor', 'unknown'],
  ])('reads the SES error %s as %s', (name, reason) => {
    expect(failureFrom(named(name))).toBe(reason)
  })

  it('reads the status SES answered with when the name says nothing', () => {
    expect(failureFrom(named('Odd', { $metadata: { httpStatusCode: 503 } }))).toBe('unavailable')
    expect(failureFrom(named('Odd', { $metadata: { httpStatusCode: 429 } }))).toBe('throttled')
    expect(failureFrom(named('Odd', { $metadata: { httpStatusCode: 418 } }))).toBe('unknown')
    expect(failureFrom(named('Odd', { $metadata: { httpStatusCode: 401 } }))).toBe('credentials')
  })

  it('reads a connection that never opened as unavailable', () => {
    for (const code of ['ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'])
      expect(failureFrom(named('Error', { code })), code).toBe('unavailable')
  })

  it('has an answer for what is not an error at all', () => {
    for (const odd of [undefined, null, 'text', 7]) expect(failureFrom(odd)).toBe('unknown')
  })
})
