# Scanner security model

The scan endpoint fetches attacker-chosen URLs, so it is built as an
SSRF-hardened fetcher first and a scanner second.

- Only `http`/`https`, no embedded credentials, ports 80/443 only.
- Hostnames are resolved through DNS and every resolved address is checked:
  private, loopback, link-local (including the 169.254.169.254 cloud
  metadata address), multicast and reserved ranges are rejected.
- Connections are pinned to the validated IPs through a custom undici
  lookup that re-validates on every connection, including across redirects,
  which closes the DNS-rebinding / TOCTOU gap.
- Budgets: 8s per fetch, 2MB response cap, max 3 redirects, 25s overall.
- A per-IP rate limit keeps the free scanner from being used as a proxy.

Report a bypass by opening an issue with the URL shape (no live internal
targets, please) and the response you observed.
