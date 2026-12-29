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
  if (val === 0x2001 && parseInt(low.split(":")[1] || "0", 16) === 0x0db8)
    return false; // 2001:db8::/32 documentation range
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
  return m[2] ?? m[3] ?? m[4] ?? null;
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

export function stripToText(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function safeCodePoint(n: number): string {
  // Out-of-range / surrogate code points stay literal instead of throwing.
  if (!Number.isInteger(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff))
    return `&#${n};`;
  return String.fromCodePoint(n);
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}


export function gradeFor(score: number): "A" | "B" | "C" | "D" | "F" {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}
