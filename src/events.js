import { HttpError, todaySGT } from './http.js'
import { normalizeHeader } from './sheetHeader.js'

export const EVENT_CLOSED_MESSAGE = 'This event has closed.'

export const EVENT_COLUMNS = ['slug', 'name', 'starts', 'ends', 'edition', 'active', 'created_at', 'created_by', 'renocode_code']

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function slugifyEventName(name) {
  const slug = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '')
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) {
    throw new HttpError(400, 'Use an event name with at least two letters or numbers.')
  }
  return slug
}

export function uniqueSlug(base, taken) {
  if (!taken.has(base)) return base
  for (let n = 2; n < 100; n += 1) {
    const next = `${base}-${n}`.slice(0, 60)
    if (!taken.has(next)) return next
  }
  throw new HttpError(409, 'That event name is already in use.')
}

export function assertEventDate(value, label = 'the event date') {
  const date = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, `Choose ${label}.`)
  const [year, month, day] = date.split('-').map(Number)
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    throw new HttpError(400, `Choose a real ${label}.`)
  }
  return date
}

/** A new event may be one day (start = end) or several days. `date` is the old single-day field. */
export function eventRange(body = {}) {
  const startRaw = body.starts || body.start || body.date
  const endRaw = body.ends || body.end || startRaw
  const starts = assertEventDate(startRaw, 'the start date')
  const ends = assertEventDate(endRaw, 'the end date')
  if (ends < starts) throw new HttpError(400, 'The end date can’t be before the start date.')
  return { starts, ends, date: String(body.date || starts) }
}

/** Optional Renocode event code such as RF33. Blank means attendance is not checked. */
export function renocodeCode(value) {
  const code = String(value || '').trim().toUpperCase()
  if (!code) return ''
  if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(code)) {
    throw new HttpError(400, 'Use a Renocode event code such as RF33.')
  }
  return code
}

export function normalizeStoredEvent(event = {}) {
  const legacy = String(event.date || '').trim()
  const starts = String(event.starts || legacy || '').trim()
  const ends = String(event.ends || starts || '').trim()
  const renocode = String(event.renocode_code || event.renocodeCode || '').trim().toUpperCase()
  return { ...event, date: legacy || starts, starts, ends, renocode_code: renocode }
}

/**
 * Keep an older Events header, including a single `date` column, and append
 * `starts` and `ends` when they are missing so ensureColumns can extend it.
 */
export function eventSheetColumns(header) {
  const names = normalizeHeader(header)
  if (!names.length) return EVENT_COLUMNS.slice()
  const next = names.slice()
  if (!next.includes('starts')) next.push('starts')
  if (!next.includes('ends')) next.push('ends')
  if (!next.includes('renocode_code')) next.push('renocode_code')
  return next
}

export function eventFromCells(header, row) {
  const names = normalizeHeader(header)
  const cell = {}
  names.forEach((name, index) => {
    cell[name] = row?.[index] == null ? '' : String(row[index])
  })
  return normalizeStoredEvent({
    slug: cell.slug || '',
    name: cell.name || cell.slug || '',
    date: cell.date || '',
    starts: cell.starts || '',
    ends: cell.ends || '',
    edition: cell.edition || '',
    active: cell.active !== 'no',
    created_at: cell.created_at || '',
    created_by: cell.created_by || '',
    mode: cell.mode || '',
    renocode_code: cell.renocode_code || ''
  })
}

export function eventNeedsDateBackfill(header, row) {
  const names = normalizeHeader(header)
  const cell = {}
  names.forEach((name, index) => {
    cell[name] = String(row?.[index] ?? '').trim()
  })
  const legacy = cell.date || cell.starts || ''
  if (!legacy) return false
  return !cell.starts || !cell.ends
}

/** End date plus two calendar months. 31 Dec lands on 28 Feb, or 29 Feb in a leap year. */
export function addCalendarMonths(iso, months) {
  const parts = String(iso || '').split('-').map(Number)
  const year = parts[0]
  const month = parts[1]
  const day = parts[2]
  if (!year || !month || !day) return ''
  const index = month - 1 + months
  const targetYear = year + Math.floor(index / 12)
  const targetMonth = ((index % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const targetDay = Math.min(day, lastDay)
  const pad = (value) => String(value).padStart(2, '0')
  return `${targetYear}-${pad(targetMonth + 1)}-${pad(targetDay)}`
}

/** The last Singapore calendar day the event still accepts entries and spins. */
export function eventExpiryDate(event) {
  const ends = String(event?.ends || event?.starts || event?.date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ends)) return ''
  return addCalendarMonths(ends, 2)
}

/** Locked from the next Singapore day after the expiry date. The expiry day itself stays open. */
export function eventExpired(event, today) {
  const expiry = eventExpiryDate(event)
  if (!expiry) return false
  const day = today instanceof Date ? todaySGT(today) : (today || todaySGT())
  return day > expiry
}

export function assertEventOpen(config, slug, today) {
  const event = (config?.events || []).find((item) => item.slug === slug)
  if (event && eventExpired(event, today)) {
    throw new HttpError(409, EVENT_CLOSED_MESSAGE)
  }
}

function dateParts(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number)
  if (!year || !month || !day) return null
  return { year, month, day }
}

/** '27 Nov 2026', or '27-28 Nov 2026' when the month is the same. */
export function formatEventRange(starts, ends) {
  const from = dateParts(starts)
  if (!from) return ''
  const to = dateParts(ends || starts) || from
  const month = MONTHS[from.month - 1] || ''
  const endMonth = MONTHS[to.month - 1] || ''
  if (from.year === to.year && from.month === to.month && from.day === to.day) {
    return `${from.day} ${month} ${from.year}`
  }
  if (from.year === to.year && from.month === to.month) {
    return `${from.day}-${to.day} ${month} ${from.year}`
  }
  if (from.year === to.year) return `${from.day} ${month}–${to.day} ${endMonth} ${from.year}`
  return `${from.day} ${month} ${from.year}–${to.day} ${endMonth} ${to.year}`
}

export function mergeEvents(configEvents, sheetEvents, liveSlug) {
  const sheetBySlug = new Map()
  for (const event of sheetEvents || []) {
    const normalized = normalizeStoredEvent(event)
    if (normalized?.slug) sheetBySlug.set(normalized.slug, normalized)
  }
  const events = (configEvents || []).map((event) => {
    const normalized = normalizeStoredEvent({ ...event })
    const sheet = sheetBySlug.get(normalized.slug)
    if (sheet) normalized.renocode_code = sheet.renocode_code || ''
    return normalized
  })
  const taken = new Set(events.map((event) => event.slug))
  for (const event of sheetEvents || []) {
    const normalized = normalizeStoredEvent(event)
    if (!normalized?.slug || taken.has(normalized.slug)) continue
    events.push(normalized)
    taken.add(normalized.slug)
  }
  const live = events.find((event) => event.slug === liveSlug && event.active !== false)
  return { events, liveSlug: live ? live.slug : '' }
}
