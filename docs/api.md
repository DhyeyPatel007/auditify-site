# API

## POST /api/scan

Body: `{ "url": "https://example.com" }`

Runs the 36-check suite server-side (see `docs/security.md` for the
fetching model) and returns score, grade, the top issues, locked
findings and a summary. Rate limited per IP.

## Other routes

- `api/history.ts` — past scans for a signed-in user
- `api/monitored.ts` — monitored sites
- `api/cron/` — scheduled re-scans
