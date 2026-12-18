# Auditify

Website audit scanner that runs 36 real, deterministic checks server-side
against a public URL — SEO, speed, security headers, TLS, accessibility and
UX signals — and returns a score, grade, top issues and an action plan.
No auto-generated filler numbers: every check is code in `api/scan.ts`.

## How it works

- `POST /api/scan` fetches the target server-side and runs the check suite.
- SSRF-hardened fetching: http(s) only, ports 80/443 only, DNS resolution
  with private/loopback/link-local ranges rejected, connections pinned to
  validated IPs (DNS-rebinding guard across redirects), 8s fetch timeout,
  2MB response cap, max 3 redirects.
- Frontend is React + TypeScript + Vite; API routes are Vercel functions.

## Develop

```bash
npm install
npm run dev     # frontend
npm run build   # typecheck + production build
```

## Layout

- `api/` — serverless scan/history/monitoring endpoints
- `src/` — React app (pages, sections, components)
- `accuracy/` — scanner accuracy checks
