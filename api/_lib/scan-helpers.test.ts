// Unit tests for the pure scan helpers. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attr,
  fmtBytes,
  getTitle,
  gradeFor,
  isPublicIp,
  stripToText,
  validateTarget,
} from "./scan-helpers.ts";

test("isPublicIp rejects private, loopback and metadata addresses", () => {
  for (const ip of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1",
    "169.254.169.254", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1",
    "::ffff:127.0.0.1", "100.64.0.1", "100.127.255.254", "192.0.0.1",
    "2001:db8::1", "not-an-ip"]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
});

test("isPublicIp accepts public addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111"]) {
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

test("getTitle, stripToText, fmtBytes, gradeFor basics", () => {
  assert.equal(getTitle("<title>  Hello   world </title>"), "Hello world");
  assert.equal(getTitle("<p>none</p>"), null);
  assert.equal(stripToText("Fish &amp; Chips"), "Fish & Chips");
  assert.equal(stripToText("It&#39;s &#x2014; fine&nbsp;here"), "It's \u2014 fine here");
  assert.equal(stripToText("bad &#99999999; entity"), "bad &#99999999; entity");
  // Title length is measured on decoded text, not entity markup.
  assert.equal(getTitle("<title>Tom &amp; Jerry</title>"), "Tom & Jerry");
  assert.equal(fmtBytes(512), "512 B");
  assert.equal(fmtBytes(2048), "2 KB");
  assert.equal(gradeFor(95), "A");
  assert.equal(gradeFor(40), "F");
});
