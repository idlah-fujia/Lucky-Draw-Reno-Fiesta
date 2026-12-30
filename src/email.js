import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import nodemailer from 'nodemailer'
import { formatCode } from './codes.js'
import { claimLinkSecret, claimUrl } from './claimLink.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const DEPOSIT_STEPS_FILENAME = 'sure-win-deposit-steps.jpg'
export const DEPOSIT_STEPS_CID = 'sure-win-deposit-steps'
export const DEPOSIT_STEPS_PATH = path.join(root, 'assets', 'email', DEPOSIT_STEPS_FILENAME)

export const DESIGNER_CLAIM_LINE = 'Claim your prize at history.renofiesta.sg: sign in with this email address and your phone number, and we\'ll email you a verification code. Once the homeowner has placed the 5–10% renovation deposit, use the same link to upload proof and track delivery.'
export const DESIGNER_CLAIM_FALLBACK = 'Once the homeowner has placed the 5–10% renovation deposit, contact IDLah on WhatsApp to claim the prize, upload proof, and track delivery.'
export const HOMEOWNER_NEXT_HEADING = 'What happens next'

export function fromAddress() {
  return process.env.EMAIL_FROM || 'IDLah Sure-Win <idlah.logistics@gmail.com>'
}

export function smtpConfigured() {
  return !!(process.env.SMTP_USER && process.env.SMTP_PASS)
}

export function gmailApiConfigured() {
  return !!(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN)
}

export function emailConfigured() {
  return !!(process.env.RESEND_API_KEY || smtpConfigured() || gmailApiConfigured())
}

export function mailMode() {
  if (process.env.RESEND_API_KEY) return 'resend'
  if (smtpConfigured()) return 'smtp'
  if (gmailApiConfigured()) return 'gmail'
  return 'log'
}

export function depositStepsAttachments() {
  return [
    {
      filename: DEPOSIT_STEPS_FILENAME,
      path: DEPOSIT_STEPS_PATH,
      contentType: 'image/jpeg',
      cid: DEPOSIT_STEPS_CID,
      contentDisposition: 'inline'
    },
    {
      filename: DEPOSIT_STEPS_FILENAME,
      path: DEPOSIT_STEPS_PATH,
      contentType: 'image/jpeg',
      contentDisposition: 'attachment'
    }
  ]
}

function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer))
}

async function deliver(message) {
  const mode = mailMode()
  if (mode === 'resend') return sendResend(message)
  if (mode === 'smtp') return sendSmtp(message)
  if (mode === 'gmail') return sendGmail(message)
}

async function attachmentBytes(item) {
  if (item.content) return Buffer.isBuffer(item.content) ? item.content : Buffer.from(item.content)
  if (!item.path) throw new Error(`Attachment ${item.filename || ''} has no content.`)
  return fs.promises.readFile(item.path)
}

export async function resendPayload(message) {
  const payload = {
    from: fromAddress(),
    to: [message.to],
    subject: message.subject,
    html: message.html,
    text: message.text
  }
  if (message.attachments?.length) {
    payload.attachments = await Promise.all(message.attachments.map(async (item) => {
      const attachment = {
        filename: item.filename,
        content: (await attachmentBytes(item)).toString('base64'),
        content_type: item.contentType || 'application/octet-stream'
      }
      if (item.cid) attachment.content_id = item.cid
      return attachment
    }))
  }
  return payload
}

async function sendResend(message) {
  const response = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(await resendPayload(message))
  }, 10000)
  if (!response.ok) throw new Error((await response.text()).slice(0, 500) || `Resend HTTP ${response.status}`)
}

function smtpTransport(port, secure) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port,
    secure,
    requireTLS: !secure,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000
  })
}

function smtpTimedOut(error) {
  const text = String(error && (error.message || error.code) || error)
  return /timeout|ETIMEDOUT|ESOCKET/i.test(text)
}

export function smtpPayload(message) {
  const mail = {
    from: fromAddress(),
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html
  }
  if (message.attachments?.length) mail.attachments = message.attachments
  return mail
}

async function sendSmtp(message, sendMail) {
  const mail = smtpPayload(message)
  const deliverMail = sendMail || ((port, secure, payload) => smtpTransport(port, secure).sendMail(payload))
  try {
    await deliverMail(465, true, mail)
  } catch (primary) {
    if (smtpTimedOut(primary)) throw primary
    try {
      await deliverMail(587, false, mail)
    } catch (fallback) {
      throw new Error(`SMTP 465: ${primary.message}; SMTP 587: ${fallback.message}`)
    }
  }
}

function foldBase64(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/.{1,76}/g, (line) => `${line}\r\n`).replace(/\r\n$/, '')
}

function alternativePart(message) {
  return [
    '--surewin',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    message.text || '',
    '--surewin',
    'Content-Type: text/html; charset=UTF-8',
    '',
    message.html || '',
    '--surewin--'
  ]
}

export async function encodeRfc822(message) {
  const from = fromAddress()
  const attachments = message.attachments || []
  if (!attachments.length) {
    const lines = [
      `From: ${from}`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="surewin"',
      '',
      ...alternativePart(message),
      ''
    ]
    return Buffer.from(lines.join('\r\n')).toString('base64url')
  }

  const inline = attachments.filter((item) => item.cid)
  const files = attachments.filter((item) => !item.cid)
  const lines = [
    `From: ${from}`,
    `To: ${message.to}`,
    `Subject: ${message.subject}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="surewin-mixed"',
    '',
    '--surewin-mixed',
    inline.length
      ? 'Content-Type: multipart/related; boundary="surewin-related"'
      : 'Content-Type: multipart/alternative; boundary="surewin"',
    ''
  ]

  if (inline.length) {
    lines.push(
      '--surewin-related',
      'Content-Type: multipart/alternative; boundary="surewin"',
      '',
      ...alternativePart(message),
      ''
    )
    for (const item of inline) {
      const bytes = await attachmentBytes(item)
      lines.push(
        '--surewin-related',
        `Content-Type: ${item.contentType || 'application/octet-stream'}; name="${item.filename}"`,
        'Content-Transfer-Encoding: base64',
        `Content-ID: <${item.cid}>`,
        `Content-Disposition: inline; filename="${item.filename}"`,
        '',
        foldBase64(bytes),
        ''
      )
    }
    lines.push('--surewin-related--', '')
  } else {
    lines.push(...alternativePart(message), '')
  }

  for (const item of files) {
    const bytes = await attachmentBytes(item)
    lines.push(
      '--surewin-mixed',
      `Content-Type: ${item.contentType || 'application/octet-stream'}; name="${item.filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${item.filename}"`,
      '',
      foldBase64(bytes),
      ''
    )
  }
  lines.push('--surewin-mixed--', '')
  return Buffer.from(lines.join('\r\n')).toString('base64url')
}

async function sendGmail(message) {
  const tokenResponse = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token'
    })
  }, 10000)
  const tokenBody = await tokenResponse.json().catch(() => ({}))
  if (!tokenResponse.ok || !tokenBody.access_token) {
    throw new Error(tokenBody.error_description || tokenBody.error || `Gmail token HTTP ${tokenResponse.status}`)
  }
  const response = await fetchWithTimeout('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokenBody.access_token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ raw: await encodeRfc822(message) })
  }, 10000)
  if (!response.ok) throw new Error((await response.text()).slice(0, 500) || `Gmail HTTP ${response.status}`)
}

function summarizeAttachments(attachments) {
  return (attachments || []).map((item) => ({
    filename: item.filename || '',
    contentType: item.contentType || '',
    cid: item.cid || '',
    contentDisposition: item.contentDisposition || (item.cid ? 'inline' : 'attachment')
  }))
}

export function createMailer(dir, options = {}) {
  const file = path.join(dir, 'outbox.json')
  const stubDeliver = typeof options.deliver === 'function' ? options.deliver : null
  const stubSendMail = typeof options.sendMail === 'function' ? options.sendMail : null
  return {
    get mode() { return mailMode() },
    file,
    async send(message) {
      const record = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        at: new Date().toISOString(),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: summarizeAttachments(message.attachments),
        status: (stubDeliver || stubSendMail || mailMode() !== 'log') ? 'failed' : 'logged',
        error: ''
      }
      if (stubDeliver || stubSendMail || mailMode() !== 'log') {
        try {
          if (stubDeliver) await stubDeliver(message)
          else if (stubSendMail) await sendSmtp(message, stubSendMail)
          else await deliver(message)
          record.status = 'sent'
        } catch (error) {
          if (!stubDeliver && !stubSendMail && mailMode() === 'smtp' && gmailApiConfigured()) {
            try {
              await sendGmail(message)
              record.status = 'sent'
              record.error = ''
            } catch (gmailError) {
              record.error = `SMTP: ${String(error && error.message ? error.message : error).slice(0, 240)}; Gmail API: ${String(gmailError && gmailError.message ? gmailError.message : gmailError).slice(0, 240)}`
              console.error('Email failed', message.to, record.error)
            }
          } else {
            record.status = 'failed'
            record.error = String(error && error.message ? error.message : error).slice(0, 500)
            console.error('Email failed', message.to, record.error)
          }
        }
      } else {
        console.log(`[email not configured] To ${message.to} — ${message.subject}`)
      }
      await remember(file, record)
      return record
    },
    async recent(limit = 50) {
      const all = await readOutbox(file)
      return all.slice(-limit).reverse()
    }
  }
}

async function readOutbox(file) {
  try {
    const raw = await fs.promises.readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

let outboxChain = Promise.resolve()

async function writeOutbox(file, record) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const all = await readOutbox(file)
  all.push(record)
  const trimmed = all.slice(-200)
  const tmp = `${file}.tmp`
  await fs.promises.writeFile(tmp, JSON.stringify(trimmed, null, 2))
  await fs.promises.rename(tmp, file)
}

function remember(file, record) {
  const run = outboxChain.then(() => writeOutbox(file, record))
  outboxChain = run.then(() => {}, () => {})
  return run
}

export function codeEmail({ entry, spinUrl, whatsapp, mode }) {
  const pretty = formatCode(entry.code)
  const subject = `Your Sure-Win Spin code · ${entry.event_name}`
  const where = mode === 'after_event'
    ? `Open this link on your phone to spin: ${spinUrl}`
    : `At the event, type it on the big screen to spin. Spin page: ${spinUrl}`
  const text = [
    `Your Sure-Win Spin code is ${pretty}.`,
    '',
    'Screenshot this email or write the code down.',
    where,
    '',
    `Event: ${entry.event_name}${entry.event_edition ? ` (${entry.event_edition})` : ''}`,
    `Date attended: ${entry.event_date}`,
    `Name: ${entry.homeowner_name}`,
    '',
    'The code works once. Type it on the big screen and spin. The designer’s details are already saved with this entry.',
    `Questions? WhatsApp https://wa.me/${whatsapp}`
  ].join('\n')
  const html = wrapHtml(`
    <p style="font-size:15px;margin:0 0 8px">Your Sure-Win Spin code</p>
    <p style="font-size:36px;font-weight:900;letter-spacing:.12em;margin:0 0 12px">${escapeHtml(pretty)}</p>
    <p>Screenshot this email or write the code down. ${mode === 'after_event' ? `Spin on your phone: <a href="${escapeHtml(spinUrl)}">open the wheel</a>.` : 'At the event, type it on the big screen.'} The code works once.</p>
    <p><a href="${escapeHtml(spinUrl)}">Open the spin page</a></p>
    <p><b>Event.</b> ${escapeHtml(entry.event_name)}${entry.event_edition ? ` (${escapeHtml(entry.event_edition)})` : ''}<br>
    <b>Date attended.</b> ${escapeHtml(entry.event_date)}<br>
    <b>Name.</b> ${escapeHtml(entry.homeowner_name)}</p>
    <p>${mode === 'after_event' ? 'The spin link above opens the wheel on your phone with this code ready.' : 'Type the code on the big screen and spin.'} The designer’s details are already saved with this entry. Questions? <a href="https://wa.me/${whatsapp}">WhatsApp us</a>.</p>
  `)
  return { to: entry.homeowner_email, subject, text, html }
}

function resultSummary({ entry, spinUrl, whatsapp }) {
  const pretty = formatCode(entry.code)
  return [
    `Prize: ${entry.prize_label} (${entry.prize_brand})`,
    `Spin code: ${pretty}`,
    `Event: ${entry.event_name}${entry.event_edition ? ` (${entry.event_edition})` : ''}`,
    `Date attended: ${entry.event_date}`,
    `Homeowner: ${entry.homeowner_name}, ${entry.homeowner_phone}, ${entry.homeowner_email}`,
    `Interior designer: ${entry.designer_name}, ${entry.designer_phone}, ${entry.designer_email}`,
    `ID company: ${entry.id_company}`,
    '',
    'The prize is delivered to the interior designer. The designer passes it to the homeowner once the signed contract is confirmed. If the contract is cancelled, the prize must be returned to IDLah.',
    `Spin page: ${spinUrl}`,
    `Questions? WhatsApp https://wa.me/${whatsapp}`
  ]
}

function resultHtml({ entry, spinUrl, whatsapp }) {
  const pretty = formatCode(entry.code)
  return `
    <p style="letter-spacing:.05em;text-transform:uppercase;font-weight:700;color:#f97316;font-size:13px;margin:0;font-family:Inter,Arial,Helvetica,sans-serif">Congratulations</p>
    <h1 style="font-size:28px;margin:8px 0 12px;color:#2b165f;font-weight:700;line-height:1.15;font-family:Inter,Arial,Helvetica,sans-serif">You won ${escapeHtml(entry.prize_label)}</h1>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif"><b style="color:#2b165f">Spin code.</b> ${escapeHtml(pretty)}</p>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif"><b style="color:#2b165f">Event.</b> ${escapeHtml(entry.event_name)}${entry.event_edition ? ` (${escapeHtml(entry.event_edition)})` : ''}<br>
    <b style="color:#2b165f">Date attended.</b> ${escapeHtml(entry.event_date)}</p>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif"><b style="color:#2b165f">Homeowner.</b> ${escapeHtml(entry.homeowner_name)} · ${escapeHtml(entry.homeowner_phone)} · ${escapeHtml(entry.homeowner_email)}</p>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif"><b style="color:#2b165f">Interior designer.</b> ${escapeHtml(entry.designer_name)} · ${escapeHtml(entry.designer_phone)} · ${escapeHtml(entry.designer_email)}<br>
    <b style="color:#2b165f">ID company.</b> ${escapeHtml(entry.id_company)}</p>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif">The prize is delivered to the interior designer, and handed to the homeowner once the signed contract is confirmed. If the contract is cancelled, the prize must be returned to IDLah.</p>
    <p style="font-family:Inter,Arial,Helvetica,sans-serif"><a href="${escapeHtml(spinUrl)}" style="color:#5b21b6">Spin page</a> · <a href="https://wa.me/${whatsapp}" style="color:#5b21b6">WhatsApp us</a></p>
  `
}

function depositStepsHtml() {
  return `
    <p style="margin:20px 0 0"><img src="cid:${DEPOSIT_STEPS_CID}" alt="A sure-win spin that turns into a deposit" width="664" style="display:block;width:100%;max-width:664px;height:auto;border:0"></p>
  `
}

function homeownerNextText() {
  return [
    HOMEOWNER_NEXT_HEADING,
    '1. Place the 5–10% renovation deposit with your ID firm.',
    '2. Let your interior designer (ID) know once it is paid, so they can submit the claim.',
    '3. The prize is released after IDLah verifies the claim.',
    '',
    'Please update your ID once the deposit is paid.'
  ]
}

function homeownerNextHtml() {
  return `
    <h2 style="font-size:18px;margin:20px 0 8px;color:#2b165f;font-weight:700;font-family:Inter,Arial,Helvetica,sans-serif">${HOMEOWNER_NEXT_HEADING}</h2>
    <ol style="margin:0 0 12px;padding-left:20px;color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif">
      <li>Place the 5–10% renovation deposit with your ID firm.</li>
      <li>Let your interior designer (ID) know once it is paid, so they can submit the claim.</li>
      <li>The prize is released after IDLah verifies the claim.</li>
    </ol>
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif">Please update your ID once the deposit is paid.</p>
  `
}

function designerClaimText(url, whatsapp) {
  if (url) return [DESIGNER_CLAIM_LINE, url]
  return [DESIGNER_CLAIM_FALLBACK, `WhatsApp https://wa.me/${whatsapp}`]
}

function designerClaimHtml(url, whatsapp) {
  if (!url) {
    return `
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif">${DESIGNER_CLAIM_FALLBACK}</p>
    <p style="font-family:Inter,Arial,Helvetica,sans-serif"><a href="https://wa.me/${escapeHtml(whatsapp)}" style="color:#5b21b6">WhatsApp us</a></p>
  `
  }
  const href = escapeHtml(url)
  return `
    <p style="color:#4b4569;font-family:Inter,Arial,Helvetica,sans-serif">${DESIGNER_CLAIM_LINE}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0">
      <tr>
        <td bgcolor="#f97316" style="background:#f97316;border-radius:100px">
          <a href="${href}" style="display:inline-block;background:#f97316;color:#ffffff;text-decoration:none;font-weight:600;padding:14px 28px;border-radius:100px;font-family:Inter,Arial,Helvetica,sans-serif;font-size:16px">Claim your prize</a>
        </td>
      </tr>
    </table>
    <p style="font-family:Inter,Arial,Helvetica,sans-serif"><a href="${href}" style="color:#5b21b6">${href}</a></p>
  `
}

function designerClaimLink(entry, env) {
  if (!claimLinkSecret(env)) {
    console.warn('CLAIM_LINK_SECRET is not set. Designer result emails omit the claim link and point to WhatsApp instead.')
    return ''
  }
  try {
    return claimUrl(entry.code, env)
  } catch {
    console.warn('Could not build a claim link. Designer result emails omit the claim link and point to WhatsApp instead.')
    return ''
  }
}

export function resultEmails({ entry, spinUrl, whatsapp, env = process.env }) {
  const subject = `You won ${entry.prize_label} · Sure-Win Spin`
  const summary = resultSummary({ entry, spinUrl, whatsapp })
  const html = resultHtml({ entry, spinUrl, whatsapp })
  const attachments = depositStepsAttachments()
  const homeowner = {
    to: entry.homeowner_email,
    subject,
    text: [...summary, '', ...homeownerNextText()].join('\n'),
    html: wrapHtml(`${html}${homeownerNextHtml()}${depositStepsHtml()}`, 720),
    attachments
  }
  const messages = [homeowner]
  if (entry.designer_email && entry.designer_email !== entry.homeowner_email) {
    const url = designerClaimLink(entry, env)
    messages.push({
      to: entry.designer_email,
      subject,
      text: [...summary, '', ...designerClaimText(url, whatsapp)].join('\n'),
      html: wrapHtml(`${html}${designerClaimHtml(url, whatsapp)}${depositStepsHtml()}`, 720),
      attachments
    })
  }
  return messages
}

function wrapHtml(inner, maxWidth = 560) {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f3ff;font-family:Inter,Arial,Helvetica,sans-serif;color:#4b4569">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f5f3ff">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${maxWidth}" style="max-width:${maxWidth}px;width:100%;background:#ffffff;border:1px solid #ece8f8;border-radius:16px">
          <tr>
            <td style="padding:28px;font-family:Inter,Arial,Helvetica,sans-serif;color:#4b4569">
              <img src="https://win.renofiesta.sg/img/reno-fiesta-logo.png" alt="Reno Fiesta" width="148" height="77" style="display:block;border:0;width:148px;height:auto;margin:0 0 16px">
              <div style="font-weight:700;letter-spacing:.05em;text-transform:uppercase;font-size:12px;color:#f97316;font-family:Inter,Arial,Helvetica,sans-serif">Sure-Win Spin · IDLah</div>
              ${inner}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
  </body></html>`
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]))
}
