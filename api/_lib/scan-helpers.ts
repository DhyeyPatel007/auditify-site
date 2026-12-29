/**
 * Pure helpers for /api/scan — SSRF address classification, target URL
 * validation, and small HTML extractors. Kept side-effect free so they can
 * be unit-tested directly (api/_lib/scan-helpers.test.ts).
 */

import net from "node:net";

export function ipv4Public(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return false;
  const [a, b] = parts;
  if (a === 10) return false; // 10/8
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16/12
  if (a === 192 && b === 168) return false; // 192.168/16
  if (a === 127) return false; // 127/8
  if (a === 169 && b === 254) return false; // 169.254/16 (link-local + cloud metadata)
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64/10 CGNAT shared space
  if (a === 192 && b === 0 && parts[2] === 0) return false; // 192.0.0/24 IETF special registry
  if (a === 0) return false; // 0/8
  if (a === 198 && b === 18) return false; // 198.18/15 benchmarking (2nd octet 18-19)
  if (a === 198 && b === 19) return false; // 198.18/15 continued
  if (a === 192 && b === 0 && parts[2] === 2) return false; // 192.0.2/24 TEST-NET-1
  if (a === 198 && b === 51 && parts[2] === 100) return false; // 198.51.100/24 TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return false; // 203.0.113/24 TEST-NET-3
  if (a === 192 && b === 88 && parts[2] === 99) return false; // 192.88.99/24 deprecated 6to4 relay
  if (a >= 224) return false; // multicast + reserved
  return true;
}

export function ipv6Public(ip: string): boolean {
  const low = ip.toLowerCase();
  // IPv4-mapped / compatible / translated forms: judge the embedded IPv4
  if (low.includes(".")) {
    const v4 = low.slice(low.lastIndexOf(":") + 1);
    return ipv4Public(v4);
  }
  if (low === "::1" || low === "::") return false;
  const first = low.startsWith("::") ? "0" : low.split(":")[0] || "0";
  const val = parseInt(first, 16);
  if (Number.isNaN(val)) return false;
  if ((val & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((val & 0xfe00) === 0xfc00) return false; // fc00::/7 unique-local
  if ((val & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (val === 0x2002) return false; // 2002::/16 6to4 — embeds an IPv4 (possibly private) endpoint
  if (val === 0x2001) {
    // "2001::1" compresses the second group to 0.
    const second = parseInt(low.split(":")[1] || "0", 16);
    if (second === 0x0000) return false; // 2001::/32 Teredo — tunnels to an embedded IPv4
    if (second === 0x0002) return false; // 2001:2::/48 benchmarking
    if (second === 0x0db8) return false; // 2001:db8::/32 documentation range
    if ((second & 0xfff0) === 0x0010) return false; // 2001:10::/28 ORCHID (deprecated)
    if ((second & 0xfff0) === 0x0020) return false; // 2001:20::/28 ORCHIDv2 — cryptographic, not routable
  }
  return val >= 0x2000 && val <= 0x3fff; // 2000::/3 global unicast only
}

export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Public(ip);
  if (net.isIPv6(ip)) return ipv6Public(ip);
  return false;
}

export class ScanError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}


export function validateTarget(raw: string): URL {
  const input = raw.trim();
  if (!input) throw new ScanError("Enter a website address to scan.", 400);
  if (input.length > 2048) throw new ScanError("That address is too long.", 400);
  // "example.com:443/path" has no scheme — the colon is a port separator.
  // Only treat a leading "word:" as a scheme when what follows is not a
  // port number, so host:port input is not misread as protocol "example.com:".
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:[/?#]|$))/.test(input);
  const withScheme = hasScheme ? input : `https://${input}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ScanError("That doesn't look like a valid website address.", 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ScanError("Only public http:// and https:// addresses can be scanned.", 400);
  }
  if (url.username || url.password) {
    throw new ScanError("Addresses with embedded credentials can't be scanned.", 400);
  }
  if (!url.hostname) throw new ScanError("That address is missing a hostname.", 400);
  const port = url.port;
  if (port && port !== "80" && port !== "443") {
    throw new ScanError("Only ports 80 and 443 can be scanned.", 400);
  }
  return url;
}

// ---------------------------------------------------------------------------

export function attr(tag: string, name: string): string | null {
  const m = tag.match(
    new RegExp("(?:^|\\s)" + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', "i")
  );
  if (!m) return null;
  const value = m[2] ?? m[3] ?? m[4] ?? null;
  // Attribute values are entity-decoded by browsers: href="/s?a=1&amp;b=2"
  // fetches ?a=1&b=2, and a meta description's length is its decoded text.
  return value === null ? null : stripToText(value);
}

/**
 * Opening tags of one name, respecting quoted attribute values: a ">"
 * inside quotes (alt="2 > 1", content="a > b") must not end the tag
 * early and hide the attributes after it from the checks.
 */
export function findTags(html: string, tag: string): string[] {
  const re = new RegExp(`<${tag}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
  return [...html.matchAll(re)].map((m) => m[0]);
}

export function getTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title\s*>/i);
  return m ? stripToText(m[1]).replace(/\s+/g, " ").trim() || null : null;
}


export function countTag(html: string, tag: string): number {
  return (html.match(new RegExp(`<${tag}\\b`, "gi")) || []).length;
}

// Named entities that actually show up in titles and meta descriptions.
// Unknown names stay literal; decoding is a single pass so "&amp;lt;"
// becomes "&lt;" (what the browser shows), never "<".
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  middot: "·", bull: "•", deg: "°", plusmn: "±", times: "×", divide: "÷",
  cent: "¢", pound: "£", yen: "¥", euro: "€", rupee: "₹", sect: "§",
  para: "¶", dagger: "†", permil: "‰", larr: "←", rarr: "→", uarr: "↑",
  darr: "↓", harr: "↔", check: "✓", cross: "✗", star: "★", heart: "♥",
};

// HTML remaps numeric references in the C1 range through Windows-1252:
// &#150; is an en dash and &#146; a right single quote in every browser.
const C1_REMAP: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
};

export function stripToText(s: string): string {
  return s.replace(
    /&(#[xX][0-9a-fA-F]+;?|#\d+;?|[a-zA-Z][a-zA-Z0-9]+;)/g,
    (whole, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        return safeCodePoint(parseInt(body.slice(2), 16), whole);
      }
      if (body.startsWith("#")) {
        return safeCodePoint(parseInt(body.slice(1), 10), whole);
      }
      return NAMED_ENTITIES[body.slice(0, -1).toLowerCase()] ?? whole;
    }
  );
}

function safeCodePoint(n: number, whole: string): string {
  // Out-of-range / surrogate code points stay literal instead of throwing.
  if (!Number.isInteger(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff))
    return whole;
  return String.fromCodePoint(C1_REMAP[n] ?? n);
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}


// ---------------------------------------------------------------------------
// Security-header evaluation. Presence alone is not protection: an invalid
// X-Frame-Options value, Referrer-Policy: unsafe-url, Permissions-Policy
// with a wildcard, or a CSP whose script directive is wide open must not
// score a pass.
// ---------------------------------------------------------------------------

/** CSP directives as name -> source tokens. First occurrence wins (per spec). */
export function parseCsp(csp: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    if (!out.has(name)) out.set(name, tokens.slice(1));
  }
  return out;
}

/** Why the effective script directive is weak, or null when it is sound. */
export function cspScriptWeakness(csp: string): string | null {
  const dirs = parseCsp(csp);
  // script-src-elem governs <script> elements and overrides script-src,
  // which overrides default-src.
  const name = ["script-src-elem", "script-src", "default-src"].find((n) => dirs.has(n));
  if (!name) return "the policy has no script-src, script-src-elem or default-src directive";
  const tokens = dirs.get(name)!.map((t) => t.toLowerCase());
  // A nonce, hash or 'strict-dynamic' makes browsers ignore 'unsafe-inline'.
  const inlineIgnored = tokens.some(
    (t) => t.startsWith("'nonce-") || /^'sha(256|384|512)-/.test(t) || t === "'strict-dynamic'"
  );
  if (tokens.includes("'unsafe-inline'") && !inlineIgnored)
    return `${name} allows 'unsafe-inline'`;
  if (tokens.includes("'unsafe-eval'")) return `${name} allows 'unsafe-eval'`;
  if (tokens.includes("*")) return `${name} allows scripts from any origin (*)`;
  if (tokens.includes("data:")) return `${name} allows data: scripts`;
  if (tokens.includes("https:") || tokens.includes("http:"))
    return `${name} allows scripts from any ${tokens.includes("https:") ? "https" : "http"} origin`;
  return null;
}

/** True only for a valid X-Frame-Options or a non-wildcard frame-ancestors. */
export function frameProtection(xfo: string | null, csp: string | null): boolean {
  const v = (xfo || "").trim().toUpperCase();
  if (v === "DENY" || v === "SAMEORIGIN") return true;
  if (!csp) return false;
  const anc = parseCsp(csp).get("frame-ancestors");
  return !!anc && anc.length > 0 && !anc.includes("*");
}

/** Why a Referrer-Policy value is weak, or null. Browsers use the last
 *  recognized token in a comma-separated fallback list. */
export function referrerPolicyWeakness(value: string): string | null {
  const known = new Set([
    "no-referrer", "no-referrer-when-downgrade", "origin",
    "origin-when-cross-origin", "same-origin", "strict-origin",
    "strict-origin-when-cross-origin", "unsafe-url",
  ]);
  const recognized = value
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => known.has(t));
  if (!recognized.length) return "the value is not a recognized policy";
  if (recognized[recognized.length - 1] === "unsafe-url")
    return "unsafe-url sends the full URL, query string included, to every origin";
  return null;
}

/** Why a Permissions/Feature-Policy value is weak, or null. A bare *
 *  allowlist (camera=*, camera=(self *), legacy "camera *") hands the
 *  feature to every embedded origin. */
export function permissionsPolicyWeakness(value: string): string | null {
  return /(^|[\s=(,])\*(?=$|[\s,);])/.test(value)
    ? "a feature is allowed for every origin (*)"
    : null;
}

export function gradeFor(score: number): "A" | "B" | "C" | "D" | "F" {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}
