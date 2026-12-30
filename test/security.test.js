import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac } from 'node:crypto'
import { createApp } from '../src/app.js'
import { LocalStore } from '../src/storage/local.js'
import { LocalFiles } from '../src/files.js'
import { proxyClientIp, resetRateLimits, todaySGT } from '../src/http.js'
import { CONTENT_SECURITY_POLICY } from '../src/security.js'
import { passwordFingerprint, sessionToken } from '../src/auth.js'
import { ensureBootstrapAdmin } from '../src/users.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

function testConfig() {
  return {
    whatsapp: '6588949268',
    kioskResetSeconds: 120,
    invalidResetSeconds: 12,
    idleResetSeconds: 90,
    events: [
      { slug: 'reno-fiesta-nov-2026', name: 'Reno Fiesta', edition: 'November 2026', starts: '2020-01-01', ends: '2035-12-31', active: true }
    ],
    prizes: [
      { id: 'GRAB40', brand: 'Grab', label: '$40 Grab voucher', weight: 50 },
      { id: 'IPHONE', brand: 'Apple', label: 'iPhone Duo or iPhone 18 Pro Max', weight: 1, oncePerEvent: true }
    ],
    slots: Array.from({ length: 32 }, (_, index) => (index === 8 ? 'IPHONE' : 'GRAB40'))
  }
}

function mailer() {
  return {
    mode: 'log',
    async send(message) { return { ...message, status: 'logged', error: '' } },
    async recent() { return [] }
  }
}

async function build(options = {}) {
  resetRateLimits()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spin-sec-'))
  const store = options.store || new LocalStore(dir)
  await store.ready()
  const files = new LocalFiles(path.join(dir, 'uploads'))
  await files.ready()
  const app = createApp({
    store,
    files,
    mailer: mailer(),
    getConfig: testConfig,
    adminPassword: 'test-password-1',
    fileSecret: options.fileSecret || 'test-secret',
    sessionSecret: options.sessionSecret,
    allowForcePrize: true
  })
  await ensureBootstrapAdmin(store, { email: 'admin@renofiesta.sg', password: 'test-password-1', name: 'Admin' })
  return { app, store, dir }
}

function entryForm(overrides = {}) {
  const data = new FormData()
  const fields = {
    event_slug: 'reno-fiesta-nov-2026',
    event_date: todaySGT(),
    homeowner_name: 'Mei Lin Tan',
    homeowner_phone: '81234567',
    homeowner_email: 'Mei@Example.com',
    decl_contract: 'yes',
    decl_genuine: 'yes',
    decl_verify: 'yes',
    tnc: 'yes',
    designer_name: 'Alicia Ong',
    designer_phone: '62345678',
    designer_email: 'alicia@studio.example',
    id_company: 'Studio Example',
    ...overrides
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value == null || key === 'proof') continue
    data.set(key, value)
  }
  data.set('proof', new File([png], 'receipt.png', { type: 'image/png' }))
  return data
}

async function json(res) {
  const body = await res.json()
  return { status: res.status, body, headers: res.headers }
}

function withEnv(vars, fn) {
  const previous = {}
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key]
    if (value == null) delete process.env[key]
    else process.env[key] = value
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value == null) delete process.env[key]
        else process.env[key] = value
      }
    })
}

test('proxy client IP uses the rightmost X-Forwarded-For hop', () => {
  assert.equal(proxyClientIp({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8' }), '8.8.8.8')
  assert.equal(proxyClientIp({ get: (name) => name === 'x-forwarded-for' ? '1.1.1.1, 10.0.0.8' : '' }), '10.0.0.8')
})

test('TRUST_PROXY ignores a spoofed leftmost X-Forwarded-For address', async () => {
  await withEnv({ TRUST_PROXY: '1', TRUST_CF_CONNECTING_IP: '0' }, async () => {
    const { app } = await build()
    for (let i = 0; i < 8; i += 1) {
      const res = await app.request('/api/admin/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${i}, 198.51.100.10`
        },
        body: JSON.stringify({ email: `try${i}@example.com`, password: 'wrong-password' })
      })
      assert.equal(res.status, 401)
    }
    const blocked = await app.request('/api/admin/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.99, 198.51.100.10'
      },
      body: JSON.stringify({ email: 'other@example.com', password: 'wrong-password' })
    })
    assert.equal(blocked.status, 429)
    const otherIp = await app.request('/api/admin/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.99, 198.51.100.20'
      },
      body: JSON.stringify({ email: 'fresh@example.com', password: 'wrong-password' })
    })
    assert.equal(otherIp.status, 401)
  })
})

test('CF-Connecting-IP is ignored unless TRUST_CF_CONNECTING_IP=1', async () => {
  await withEnv({ TRUST_PROXY: '1', TRUST_CF_CONNECTING_IP: '0' }, async () => {
    assert.equal(proxyClientIp({
      'cf-connecting-ip': '192.0.2.9',
      'x-forwarded-for': '203.0.113.1, 198.51.100.10'
    }), '198.51.100.10')
  })
  await withEnv({ TRUST_PROXY: '1', TRUST_CF_CONNECTING_IP: '1' }, async () => {
    assert.equal(proxyClientIp({
      'cf-connecting-ip': '192.0.2.9',
      'x-forwarded-for': '203.0.113.1, 198.51.100.10'
    }), '192.0.2.9')
  })
})

test('admin login is throttled per email as well as per IP', async () => {
  await withEnv({ TRUST_PROXY: '1' }, async () => {
    const { app } = await build()
    for (let i = 0; i < 10; i += 1) {
      const res = await app.request('/api/admin/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `198.51.100.${i + 1}`
        },
        body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'wrong-password' })
      })
      assert.equal(res.status, 401)
    }
    const blocked = await app.request('/api/admin/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.80'
      },
      body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'test-password-1' })
    })
    assert.equal(blocked.status, 429)
  })
})

test('public entry and spin routes enforce per-IP rate limits', async () => {
  const { app } = await build()
  let lastEntry = 0
  for (let i = 0; i < 80; i += 1) {
    const res = await app.request('/api/entries', { method: 'POST', body: new FormData() })
    lastEntry = res.status
    assert.notEqual(res.status, 429)
  }
  assert.equal(lastEntry, 400)
  const entryBlocked = await app.request('/api/entries', { method: 'POST', body: entryForm() })
  assert.equal(entryBlocked.status, 429)

  resetRateLimits()
  let lastSpin = 0
  for (let i = 0; i < 240; i += 1) {
    const res = await app.request('/api/spin/lookup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '!!!!!!!!' })
    })
    lastSpin = res.status
    assert.notEqual(res.status, 429)
  }
  assert.equal(lastSpin, 400)
  const spinBlocked = await app.request('/api/spin/go', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'ABCD2345' })
  })
  assert.equal(spinBlocked.status, 429)
})

test('security headers and robots.txt are present on HTML and API responses', async () => {
  const { app } = await build()
  const page = await app.request('/events')
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains')
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(page.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY)
  assert.match(page.headers.get('permissions-policy') || '', /camera=\(self\)/)
  assert.match(page.headers.get('permissions-policy') || '', /autoplay=\(self\)/)
  assert.match(page.headers.get('content-security-policy') || '', /font-src 'self'/)
  assert.doesNotMatch(page.headers.get('content-security-policy') || '', /fonts\.googleapis\.com/)
  assert.doesNotMatch(page.headers.get('content-security-policy') || '', /fonts\.gstatic\.com/)
  assert.match(page.headers.get('content-security-policy') || '', /'unsafe-inline'/)
  const health = await json(await app.request('/api/health'))
  assert.equal(health.status, 200)
  assert.deepEqual(health.body, { ok: true })
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
  const robots = await app.request('/robots.txt')
  assert.equal(robots.status, 200)
  assert.match(robots.headers.get('content-type') || '', /text\/plain/)
  assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n')
})

test('SESSION_SECRET is optional and FILE_LINK_SECRET still signs sessions', async () => {
  const { app } = await build({ fileSecret: 'file-secret-value' })
  const login = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'test-password-1' })
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const session = await app.request('/api/admin/session', { headers: { cookie } })
  assert.equal(session.status, 200)
})

test('a dedicated SESSION_SECRET signs new cookies and still accepts FILE_LINK_SECRET cookies', async () => {
  const { app, store } = await build({ fileSecret: 'file-secret-value', sessionSecret: 'session-secret-value' })
  const login = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'test-password-1' })
  })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const token = cookie.slice(cookie.indexOf('=') + 1)
  const payload = token.split('.').slice(0, 3).join('.')
  const expected = createHmac('sha256', 'session-secret-value').update(payload).digest('base64url')
  assert.equal(token.split('.')[3], expected)

  const users = await store.readUsers()
  const user = users[0]
  const legacyExp = Date.now() + 60_000
  const legacyPayload = `${user.id}.${legacyExp}`
  const legacyMac = createHmac('sha256', 'file-secret-value').update(legacyPayload).digest('base64url')
  const legacy = await app.request('/api/admin/session', {
    headers: { cookie: `sws_session=${legacyPayload}.${legacyMac}` }
  })
  assert.equal(legacy.status, 200)
})

test('changing a password invalidates fingerprint-bound admin sessions', async () => {
  const { app, store } = await build()
  const login = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'test-password-1' })
  })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const users = await store.readUsers()
  const admin = users.find((user) => user.role === 'admin')
  const changed = await json(await app.request(`/api/admin/users/${admin.id}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'password', password: 'new-password-9' })
  }))
  assert.equal(changed.status, 200, changed.body.error)
  const stale = await app.request('/api/admin/session', { headers: { cookie } })
  assert.equal(stale.status, 401)
  const again = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'new-password-9' })
  })
  assert.equal(again.status, 200)
})

test('unauthenticated health is minimal and 500 responses stay generic', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spin-500-'))
  const store = new LocalStore(dir)
  await store.ready()
  store.listEvents = async () => {
    throw new Error('database password=super-secret host=internal')
  }
  const { app } = await build({ store })
  const health = await json(await app.request('/api/health'))
  assert.deepEqual(health.body, { ok: true })
  assert.equal(health.body.storage, undefined)
  assert.equal(health.body.renocode, undefined)
  const boom = await json(await app.request('/api/bootstrap'))
  assert.equal(boom.status, 500)
  assert.equal(boom.body.error, 'Something went wrong. Please try again.')
  assert.doesNotMatch(JSON.stringify(boom.body), /super-secret|internal|password=/)
})

test('CSRF checks reject cross-site state changes and allow same-origin posts', async () => {
  const { app } = await build()
  const blockedOrigin = await app.request('http://localhost/api/spin/lookup', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
      host: 'localhost'
    },
    body: JSON.stringify({ code: 'ABCD2345' })
  })
  assert.equal(blockedOrigin.status, 403)

  const blockedFetch = await app.request('http://localhost/api/entries', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site' },
    body: entryForm()
  })
  assert.equal(blockedFetch.status, 403)

  const allowed = await app.request('http://localhost/api/spin/lookup', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      host: 'localhost',
      'sec-fetch-site': 'same-origin'
    },
    body: JSON.stringify({ code: 'ABCD2345' })
  })
  assert.notEqual(allowed.status, 403)

  const proxied = await withEnv({ TRUST_PROXY: '1', PUBLIC_BASE_URL: '' }, async () => {
    return app.request('http://localhost/api/spin/lookup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://lucky-draw-reno-fiesta.onrender.com',
        host: 'localhost',
        'x-forwarded-host': 'lucky-draw-reno-fiesta.onrender.com',
        'x-forwarded-proto': 'https'
      },
      body: JSON.stringify({ code: 'ABCD2345' })
    })
  })
  assert.notEqual(proxied.status, 403)
})

test('password fingerprints are bound to the signing secret', () => {
  const a = passwordFingerprint('scrypt$hash', 'secret-a')
  const b = passwordFingerprint('scrypt$hash', 'secret-b')
  assert.notEqual(a, b)
  const token = sessionToken('user-1', 'secret-a', Date.now(), 'scrypt$hash')
  assert.equal(token.split('.').length, 4)
})
