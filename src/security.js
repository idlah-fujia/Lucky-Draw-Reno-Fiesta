const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "frame-src 'none'"
].join('; ')

export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=(self)',
  'camera=(self)',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=(self)',
  'geolocation=()',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=()',
  'usb=()'
].join(', ')

export function applySecurityHeaders(c) {
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  c.header('X-Frame-Options', 'DENY')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('Permissions-Policy', PERMISSIONS_POLICY)
  c.header('X-Robots-Tag', 'noindex, nofollow')
  c.header('Content-Security-Policy', CONTENT_SECURITY_POLICY)
}

function originOf(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  try {
    return new URL(text).origin
  } catch {
    return ''
  }
}

function addHostOrigin(set, proto, host) {
  const cleanHost = String(host || '').split(',')[0].trim()
  if (!cleanHost || cleanHost === 'undefined') return
  const cleanProto = String(proto || 'http').split(',')[0].trim() || 'http'
  set.add(`${cleanProto}://${cleanHost}`)
}

export function allowedOrigins(c) {
  const origins = new Set()
  try {
    origins.add(new URL(c.req.url).origin)
  } catch { /* request URL may be relative in tests */ }
  const proto = c.req.header('x-forwarded-proto') || (c.req.url.startsWith('https:') ? 'https' : 'http')
  addHostOrigin(origins, proto, c.req.header('host'))
  if (process.env.TRUST_PROXY === '1') {
    addHostOrigin(origins, proto, c.req.header('x-forwarded-host'))
  }
  const configured = originOf(process.env.PUBLIC_BASE_URL)
  if (configured) origins.add(configured)
  const render = originOf(process.env.RENDER_EXTERNAL_URL)
  if (render) origins.add(render)
  return origins
}

export function csrfAllowed(c) {
  if (!MUTATING.has(c.req.method)) return true
  const site = String(c.req.header('sec-fetch-site') || '').trim().toLowerCase()
  if (site === 'cross-site') return false
  const origin = c.req.header('origin')
  if (origin == null || origin === '') {
    return true
  }
  if (origin === 'null') return false
  return allowedOrigins(c).has(origin)
}

export const ROBOTS_TXT = 'User-agent: *\nDisallow: /\n'
