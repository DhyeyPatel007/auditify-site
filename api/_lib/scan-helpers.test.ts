// Unit tests for the pure scan helpers. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attr,
  cspScriptWeakness,
  findTags,
  fmtBytes,
  frameProtection,
  getTitle,
  gradeFor,
  isPublicIp,
  permissionsPolicyWeakness,
  referrerPolicyWeakness,
  stripToText,
  validateTarget,
} from "./scan-helpers.ts";

test("isPublicIp rejects private, loopback and metadata addresses", () => {
  for (const ip of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1",
    "169.254.169.254", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1",
    "::ffff:127.0.0.1", "100.64.0.1", "100.127.255.254", "192.0.0.1",
    "2001:db8::1", "not-an-ip",
    // Tunnel/special IPv6 inside 2000::/3 that embeds or hides an endpoint:
    "2002:7f00:1::1", // 6to4 embedding 127.0.0.1
    "2002:0808:0808::1", // 6to4 even with a public embedded IPv4
    "2001::1", // Teredo
    "2001:2::1", // benchmarking
    "2001:20::1", "2001:2f::1", // ORCHIDv2 /28 edges
    "192.88.99.1"]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
});

test("isPublicIp accepts public addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111",
    "2001:4860:4860::8888", "2001:30::1", "2003::1"]) {
    assert.equal(isPublicIp(ip), true, ip);
  }
});

test("validateTarget normalizes and rejects unsafe targets", () => {
  assert.equal(validateTarget("example.com").href, "https://example.com/");
  assert.throws(() => validateTarget("ftp://example.com"));
  assert.throws(() => validateTarget("https://user:pass@example.com"));
  assert.throws(() => validateTarget("https://example.com:8080"));
  // Bare host:port is a port, not a scheme named "example.com".
  assert.equal(validateTarget("example.com:443/pricing").href, "https://example.com/pricing");
  assert.throws(() => validateTarget("example.com:8080"), /ports 80 and 443/);
  assert.throws(() => validateTarget(""));
});

test("attr reads quoted and unquoted values", () => {
  assert.equal(attr('<img src="a.png" alt=\'hi\'>', "alt"), "hi");
  assert.equal(attr("<img src=a.png>", "src"), "a.png");
  assert.equal(attr('<img src="a.png">', "alt"), null);
  // data-* attributes must not satisfy the real attribute check:
  // data-alt is not alt text, data-src is a lazy-load placeholder.
  assert.equal(attr('<img data-alt="x" src="a.png">', "alt"), null);
  assert.equal(attr('<img data-src="lazy.png">', "src"), null);
  assert.equal(attr('<img data-src="lazy.png" src="real.png">', "src"), "real.png");
});

test("findTags does not end a tag at a quoted >", () => {
  // alt text containing ">" used to truncate the tag, hiding src from the
  // image-weight and mixed-content checks and alt from the alt check.
  const html = '<img alt="2 > 1" src="a.png"><img src=\'b.png\' alt=\'x>y\'>';
  const tags = findTags(html, "img");
  assert.equal(tags.length, 2);
  assert.equal(attr(tags[0], "src"), "a.png");
  assert.equal(attr(tags[0], "alt"), "2 > 1");
  assert.equal(attr(tags[1], "alt"), "x>y");
  // Meta description with ">" must not hide content= from the SEO checks.
  const meta = findTags('<meta name="description" content="Plans > pricing">', "meta");
  assert.equal(attr(meta[0], "content"), "Plans > pricing");
  // A longer tag name sharing the prefix is not a match.
  assert.equal(findTags("<image src='a.png'>", "img").length, 0);
});

test("getTitle, stripToText, fmtBytes, gradeFor basics", () => {
  assert.equal(getTitle("<title>  Hello   world </title>"), "Hello world");
  assert.equal(getTitle("<p>none</p>"), null);
  assert.equal(stripToText("Fish &amp; Chips"), "Fish & Chips");
  assert.equal(stripToText("It&#39;s &#x2014; fine&nbsp;here"), "It's \u2014 fine here");
  assert.equal(stripToText("bad &#99999999; entity"), "bad &#99999999; entity");
  // Title length is measured on decoded text, not entity markup.
  assert.equal(getTitle("<title>Tom &amp; Jerry</title>"), "Tom & Jerry");
  // Common named entities decode; unknown ones and double-encoding don't.
  assert.equal(getTitle("<title>Acme &mdash; Home &copy; 2026</title>"), "Acme — Home © 2026");
  assert.equal(stripToText("a &nosuchentity; b"), "a &nosuchentity; b");
  assert.equal(stripToText("&amp;lt;"), "&lt;");
  // Browsers decode numeric references without a semicolon, and remap the
  // C1 range through Windows-1252 (&#150; en dash, &#146; right quote).
  assert.equal(stripToText("It&#39s &#150; fine"), "It's – fine");
  assert.equal(stripToText("&#146;quoted&#X2019;"), "’quoted’");
  // Attribute values are entity-decoded like a browser does, so link and
  // image probes fetch the real URL and meta lengths measure real text.
  assert.equal(attr('<a href="/s?a=1&amp;b=2">', "href"), "/s?a=1&b=2");
  assert.equal(attr('<meta content="Tom &amp; Jerry">', "content"), "Tom & Jerry");
  assert.equal(fmtBytes(512), "512 B");
  assert.equal(fmtBytes(2048), "2 KB");
  assert.equal(gradeFor(95), "A");
  assert.equal(gradeFor(40), "F");
});

test("security headers: presence alone does not pass", () => {
  // script-src-elem overrides script-src/default-src for <script> elements.
  assert.match(
    cspScriptWeakness("default-src 'none'; script-src-elem 'unsafe-inline'")!,
    /script-src-elem/
  );
  assert.equal(cspScriptWeakness("script-src 'self' https://cdn.example.com"), null);
  // A nonce makes browsers ignore 'unsafe-inline' — not a weakness.
  assert.equal(cspScriptWeakness("script-src 'unsafe-inline' 'nonce-abc123'"), null);
  assert.match(cspScriptWeakness("script-src https:")!, /any https origin/);
  assert.match(cspScriptWeakness("img-src *")!, /no script-src/);
  // First directive wins; a later stricter duplicate is ignored by browsers.
  assert.match(
    cspScriptWeakness("script-src 'unsafe-eval'; script-src 'self'")!,
    /unsafe-eval/
  );

  assert.equal(frameProtection("DENY", null), true);
  assert.equal(frameProtection("allowall", null), false);
  assert.equal(frameProtection(null, "frame-ancestors 'self'"), true);
  assert.equal(frameProtection(null, "frame-ancestors *"), false);
  // The word inside another directive's value is not frame-ancestors.
  assert.equal(frameProtection(null, "report-uri /frame-ancestors"), false);

  assert.equal(referrerPolicyWeakness("strict-origin-when-cross-origin"), null);
  assert.match(referrerPolicyWeakness("unsafe-url")!, /unsafe-url/);
  // Last recognized token in a fallback list is the effective policy.
  assert.equal(referrerPolicyWeakness("unsafe-url, strict-origin"), null);
  assert.match(referrerPolicyWeakness("banana")!, /not a recognized/);

  assert.equal(permissionsPolicyWeakness("camera=(), microphone=(self)"), null);
  assert.match(permissionsPolicyWeakness("camera=*")!, /every origin/);
  assert.match(permissionsPolicyWeakness("geolocation=(self *)")!, /every origin/);
  assert.equal(
    permissionsPolicyWeakness('geolocation=(self "https://*.example.com")'),
    null
  );
});
