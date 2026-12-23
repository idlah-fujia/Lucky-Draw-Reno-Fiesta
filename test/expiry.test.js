import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { addCalendarMonths, eventExpired, eventExpiryDate, EVENT_CLOSED_MESSAGE } from '../src/events.js'
import { LocalStore } from '../src/storage/local.js'
import { LocalFiles } from '../src/files.js'
import { resetRateLimits, todaySGT } from '../src/http.js'

test('expiry is the end date plus two calendar months, including month ends', () => {
  assert.equal(addCalendarMonths('2026-12-31', 2), '2027-02-28')
  assert.equal(addCalendarMonths('2023-12-31', 2), '2024-02-29')
  assert.equal(addCalendarMonths('2024-12-31', 2), '2025-02-28')
  assert.equal(addCalendarMonths('2024-01-31', 2), '2024-03-31')
  assert.equal(addCalendarMonths('2026-11-30', 2), '2027-01-30')
  assert.equal(addCalendarMonths('2026-08-31', 2), '2026-10-31')
  assert.equal(addCalendarMonths('2024-02-29', 2), '2024-04-29')
  assert.equal(eventExpiryDate({ ends: '2026-12-31' }), '2027-02-28')
  assert.equal(eventExpiryDate({ date: '2026-12-31' }), '2027-02-28')
  assert.equal(eventExpired({ ends: '2026-12-31' }, '2027-02-28'), false)
  assert.equal(eventExpired({ ends: '2026-12-31' }, '2027-03-01'), true)
  assert.equal(eventExpired({ ends: '2023-12-31' }, '2024-02-29'), false)
  assert.equal(eventExpired({ ends: '2023-12-31' }, '2024-03-01'), true)
  assert.equal(eventExpired({}, '2030-01-01'), false)
})

test('an expired event is hidden from the public form and rejected on entry and spin', async () => {
  resetRateLimits()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spin-exp-'))
  const store = new LocalStore(dir)
  await store.ready()
  const files = new LocalFiles(path.join(dir, 'uploads'))
  await files.ready()
  const sent = { records: [], mode: 'log', async send(message) { this.records.push(message); return { status: 'logged' } }, async recent() { return [] } }
  const config = {
    whatsapp: '6588949268',
    kioskResetSeconds: 120,
    events: [
      { slug: 'still-open', name: 'Still Open', starts: '2026-11-01', ends: '2026-12-31', active: true },
      { slug: 'old-fest', name: 'Old Fest', starts: '2020-01-01', ends: '2020-01-31', active: true },
      { slug: 'leap-fest', name: 'Leap Fest', starts: '2023-12-01', ends: '2023-12-31', active: true }
    ],
    prizes: [{ id: 'GRAB40', brand: 'Grab', label: '$40 Grab voucher', weight: 1 }],
    slots: Array.from({ length: 32 }, () => 'GRAB40')
  }
  await store.setLiveSlug('old-fest')
  const app = createApp({
    store,
    files,
    mailer: sent,
    getConfig: () => config,
    adminPassword: 'test-password-1',
    fileSecret: 'test-secret',
    allowForcePrize: true
  })
  const boot = await (await app.request('/api/bootstrap')).json()
  assert.deepEqual(boot.events.map((event) => event.slug), ['still-open'])
  assert.equal(boot.events[0].expires, '2027-02-28')
  assert.equal(boot.events[0].expired, false)
  assert.equal(boot.liveSlug, '')
  assert.equal(boot.liveClosed, true)
  const closed = await (await app.request('/api/events/old-fest')).json()
  assert.equal(closed.closed, true)
  assert.equal(closed.event.expires, '2020-03-31')
  assert.equal(closed.event.expired, true)
  const leap = await (await app.request('/api/events/leap-fest')).json()
  assert.equal(leap.event.expires, '2024-02-29')
  assert.equal(leap.closed, true)

  const { ensureBootstrapAdmin } = await import('../src/users.js')
  await ensureBootstrapAdmin(store, { email: 'admin@renofiesta.sg', password: 'test-password-1', name: 'Admin' })
  const login = await app.request('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@renofiesta.sg', password: 'test-password-1' })
  })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const admin = await (await app.request('/api/admin/entries', { headers: { cookie } })).json()
  const old = admin.events.find((event) => event.slug === 'old-fest')
  assert.equal(old.expired, true)
  assert.equal(old.expires, '2020-03-31')
  assert.equal(admin.events.some((event) => event.slug === 'still-open'), true)

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const form = new FormData()
  for (const [key, value] of Object.entries({
    event_slug: 'old-fest',
    event_date: '2020-01-15',
    homeowner_name: 'Test Home',
    homeowner_phone: '80001111',
    homeowner_email: 'home@example.com',
    designer_name: 'Test Designer',
    designer_phone: '62345678',
    designer_email: 'designer@example.com',
    id_company: 'Studio',
    decl_contract: 'yes',
    decl_genuine: 'yes',
    decl_verify: 'yes',
    tnc: 'yes',
    mount: 'virtual'
  })) form.set(key, value)
  form.set('proof', new File([png], 'receipt.png', { type: 'image/png' }))
  const blocked = await (await app.request('/api/entries', { method: 'POST', body: form })).json()
  assert.equal(blocked.error, EVENT_CLOSED_MESSAGE)
  assert.equal(sent.records.length, 0)
  assert.equal((await store.list()).length, 0)

  await store.transaction((list) => {
    list.push({
      id: 'row-1',
      code: 'ABCDEFGH',
      status: 'submitted',
      event_slug: 'old-fest',
      event_name: 'Old Fest',
      homeowner_name: 'Test Home',
      homeowner_phone: '80001111',
      designer_name: 'Test Designer',
      designer_phone: '62345678',
      designer_email: 'designer@example.com',
      id_company: 'Studio'
    })
  })
  const lookup = await (await app.request('/api/spin/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'ABCDEFGH', event: 'old-fest', mount: 'events' })
  })).json()
  assert.equal(lookup.error, EVENT_CLOSED_MESSAGE)
  const virtualSpin = await (await app.request('/api/spin/go', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'ABCDEFGH', mount: 'virtual' })
  })).json()
  assert.equal(virtualSpin.error, EVENT_CLOSED_MESSAGE)
  assert.equal((await store.list())[0].prize_id || '', '')
  assert.equal(todaySGT().length, 10)
})
