// The file that BioLang Studio sends: who may send it, and what is checked.
// Run with: node --test tests/unit/receive-file.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const receive = require("../../src/web/receive-file.js");

const LIVE = "https://peek.biolang.dev";

test("only Studio's exact addresses may send a file", () => {
  for (const ok of ["https://studio.biolang.dev", "https://biolang.dev"]) assert.equal(receive.allowed(ok, LIVE), true, ok);
  for (const no of ["http://studio.biolang.dev", "https://studio.biolang.dev:8443", "https://evil.studio.biolang.dev", "https://studio.biolang.dev.evil.com", "https://xbiolang.dev", "https://www.biolang.dev",
    "https://peek.biolang.dev", "null", "", "file://", "http://localhost:5173", "http://127.0.0.1"]) assert.equal(receive.allowed(no, LIVE), false, no);
});

test("localhost may only when BioPeek itself runs there", () => {
  for (const ok of ["http://localhost:5173", "http://127.0.0.1:1420", "http://localhost"]) assert.equal(receive.allowed(ok, "http://localhost:8080"), true, ok);
  for (const no of ["http://localhost.evil.com", "http://localhost:80@evil.com", "http://evil.com", "https://localhost:1", "http://127.0.0.1.evil.com"]) assert.equal(receive.allowed(no, "http://localhost:8080"), false, no);
  assert.equal(receive.allowed("http://localhost:5173", "https://localhost.evil.com"), false);
});

test("names lose folders and control characters, and must remain", () => {
  const name = (n) => receive.check({ name: n, text: "x" }).name;
  assert.equal(name("a.vcf"), "a.vcf");
  assert.equal(name("../../etc/a.vcf"), "a.vcf");
  assert.equal(name("C:\\data\\a.vcf"), "a.vcf");
  assert.equal(name("a\u0000\n\u202e.vcf"), "a.vcf");
  for (const bad of ["", " ", "x/", "..", undefined, null, 5, {}, ["a.vcf"]]) assert.match(receive.check({ name: bad, text: "x" }).error, /no name/);
  assert.match(receive.check({ name: "a".repeat(256), text: "x" }).error, /too long/);
});

test("the content is a text or an ArrayBuffer, one of them, not empty and not too large", () => {
  const error = (m, max) => receive.check({ name: "a.csv", ...m }, max).error;
  assert.equal(error({ text: "a,b" }), undefined);
  assert.equal(error({ buffer: new ArrayBuffer(3) }), undefined);
  assert.match(error({}), /either text or buffer/);
  assert.match(error({ text: "a", buffer: new ArrayBuffer(1) }), /either text or buffer/);
  for (const text of [5, null, {}, ["a"]]) assert.match(error({ text }), /not text/);
  for (const buffer of ["abc", null, new Uint8Array(3), { byteLength: 3 }]) assert.match(error({ buffer }), /not an ArrayBuffer/);
  assert.match(error({ text: "" }), /empty/);
  assert.match(error({ buffer: new ArrayBuffer(0) }), /empty/);
  assert.match(error({ text: "x".repeat(1048577) }, 1048576), /larger than 1 MB/);
  assert.equal(error({ text: "x".repeat(1048576) }, 1048576), undefined);
  assert.equal(receive.MAX_BYTES, 300 * 1024 * 1024);
});
