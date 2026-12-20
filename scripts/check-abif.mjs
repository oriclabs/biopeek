// BioPeek's reader of Sanger trace files (src/abif.js) against Biopython's
// reading of the same files (scripts/abif-reference.py).
//
//   node scripts/check-abif.mjs DIR abif-reference.json
//
// For each file: the base calls, every quality, every peak location, the
// four traces (length, sum, highest point), their base order and the read
// Biopython's abi-trim keeps. A file Biopython refuses must be refused too.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const abif = require("../src/abif.js");
const [dir, refFile] = process.argv.slice(2);
const reference = JSON.parse(fs.readFileSync(refFile, "utf8"));
let checked = 0, differ = 0, files = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (const [name, ref] of Object.entries(reference)) {
  if (name.startsWith("_")) continue;
  files++;
  const buf = fs.readFileSync(path.join(dir, name));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const problems = [], check = (label, got, want) => { checked++; if (!same(got, want)) { differ++; problems.push(`${label}: BioPeek ${String(JSON.stringify(got)).slice(0, 80)}, Biopython ${String(JSON.stringify(want)).slice(0, 80)}`); } };
  let r = null, error = null;
  try { r = abif.read(ab); } catch (e) { error = e.message; }
  if (ref.error) {
    check("refused", !!error, true);
  } else if (error) {
    check("read", error, "read");
  } else {
    check("sequence", r.sequence, ref.sequence);
    check("qualities", r.qualities, ref.qualities);
    check("peaks", r.peaks, ref.peaks);
    if (ref["base order"]) check("base order", r.order, ref["base order"]);
    for (const [tag, t] of Object.entries(ref.traces)) {
      const k = ["DATA9", "DATA10", "DATA11", "DATA12"].indexOf(tag), d = r.traces[r.order.charAt(k)] || [];
      check(tag, { length: d.length, sum: d.reduce((s, v) => s + v, 0), max: d.length ? Math.max(...d) : 0 }, t);
    }
    if (ref.trimmed !== undefined) check("trimmed read", r.sequence.substring(r.trim[0], r.trim[1]), ref.trimmed);
    const s = abif.stats(r);
    if (ref.length) {
      check("Q20 bases", s["Q20 bases"], ref["Q20 bases"]);
      check("Q30 bases", s["Q30 bases"], ref["Q30 bases"]);
      check("Mean quality", s["Mean quality"], ref["mean quality"].toFixed(1));
    }
    const started = (r.details.find((d) => d[0] === "Run started") || [])[1];
    // Biopython writes " " when the run has no date: no figure to compare
    if (ref["run start"] && ref["run start"].trim()) check("run started", started, ref["run start"]);
  }
  console.log(`${problems.length ? "DIFFERS" : "AGREE  "} ${name}${error && ref.error ? "  (refused, as by Biopython)" : ""}`);
  problems.forEach((p) => console.log("          " + p));
}
console.log(`\n${checked} figures checked in ${files} files: ${checked - differ} agree, ${differ} differ.`);
process.exitCode = differ ? 1 : 0;
