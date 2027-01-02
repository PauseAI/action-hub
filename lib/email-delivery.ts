/** Where an email was handed: a real provider, the development stub, or nowhere. */
export type EmailProvider = 'ses' | 'stub' | 'none'

/**
 * Why an email was not accepted, in words fit to show an admin. None quotes the provider,
 * whose own message can hold a key or an address.
 */
export const DELIVERY_FAILURES = {
  not_configured: 'No email provider is set up on this server.',
  bounce: 'The address is suppressed, because an earlier email to it bounced.',
  complaint: 'The address is suppressed, because an earlier email to it was marked as spam.',
  hourly_cap: 'Action Hub has reached its hourly limit for this kind of email.',
  recipient_limit: 'This address has had as many of these emails as it may in an hour.',
  check_failed: 'Action Hub could not check its suppression list and limits, so it sent nothing.',
  credentials: 'The provider refused our credentials, or they lack permission to send.',
  configuration: 'The provider does not know the configuration set or resource we named.',
  rejected:
    'The provider refused the message. Check that the sender address and its domain are verified, and that the account may send to any address (SES is not in its sandbox). The server log has the exact reason.',
  throttled: 'The provider says we are over our sending rate or quota.',
  paused: 'The provider has paused or suspended sending for our account.',
  unavailable: 'The provider could not be reached, or had an error of its own.',
  unknown: 'The provider did not accept the email. The server log has the details.',
} as const

export type DeliveryFailure = keyof typeof DELIVERY_FAILURES

/** What became of one email. Accepted means the provider took it, not that it arrived. */
export type Delivery =
  | { accepted: true; provider: EmailProvider; messageId?: string }
  | { accepted: false; provider: EmailProvider; reason: DeliveryFailure }

/** The names SES's exceptions and Node's socket errors go by. */
const ERROR_NAMES: Partial<Record<DeliveryFailure, string[]>> = {
  credentials: [
    'AccessDeniedException',
    'CredentialsProviderError',
    'ExpiredTokenException',
    'IncompleteSignature',
    'InvalidClientTokenId',
    'InvalidSignatureException',
    'MissingAuthenticationTokenException',
    'SignatureDoesNotMatch',
    'UnrecognizedClientException',
  ],
  configuration: ['NotFoundException'],
  rejected: ['BadRequestException', 'MailFromDomainNotVerifiedException', 'MessageRejected'],
  throttled: ['LimitExceededException', 'TooManyRequestsException'],
  paused: ['AccountSuspendedException', 'SendingPausedException'],
  unavailable: [
    'AbortError',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EPIPE',
    'ETIMEDOUT',
    'InternalServiceErrorException',
    'TimeoutError',
  ],
}

const REASON_BY_NAME = new Map(
  Object.entries(ERROR_NAMES).flatMap(([reason, names]) =>
    names.map((name) => [name, reason as DeliveryFailure] as const),
  ),
)

/** Sorts an error from the provider into a reason, by its name and status and never its text. */
export function failureFrom(err: unknown): DeliveryFailure {
  const { name, code, $metadata } = (err ?? {}) as {
    name?: string
    code?: string
    $metadata?: { httpStatusCode?: number }
  }
  const status = $metadata?.httpStatusCode ?? 0
  const named = REASON_BY_NAME.get(name ?? '') ?? REASON_BY_NAME.get(code ?? '')
  if (named) return named
  if (status === 401) return 'credentials'
  if (status === 429) return 'throttled'
  return status >= 500 ? 'unavailable' : 'unknown'
}

/** Whether an email refused for `reason` may have gone all the same, its answer lost or late. */
export const mayHaveGone = (reason: DeliveryFailure) =>
  reason === 'unavailable' || reason === 'unknown'
