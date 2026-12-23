# Security remediation notes

These notes cover the 23 Dec 2026 audit items that need a coordinated change outside this repository, plus the least-privilege details for the remaining live credentials. No secret values belong in this file.

## Code changes already in this branch

- Admin login uses the rightmost `X-Forwarded-For` hop when `TRUST_PROXY=1`, plus per-email throttling.
- `CF-Connecting-IP` is ignored unless `TRUST_CF_CONNECTING_IP=1`. Leave that flag off until the `*.onrender.com` origin can no longer be reached except through Cloudflare.
- Public `POST /api/entries` and `POST /api/spin/*` have per-IP and global rate limits sized for a busy venue Wi-Fi.
- `hono`, `@hono/node-server`, and `nodemailer` are on patched releases.
- HTTP security headers, a CSP that still allows the current inline scripts/styles, Google Fonts, canvas, audio, QR images, and uploads, and `GET /robots.txt`.
- Optional `SESSION_SECRET`, with a fallback to `FILE_LINK_SECRET` so a live Render service keeps booting.
- Admin sessions issued after this change include a password-hash fingerprint, so a password change signs that account out.
- Unauthenticated `GET /api/health` returns only `{ "ok": true }`. HTTP 500 responses stay generic.
- Docker runs as the `node` user.
- State-changing requests reject cross-site `Origin` / `Sec-Fetch-Site` values.

## Waiting on Fu Jia

### 1. Set `SESSION_SECRET` on Render

Add a long random `SESSION_SECRET` on service `srv-dc3j03c0916s738tt6c0`. Do this after this branch is deployed. The process does not crash if the variable is missing: it logs a warning and keeps signing with `FILE_LINK_SECRET`. After `SESSION_SECRET` is set, new cookies use it. Existing cookies signed with `FILE_LINK_SECRET` stay valid until they expire (14 hours). Do not remove `FILE_LINK_SECRET`; proof-file links still use it.

### 2. Cloudflare Turnstile and WAF

Application rate limits reduce floods. They do not replace bot controls on a public form that uploads files and sends email. Recommended next step:

- Put the public site behind Cloudflare.
- Add a WAF rate-limit rule for `POST /api/entries` and `POST /api/spin/*`.
- Add Turnstile on the phone form if automated signups appear.

Keep venue limits high enough for shared hall Wi-Fi.

### 3. Close direct `*.onrender.com` origin access

Until Cloudflare is the only public path, leave `TRUST_CF_CONNECTING_IP` unset or `0`. After the origin only accepts Cloudflare traffic, `TRUST_CF_CONNECTING_IP=1` can be enabled so rate limits see the visitor IP rather than a proxy hop.

### 4. Replace the Supabase `service_role` key (H-6)

`src/renocode.js` uses `RENOCODE_SUPABASE_URL` and `RENOCODE_SUPABASE_KEY` for read-only PostgREST GET requests:

| Table | Filter | Columns selected | Why |
| --- | --- | --- | --- |
| `events` | `code=eq.<EVENT_CODE>` | `id`, `code` | Resolve the Renocode event id |
| `attendees` | `event_id=eq.<id>` | `phone`, `arrived`, `scammer`, `pre_scammer` | After-event attendance check |

The server never inserts, updates, or deletes Renocode rows. A `service_role` key can bypass row-level security and write every table.

Least-privilege replacement, without changing the current GET URLs:

1. Create a Postgres role, for example `renocode_reader`, with `LOGIN` and a password. Do not grant `BYPASSRLS`.
2. Grant `USAGE` on schema `public`.
3. Grant `SELECT` only:
   - `events (id, code)`
   - `attendees (event_id, phone, arrived, scammer, pre_scammer)`
4. Enable RLS and add `SELECT` policies for `renocode_reader` on those two tables. Deny `INSERT`/`UPDATE`/`DELETE`.
5. Issue a Supabase JWT for that role (or a publishable key plus RLS, if the project’s API settings allow a dedicated read role). Put the new value in `RENOCODE_SUPABASE_KEY`. Keep `RENOCODE_SUPABASE_URL` as it is.
6. Confirm `/virtual` attendance still allows a known arrived phone and still blocks a missing phone.
7. Revoke the old `service_role` key after the new key is live.

A scoped RPC is also enough if preferred: one `GET`/`POST` function that takes the event code and returns `{ id, code }` plus attendee rows with only `phone`, `arrived`, `scammer`, and `pre_scammer`. The app would then need a small code change to call that RPC. The column grants above keep the current GET paths working.

### 5. Move proof uploads off local disk (M-6)

Live storage is still local disk (`files: local`, `data/uploads`). Render’s filesystem is ephemeral, so a restart or spin-down deletes proof files. This branch does not require R2 credentials.

The code already has an R2 path in `src/files.js`, selected when `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET` are all set. Objects are stored as `proofs/<id>` in a private bucket. Reads still go through `/proof/:id/:sig` after an admin session check.

Migration plan:

1. Create a private Cloudflare R2 bucket. Do not enable public access.
2. Create an R2 API token limited to that bucket (`Object Read & Write`).
3. Set the four `R2_*` variables on Render and redeploy.
4. Confirm the admin banner reports R2 and that a newly uploaded proof opens for an admin and stays closed when signed out.
5. Existing local files are not copied automatically. Download any proofs that must be kept before the next ephemeral restart, or copy them into `proofs/` in the bucket with the same object ids.
6. Optional later hardening: stop proxying file bytes through the app and issue short-lived signed R2 GET URLs (a few minutes) after the same admin check. Keep the bucket private either way.

Until that cutover, keep using local disk. Do not point `DATA_DIR` at a public folder.

### 6. Repository visibility, `main` protection, and CI (L-1, L-2)

The GitHub repository is currently public. This branch does not change visibility or branch protection.

Recommended:

- Change `idlah-fujia/Lucky-Draw-Reno-Fiesta` to private.
- Protect `main`: require a pull request, require status checks, block force-push and deletion.
- Add a CI workflow that runs `npm ci` and `npm test` on pull requests.

### 7. After deploy, confirm product behaviour

- Phone form, LED spin page, `/idle`, `/admin`, Google Fonts, wheel canvas, Web Audio, QR images, and proof upload still work on a current phone and on older Android Chrome.
- Prize odds, 30-day eligibility wording, the 2-minute countdown, email templates, and form fields are unchanged in this branch.
