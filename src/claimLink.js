import { createHmac, timingSafeEqual } from 'node:crypto'

/** Default claim portal origin. Override with CLAIM_BASE_URL. */
export const DEFAULT_CLAIM_BASE_URL = 'https://history.renofiesta.sg'

export function claimLinkSecret(env = process.env) {
  return String(env.CLAIM_LINK_SECRET || '').trim()
}

export function claimBaseUrl(env = process.env) {
  const raw = String(env.CLAIM_BASE_URL || '').trim() || DEFAULT_CLAIM_BASE_URL
  return raw.replace(/\/+$/, '')
}

/** Spaces removed and uppercased, matching the Entries sheet `code` column. */
export function normalizeSpinCode(code) {
  return String(code || '').replace(/\s+/g, '').toUpperCase()
}

/** base64url (no padding) of the compact spin code. */
export function claimPayload(code) {
  return Buffer.from(normalizeSpinCode(code), 'utf8').toString('base64url')
}

/**
 * HMAC-SHA256 of the payload bytes, full 32-byte digest, base64url with no padding.
 * The signed message is the payload string, not the raw spin code.
 */
export function claimSignature(payload, secret) {
  return createHmac('sha256', secret).update(String(payload), 'utf8').digest('base64url')
}

/** `{payload}.{sig}` as specified by the shared claim-link contract. */
export function claimToken(code, secret) {
  const payload = claimPayload(code)
  return `${payload}.${claimSignature(payload, secret)}`
}

export function claimUrl(code, env = process.env) {
  const secret = claimLinkSecret(env)
  if (!secret) return ''
  return `${claimBaseUrl(env)}/claim/${claimToken(code, secret)}`
}

export function validClaimToken(token, secret) {
  if (!token || !secret) return false
  const parts = String(token).split('.')
  if (parts.length !== 2) return false
  const [payload, sig] = parts
  if (!payload || !sig) return false
  let decoded = ''
  try {
    decoded = Buffer.from(payload, 'base64url').toString('utf8')
  } catch {
    return false
  }
  if (!decoded || claimPayload(decoded) !== payload) return false
  const expected = Buffer.from(claimSignature(payload, secret))
  const given = Buffer.from(String(sig))
  if (expected.length !== given.length) return false
  return timingSafeEqual(expected, given)
}
