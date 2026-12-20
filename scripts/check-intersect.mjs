// BioPeek's Overlap (src/intersect.js) against bedtools and bcftools isec,
// from scripts/intersect-reference.py: for interval pairs, the records of
// each that overlap the other and those that do not, and bedtools jaccard's
// four figures; for VCF pairs, bcftools isec's four sets.
//   node scripts/check-intersect.mjs REFERENCE.json [PATH-PREFIX-MAP]
// Paths in the reference are WSL paths (/mnt/d/...); they are read as D:/...
import fs from "node:fs";
import zlib from "node:zlib";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const I = require("../src/intersect.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const local = (p) => p.replace(/^\/mnt\/([a-z])\//, (m, d) => d.toUpperCase() + ":/");
const lines = (p) => {
  let buf = fs.readFileSync(local(p));
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return buf.toString("utf8").split("\n").filter((l) => l && !/^(#|track|browser)/.test(l)).map((l) => l.replace(/\r$/, "").split("\t"));
};
let pass = 0, fail = 0;
function check(name, what, got, want) {
  const ok = typeof want === "number" && !Number.isInteger(want) ? Math.abs(got - want) < 5e-6 * Math.max(1, Math.abs(want)) : got === want;
  if (ok) pass++; else { fail++; console.log(`  DIFF ${name} ${what}: BioPeek ${got}, ${refs._reference.split(";")[0]} ${want}`); }
}
const sum = (flags, v) => flags.reduce((n, f) => n + (f === v ? 1 : 0), 0);

for (const [name, ref] of Object.entries(refs)) {
  if (name.startsWith("_")) continue;
  const before = pass;
  if (ref.kind === "bed") {
    const iv = (rows) => rows.map((r) => ({ chrom: r[0], start: Number(r[1]), end: Number(r[2]) }));
    const r = I.intervals(iv(lines(ref.a)), iv(lines(ref.b)));
    check(name, "A shared", sum(Array.from(r.aShared), 1), ref.aShared);
    check(name, "A only", sum(Array.from(r.aShared), 0), ref.aOnly);
    check(name, "B shared", sum(Array.from(r.bShared), 1), ref.bShared);
    check(name, "B only", sum(Array.from(r.bShared), 0), ref.bOnly);
    check(name, "jaccard intersection", r.jaccard.intersection, ref.intersection);
    check(name, "jaccard union", r.jaccard.union, ref.union);
    check(name, "jaccard", Number(r.jaccard.jaccard.toPrecision(6)), ref.jaccard);
    check(name, "jaccard n_intersections", r.jaccard.intersections, ref.intersections);
  } else {
    const r = I.variants(lines(ref.a), lines(ref.b));
    check(name, "A only", sum(Array.from(r.aShared), 0), ref.aOnly);
    check(name, "B only", sum(Array.from(r.bShared), 0), ref.bOnly);
    check(name, "A shared", sum(Array.from(r.aShared), 1), ref.aShared);
    check(name, "B shared", sum(Array.from(r.bShared), 1), ref.bShared);
  }
  console.log(`${name}: ${pass - before} agree`);
}
console.log(`${pass} agree, ${fail} differ`);
process.exit(fail ? 1 : 0);
