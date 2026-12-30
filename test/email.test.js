import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEPOSIT_STEPS_CID,
  DEPOSIT_STEPS_FILENAME,
  DEPOSIT_STEPS_PATH,
  DESIGNER_CLAIM_FALLBACK,
  DESIGNER_CLAIM_LINE,
  HOMEOWNER_NEXT_HEADING,
  codeEmail,
  createMailer,
  encodeRfc822,
  resendPayload,
  resultEmails,
  smtpPayload
} from '../src/email.js'
import { validClaimToken } from '../src/claimLink.js'
import {
  CLAIM_LINK_TEST_SECRET,
  CLAIM_LINK_TEST_VECTOR
} from './claimLink.fixture.js'

function sampleEntry(overrides = {}) {
  return {
    code: 'ABCD2345',
    prize_label: '$40 Grab voucher',
    prize_brand: 'Grab',
    event_name: 'Reno Fiesta',
    event_edition: 'November 2026',
    event_date: '2026-11-20',
    homeowner_name: 'Mei Lin Tan',
    homeowner_phone: '81234567',
    homeowner_email: 'mei@example.com',
    designer_name: 'Alicia Ong',
    designer_phone: '62345678',
    designer_email: 'alicia@studio.example',
    id_company: 'Studio Example',
    ...overrides
  }
}

function resultPair(entry = sampleEntry(), env = {
  CLAIM_LINK_SECRET: CLAIM_LINK_TEST_SECRET
}) {
  const messages = resultEmails({
    entry,
    spinUrl: 'https://win.renofiesta.sg/events/reno-fiesta-nov-2026/spin',
    whatsapp: '6588949268',
    env
  })
  return {
    homeowner: messages.find((item) => item.to === entry.homeowner_email),
    designer: messages.find((item) => item.to === entry.designer_email)
  }
}

function signedPair() {
  return resultPair()
}

function hasDepositAttachment(message) {
  const files = (message.attachments || []).filter((item) => item.contentDisposition === 'attachment')
  return files.some((item) => item.filename === DEPOSIT_STEPS_FILENAME && item.path === DEPOSIT_STEPS_PATH)
}

function decodeRaw(raw) {
  return Buffer.from(raw, 'base64url').toString('utf8')
}

function claimHrefs(html) {
  return [...String(html).matchAll(/href="(https:\/\/[^"]*\/claim\/[^"]+)"/g)].map((match) => match[1])
}

test('parallel outbox writes keep every message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'))
  const mailer = createMailer(dir)
  const total = 8
  await Promise.all(Array.from({ length: total }, (_, index) => mailer.send({
    to: `person${index}@example.com`,
    subject: 'Prize',
    text: `message ${index}`
  })))
  const recent = await mailer.recent(20)
  assert.equal(recent.length, total)
  const recipients = new Set(recent.map((row) => row.to))
  assert.equal(recipients.size, total)
})

test('deposit steps graphic is in the repo', () => {
  assert.equal(fs.existsSync(DEPOSIT_STEPS_PATH), true)
  assert.equal(fs.statSync(DEPOSIT_STEPS_PATH).size > 1000, true)
})

test('designer result email has a signed claim link and the deposit graphic attachment', () => {
  const { designer } = signedPair()
  assert.ok(designer)
  assert.match(designer.text, new RegExp(DESIGNER_CLAIM_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designer.html, new RegExp(DESIGNER_CLAIM_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designer.text, /history\.renofiesta\.sg/)
  assert.match(designer.html, /history\.renofiesta\.sg/)
  assert.match(designer.text, /sign in with this email address and your phone number/)
  assert.match(designer.html, /sign in with this email address and your phone number/)
  assert.match(designer.text, /verification code/)
  assert.match(designer.html, /verification code/)
  assert.match(designer.text, new RegExp(CLAIM_LINK_TEST_VECTOR.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designer.html, /Claim your prize/)
  assert.match(designer.html, new RegExp(`href="${CLAIM_LINK_TEST_VECTOR.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`))
  const hrefs = claimHrefs(designer.html)
  assert.equal(hrefs.length >= 1, true)
  for (const href of hrefs) {
    assert.equal(href, CLAIM_LINK_TEST_VECTOR.url)
    const token = href.slice(href.lastIndexOf('/') + 1)
    assert.equal(token, CLAIM_LINK_TEST_VECTOR.token)
    assert.equal(validClaimToken(token, CLAIM_LINK_TEST_SECRET), true)
  }
  assert.doesNotMatch(`${designer.text}\n${designer.html}`, /forms\.gle/)
  assert.equal(hasDepositAttachment(designer), true)
  assert.match(designer.html, new RegExp(`cid:${DEPOSIT_STEPS_CID}`))
  assert.equal(designer.attachments.some((item) => item.cid === DEPOSIT_STEPS_CID), true)
})

test('homeowner result email has the what-happens-next section, the deposit graphic, and no claim or form link', () => {
  const { homeowner } = signedPair()
  assert.ok(homeowner)
  assert.equal(hasDepositAttachment(homeowner), true)
  assert.match(homeowner.html, new RegExp(`cid:${DEPOSIT_STEPS_CID}`))
  assert.match(homeowner.text, new RegExp(HOMEOWNER_NEXT_HEADING))
  assert.match(homeowner.html, new RegExp(HOMEOWNER_NEXT_HEADING))
  assert.match(homeowner.text, /5–10% renovation deposit/)
  assert.match(homeowner.html, /5–10% renovation deposit/)
  assert.match(homeowner.text, /interior designer \(ID\)/)
  assert.match(homeowner.html, /interior designer \(ID\)/)
  assert.match(homeowner.text, /IDLah verifies the claim/)
  assert.match(homeowner.html, /IDLah verifies the claim/)
  assert.match(homeowner.text, /Please update your ID/)
  assert.match(homeowner.html, /Please update your ID/)
  assert.doesNotMatch(homeowner.text, /forms\.gle/)
  assert.doesNotMatch(homeowner.html, /forms\.gle/)
  assert.doesNotMatch(homeowner.text, /\/claim\//)
  assert.doesNotMatch(homeowner.html, /\/claim\//)
  assert.doesNotMatch(homeowner.text, /Claim your prize/)
  assert.doesNotMatch(homeowner.html, /Claim your prize/)
  assert.doesNotMatch(homeowner.text, /verification code/i)
  assert.doesNotMatch(homeowner.html, /verification code/i)
  assert.doesNotMatch(homeowner.text, /sign in with this email/i)
  assert.doesNotMatch(homeowner.html, /sign in with this email/i)
  assert.doesNotMatch(homeowner.text, /designer form/i)
  assert.doesNotMatch(homeowner.html, /designer form/i)
})

test('result emails keep the existing prize summary and omit a delivery address', () => {
  const { homeowner, designer } = signedPair()
  for (const message of [homeowner, designer]) {
    assert.equal(message.subject, 'You won $40 Grab voucher · Sure-Win Spin')
    assert.match(message.text, /The prize is delivered to the interior designer/)
    assert.match(message.html, /handed to the homeowner once the signed contract is confirmed/)
    assert.doesNotMatch(`${message.text}\n${message.html}`, /delivery address/i)
    assert.doesNotMatch(`${message.text}\n${message.html}`, /4 weeks/i)
    assert.doesNotMatch(message.text, /within 30 days/)
  }
})

test('signup code email has neither the claim link nor the deposit graphic', () => {
  const message = codeEmail({
    entry: sampleEntry(),
    spinUrl: 'https://win.renofiesta.sg/events/reno-fiesta-nov-2026/spin',
    whatsapp: '6588949268',
    mode: 'event_day'
  })
  assert.equal(message.attachments, undefined)
  assert.doesNotMatch(`${message.text}\n${message.html}`, /forms\.gle/)
  assert.doesNotMatch(`${message.text}\n${message.html}`, /\/claim\//)
  assert.doesNotMatch(message.html, /sure-win-deposit-steps/)
})

test('unset CLAIM_LINK_SECRET still builds result emails and falls back to WhatsApp', () => {
  const warnings = []
  const original = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  try {
    const { homeowner, designer } = resultPair(sampleEntry(), {})
    assert.ok(homeowner)
    assert.ok(designer)
    assert.equal(hasDepositAttachment(homeowner), true)
    assert.equal(hasDepositAttachment(designer), true)
    assert.match(homeowner.text, new RegExp(HOMEOWNER_NEXT_HEADING))
    assert.doesNotMatch(`${homeowner.text}\n${homeowner.html}`, /\/claim\//)
    assert.doesNotMatch(designer.html, /Claim your prize/)
    assert.doesNotMatch(`${designer.text}\n${designer.html}`, /\/claim\//)
    assert.doesNotMatch(`${designer.text}\n${designer.html}`, /forms\.gle/)
    assert.match(designer.text, new RegExp(DESIGNER_CLAIM_FALLBACK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(designer.html, /WhatsApp us/)
    assert.match(`${designer.text}\n${designer.html}`, /https:\/\/wa\.me\/6588949268/)
    assert.equal(warnings.some((line) => /CLAIM_LINK_SECRET is not set/.test(line)), true)
    assert.equal(warnings.some((line) => /test-claim-link-secret|CLAIM_LINK_SECRET=/.test(line)), false)
  } finally {
    console.warn = original
  }
})

test('stubbed SMTP transport receives the designer claim link and both graphic attachments', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-smtp-'))
  const sent = []
  const mailer = createMailer(dir, {
    async sendMail(port, secure, mail) {
      sent.push({ port, secure, mail })
    }
  })
  const { homeowner, designer } = signedPair()
  await mailer.send(homeowner)
  await mailer.send(designer)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].port, 465)
  assert.equal(sent[0].secure, true)

  const homeMail = sent[0].mail
  const designerMail = sent[1].mail
  assert.equal(homeMail.attachments.filter((item) => item.contentDisposition === 'attachment').length, 1)
  assert.equal(designerMail.attachments.filter((item) => item.contentDisposition === 'attachment').length, 1)
  assert.equal(homeMail.attachments[1].filename, DEPOSIT_STEPS_FILENAME)
  assert.equal(designerMail.attachments[1].path, DEPOSIT_STEPS_PATH)
  assert.doesNotMatch(`${homeMail.text}\n${homeMail.html}`, /forms\.gle/)
  assert.doesNotMatch(`${homeMail.text}\n${homeMail.html}`, /\/claim\//)
  assert.match(designerMail.text, new RegExp(CLAIM_LINK_TEST_VECTOR.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designerMail.html, /Claim your prize/)
})

test('smtp and resend payloads keep a normal file attachment', async () => {
  const { designer } = signedPair()
  const smtp = smtpPayload(designer)
  assert.equal(smtp.attachments.some((item) => item.contentDisposition === 'attachment' && item.filename === DEPOSIT_STEPS_FILENAME), true)
  const resend = await resendPayload(designer)
  const file = resend.attachments.find((item) => !item.content_id)
  const inline = resend.attachments.find((item) => item.content_id === DEPOSIT_STEPS_CID)
  assert.ok(file)
  assert.ok(inline)
  assert.equal(file.filename, DEPOSIT_STEPS_FILENAME)
  assert.equal(Buffer.from(file.content, 'base64').equals(fs.readFileSync(DEPOSIT_STEPS_PATH)), true)
})

test('gmail raw message attaches the graphic and keeps the claim link off the homeowner copy', async () => {
  const { homeowner, designer } = signedPair()
  const homeRaw = decodeRaw(await encodeRfc822(homeowner))
  const designerRaw = decodeRaw(await encodeRfc822(designer))
  assert.match(homeRaw, /Content-Disposition: attachment; filename="sure-win-deposit-steps.jpg"/)
  assert.match(homeRaw, /Content-ID: <sure-win-deposit-steps>/)
  assert.doesNotMatch(homeRaw, /forms\.gle/)
  assert.doesNotMatch(homeRaw, /\/claim\//)
  assert.match(homeRaw, /What happens next/)
  assert.match(designerRaw, /Content-Disposition: attachment; filename="sure-win-deposit-steps.jpg"/)
  assert.match(designerRaw, new RegExp(CLAIM_LINK_TEST_VECTOR.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})
