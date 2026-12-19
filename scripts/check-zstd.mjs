// BioPeek's Zstandard decoder against the zstd reference library's output.
// node scripts/check-zstd.mjs <folder>   (after zstd-samples.py)
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const Zstd = createRequire(import.meta.url)("../src/zstd.js");
const dir = process.argv[2];
let pass = 0, fail = 0;
for (const n of readdirSync(dir).filter((n) => n.endsWith(".zst")).sort()) {
  const raw = readFileSync(join(dir, n.replace(/\.(-?\d+|stream)\.zst$/, ".raw")));
  const t0 = Date.now();
  let ok = false, why = "";
  try {
    const got = Zstd.decompress(new Uint8Array(readFileSync(join(dir, n))));
    ok = got.length === raw.length && Buffer.compare(Buffer.from(got.buffer, got.byteOffset, got.length), raw) === 0;
    if (!ok) { let i = 0; while (i < got.length && got[i] === raw[i]) i++; why = `differs at byte ${i} of ${raw.length} (got ${got.length})`; }
  } catch (e) { why = e.message; }
  ok ? pass++ : fail++;
  console.log((ok ? "ok   " : "FAIL ") + n + " " + (Date.now() - t0) + " ms" + (why ? " " + why : ""));
}
console.log(`\n${pass}/${pass + fail} decompress to the same bytes`);
process.exit(fail ? 1 : 0);
