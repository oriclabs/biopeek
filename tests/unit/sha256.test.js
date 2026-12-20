// The Stats report's SHA-256 (viewer-core.js), fed in pieces, against Node's.
const { test } = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const core = require("../../src/viewer-core.js");

test("SHA-256 in pieces of any size agrees with Node's crypto", () => {
  assert.equal(core.sha256().hex(), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(core.sha256().update(Buffer.from("abc")).hex(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (const n of [55, 56, 63, 64, 65, 119, 120, 4097]) {
    const b = crypto.randomBytes(n), want = crypto.createHash("sha256").update(b).digest("hex");
    for (const piece of [1, 13, 64, 5000]) {
      const h = core.sha256();
      for (let i = 0; i < n; i += piece) h.update(b.subarray(i, i + piece));
      assert.equal(h.hex(), want, `${n} bytes in pieces of ${piece}`);
    }
  }
});
