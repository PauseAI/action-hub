import type { SendEmailCommand } from '@aws-sdk/client-sesv2'
import { GuardedTransport, SesTransport, type SesClient } from '@/lib/email-transport'

/**
 * Stands in for the SES client behind the real SesTransport and GuardedTransport, so a test
 * sees what the live path answers. Pass `ses.transport()` to `setEmailTransport`.
 */
export class FakeSes {
  readonly commands: SendEmailCommand[] = []
  private error: Error | undefined

  transport(): GuardedTransport {
    const config = {
      STUB_EMAIL: false,
      RESEND_API_KEY: undefined,
      FROM_EMAIL: 'Action Hub <from@example.com>',
      REPLY_TO_EMAIL: undefined,
      EMAIL_PROVIDER: 'ses',
      AWS_REGION: 'eu-west-1',
      SES_CONFIGURATION_SET: 'action-hub',
    }
    const send = async (command: SendEmailCommand) => {
      if (this.error) throw this.error
      this.commands.push(command)
      return { MessageId: `ses-message-${this.commands.length}` }
    }
    return new GuardedTransport(new SesTransport(config, { send } as unknown as SesClient))
  }

  /** Makes every send fail as SES reports an error: by exception name, with a message. */
  refuse(name: string, message: string): void {
    this.error = Object.assign(new Error(message), { name })
  }

  /** The addresses mail was sent to, in order. */
  get recipients(): string[] {
    return this.commands.flatMap((c) => c.input.Destination?.ToAddresses ?? [])
  }
}
