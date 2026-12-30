import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { cookies } from './http.js'

const COOKIE = 'sws_session'
const MAX_AGE = 60 * 60 * 14

export function loadFileSecret(dataDir) {
  if (process.env.FILE_LINK_SECRET) return process.env.FILE_LINK_SECRET
  const file = path.join(dataDir, 'file-secret.txt')
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(file, randomBytes(32).toString('hex'))
  }
  return fs.readFileSync(file, 'utf8').trim()
}

export function loadSessionSecret(fileSecret) {
  const dedicated = String(process.env.SESSION_SECRET || '').trim()
  if (dedicated) return dedicated
  console.warn('SESSION_SECRET is not set. Admin sessions fall back to FILE_LINK_SECRET until SESSION_SECRET is added. Set SESSION_SECRET on the host to separate session signing from proof-file links.')
  return fileSecret
}

export function sessionSecrets(sessionSecret, fileSecret) {
  const secrets = []
  for (const secret of [sessionSecret, fileSecret]) {
    const value = String(secret || '')
    if (value && !secrets.includes(value)) secrets.push(value)
  }
  return secrets
}

export function adminPassword() {
  const password = process.env.ADMIN_PASSWORD
  if (!password || password.length < 8) {
    throw new Error('Set ADMIN_PASSWORD in .env to at least 8 characters before starting.')
  }
  return password
}

function sign(payload, password) {
  return createHmac('sha256', password).update(payload).digest('base64url')
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left))
  const b = Buffer.from(String(right))
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function passwordFingerprint(passwordHash, secret) {
  return createHmac('sha256', String(secret || '')).update(`admin-pw:${passwordHash || ''}`).digest('base64url').slice(0, 22)
}

export function adminCookie(password, now = Date.now()) {
  const exp = now + MAX_AGE * 1000
  const payload = String(exp)
  return `${payload}.${sign(payload, password)}`
}

export function adminCookieHeader(token, { secure = false, clear = false } = {}) {
  const bits = [
    `${COOKIE}=${clear ? '' : token}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${clear ? 0 : MAX_AGE}`,
    'SameSite=Lax'
  ]
  if (secure) bits.push('Secure')
  return bits.join('; ')
}

export function readAdmin(c, password) {
  const token = cookies(c)[COOKIE]
  if (!token) return false
  const [payload, mac] = token.split('.')
  if (!payload || !mac) return false
  const exp = Number(payload)
  if (!Number.isFinite(exp) || exp < Date.now()) return false
  const expected = Buffer.from(sign(payload, password))
  const given = Buffer.from(mac)
  if (expected.length !== given.length) return false
  return timingSafeEqual(expected, given)
}

export function sessionToken(userId, secret, now = Date.now(), passwordHash = '') {
  const exp = now + MAX_AGE * 1000
  const fingerprint = passwordFingerprint(passwordHash, secret)
  const payload = `${userId}.${exp}.${fingerprint}`
  return `${payload}.${sign(payload, secret)}`
}

function verifyMac(payload, mac, secrets) {
  for (const secret of secrets) {
    if (safeEqual(sign(payload, secret), mac)) return secret
  }
  return ''
}

export function readSession(c, secret) {
  const token = cookies(c)[COOKIE]
  if (!token) return null
  const secrets = Array.isArray(secret) ? secret.filter(Boolean) : [secret].filter(Boolean)
  if (!secrets.length) return null
  const parts = token.split('.')
  if (parts.length === 3) {
    const [userId, expRaw, mac] = parts
    const exp = Number(expRaw)
    if (!userId || !Number.isFinite(exp) || exp < Date.now()) return null
    const payload = `${userId}.${expRaw}`
    if (!verifyMac(payload, mac, secrets)) return null
    return { userId, fingerprint: '', legacy: true }
  }
  if (parts.length !== 4) return null
  const [userId, expRaw, fingerprint, mac] = parts
  const exp = Number(expRaw)
  if (!userId || !fingerprint || !Number.isFinite(exp) || exp < Date.now()) return null
  const payload = `${userId}.${expRaw}.${fingerprint}`
  const matched = verifyMac(payload, mac, secrets)
  if (!matched) return null
  return { userId, fingerprint, secret: matched, legacy: false }
}

export function sessionMatchesUser(session, user) {
  if (!session || !user) return false
  if (session.legacy || !session.fingerprint) return true
  const expected = passwordFingerprint(user.password_hash, session.secret)
  return safeEqual(expected, session.fingerprint)
}

export function passwordsMatch(given, expected) {
  const a = Buffer.from(String(given))
  const b = Buffer.from(String(expected))
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
