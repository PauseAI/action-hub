import sharp from 'sharp'
import { ORPCError } from '@orpc/server'
import type { LumaImageType } from './luma'
import { MAX_COVER_BYTES } from './onboarding'
import { MAX_INPUT_PIXELS } from './profile-picture-server'

/** Luma's covers are square; anything larger than this is shrunk to fit. */
export const COVER_MAX_SIDE = 2400
const FORMAT_MESSAGE = 'Upload a JPEG or PNG image'

function refuse(message: string): never {
  throw new ORPCError('BAD_REQUEST', { message })
}

/**
 * An uploaded cover, sent as a base64 `data:` URL, ready for Luma: JPEG or PNG by what it decodes
 * as, whatever it claimed, turned upright and re-encoded, which drops its metadata, location
 * included.
 */
export async function toLumaCover(
  dataUrl: string,
): Promise<{ image: Uint8Array<ArrayBuffer>; contentType: LumaImageType }> {
  const base64 = /^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)?.[1]
  if (base64 === undefined) refuse(FORMAT_MESSAGE)
  const input = Buffer.from(base64, 'base64')
  if (input.length > MAX_COVER_BYTES) {
    refuse(`Covers must be ${MAX_COVER_BYTES / 1024 / 1024} MB or smaller`)
  }
  const metadata = await sharp(input, { limitInputPixels: false })
    .metadata()
    .catch(() => null)
  if (!metadata || (metadata.format !== 'jpeg' && metadata.format !== 'png')) {
    refuse(FORMAT_MESSAGE)
  }
  const format = metadata.format
  if (metadata.width * metadata.height > MAX_INPUT_PIXELS) {
    refuse(`Covers must be ${MAX_INPUT_PIXELS / 1_000_000} megapixels or smaller`)
  }
  const pipeline = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(COVER_MAX_SIDE, COVER_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
  const output = await (format === 'jpeg' ? pipeline.jpeg({ quality: 90 }) : pipeline.png())
    .toBuffer()
    .catch(() => refuse('That image could not be read'))
  return { image: new Uint8Array(output), contentType: `image/${format}` }
}
