import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEPOSIT_STEPS_CID,
  DEPOSIT_STEPS_FILENAME,
  DEPOSIT_STEPS_PATH,
  DESIGNER_FORM_URL,
  codeEmail,
  createMailer,
  encodeRfc822,
  resendPayload,
  resultEmails,
  smtpPayload
} from '../src/email.js'

const FORM_LINE = 'After the deal is finally confirmed and the down payment has been made, submit this form:'

function sampleEntry() {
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
    id_company: 'Studio Example'
  }
}

function resultPair() {
  const messages = resultEmails({
    entry: sampleEntry(),
    spinUrl: 'https://win.renofiesta.sg/events/reno-fiesta-nov-2026/spin',
    whatsapp: '6588949268'
  })
  return {
    homeowner: messages.find((item) => item.to === 'mei@example.com'),
    designer: messages.find((item) => item.to === 'alicia@studio.example')
  }
}

function hasDepositAttachment(message) {
  const files = (message.attachments || []).filter((item) => item.contentDisposition === 'attachment')
  return files.some((item) => item.filename === DEPOSIT_STEPS_FILENAME && item.path === DEPOSIT_STEPS_PATH)
}

function decodeRaw(raw) {
  return Buffer.from(raw, 'base64url').toString('utf8')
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

test('designer result email has the form link and the deposit graphic attachment', () => {
  const { designer } = resultPair()
  assert.ok(designer)
  assert.match(designer.text, new RegExp(FORM_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designer.text, new RegExp(DESIGNER_FORM_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designer.html, /Submit the designer form/)
  assert.match(designer.html, new RegExp(`href="${DESIGNER_FORM_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`))
  assert.equal(hasDepositAttachment(designer), true)
  assert.match(designer.html, new RegExp(`cid:${DEPOSIT_STEPS_CID}`))
  assert.equal(designer.attachments.some((item) => item.cid === DEPOSIT_STEPS_CID), true)
})

test('homeowner result email has the deposit graphic attachment and no form link', () => {
  const { homeowner } = resultPair()
  assert.ok(homeowner)
  assert.equal(hasDepositAttachment(homeowner), true)
  assert.match(homeowner.html, new RegExp(`cid:${DEPOSIT_STEPS_CID}`))
  assert.doesNotMatch(homeowner.text, /forms\.gle/)
  assert.doesNotMatch(homeowner.html, /forms\.gle/)
  assert.doesNotMatch(homeowner.text, /designer form/i)
  assert.doesNotMatch(homeowner.html, /designer form/i)
})

test('result emails keep the existing prize summary and omit a delivery address', () => {
  const { homeowner, designer } = resultPair()
  for (const message of [homeowner, designer]) {
    assert.equal(message.subject, 'You won $40 Grab voucher · Sure-Win Spin')
    assert.match(message.text, /The prize is delivered to the interior designer/)
    assert.match(message.html, /handed to the homeowner once the signed contract is confirmed/)
    assert.doesNotMatch(`${message.text}\n${message.html}`, /delivery address/i)
    assert.doesNotMatch(message.text, /within 30 days/)
  }
})

test('signup code email has neither the designer form nor the deposit graphic', () => {
  const message = codeEmail({
    entry: sampleEntry(),
    spinUrl: 'https://win.renofiesta.sg/events/reno-fiesta-nov-2026/spin',
    whatsapp: '6588949268',
    mode: 'event_day'
  })
  assert.equal(message.attachments, undefined)
  assert.doesNotMatch(`${message.text}\n${message.html}`, /forms\.gle/)
  assert.doesNotMatch(message.html, /sure-win-deposit-steps/)
})

test('stubbed SMTP transport receives the designer form and both graphic attachments', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-smtp-'))
  const sent = []
  const mailer = createMailer(dir, {
    async sendMail(port, secure, mail) {
      sent.push({ port, secure, mail })
    }
  })
  const { homeowner, designer } = resultPair()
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
  assert.match(designerMail.text, new RegExp(DESIGNER_FORM_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(designerMail.html, /Submit the designer form/)
})

test('smtp and resend payloads keep a normal file attachment', async () => {
  const { designer } = resultPair()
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

test('gmail raw message attaches the graphic and keeps the form off the homeowner copy', async () => {
  const { homeowner, designer } = resultPair()
  const homeRaw = decodeRaw(await encodeRfc822(homeowner))
  const designerRaw = decodeRaw(await encodeRfc822(designer))
  assert.match(homeRaw, /Content-Disposition: attachment; filename="sure-win-deposit-steps.jpg"/)
  assert.match(homeRaw, /Content-ID: <sure-win-deposit-steps>/)
  assert.doesNotMatch(homeRaw, /forms\.gle/)
  assert.match(designerRaw, /Content-Disposition: attachment; filename="sure-win-deposit-steps.jpg"/)
  assert.match(designerRaw, /https:\/\/forms\.gle\/sRt3hiU156JFMqfT9/)
})
