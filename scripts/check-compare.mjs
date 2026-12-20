// The Compare view's FASTQ figures (src/compare.js) against FastQC's, from
// scripts/fastqc-reference.py: reads, %GC, the deduplicated share and each
// duplication level, the overrepresented sequences, and adapter content at
// every position. FastQC's per-read GC counts come from a model it does not
// document, so they cannot match count for count: the check is that
// BioPeek's counts cover every read once and peak where FastQC's do (within
// one percent).
//   node scripts/check-compare.mjs REFERENCE.json FILE...
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import readline from "node:readline";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Compare = require("../src/compare.js");

const [refPath, ...inputs] = process.argv.slice(2);
const refs = JSON.parse(fs.readFileSync(refPath, "utf8"));
let pass = 0, fail = 0;
function check(file, what, ok, got, want) {
  if (ok) pass++; else { fail++; console.log(`  DIFF ${file} ${what}: BioPeek ${got}, FastQC ${want}`); }
}

for (const input of inputs) {
  const name = path.basename(input), ref = refs[name];
  if (!ref) { console.log("no reference for", name); continue; }
  let stream = fs.createReadStream(input);
  if (/\.gz$/.test(input)) stream = stream.pipe(zlib.createGunzip());
  const pr = Compare.profiler(), lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let k = 0, seq = "";
  for await (const line of lines) {
    if (k % 4 === 1) seq = line;
    else if (k % 4 === 3) pr.add(seq, line);
    k++;
  }
  const got = pr.result(), before = pass;
  check(name, "reads", got.reads === ref.reads, got.reads, ref.reads);
  check(name, "%GC", Math.floor(got.gcPercent) === ref.gc, got.gcPercent.toFixed(2), ref.gc);
  check(name, "deduplicated %", Math.abs(got.duplication.deduplicatedPercent - ref.deduplicated) < 0.01, got.duplication.deduplicatedPercent.toFixed(3), ref.deduplicated);
  ref.levels.forEach((lv, i) => {
    const mine = got.duplication.levels[i];
    check(name, "level " + lv.level, Math.abs(mine.ofTotal - lv.ofTotal) < 0.01, mine.ofTotal.toFixed(3), lv.ofTotal);
  });
  const over = new Map(got.overrepresented.map((o) => [o.sequence, o]));
  check(name, "overrepresented count", got.overrepresented.length === ref.overrepresented.length, got.overrepresented.length, ref.overrepresented.length);
  ref.overrepresented.forEach((o) => {
    const mine = over.get(o.sequence);
    check(name, "overrepresented " + o.sequence.slice(0, 20), mine && mine.count === o.count && Math.abs(mine.percent - o.percent) < 0.01,
      mine ? mine.count + " " + mine.percent.toFixed(3) : "missing", o.count + " " + o.percent);
  });
  for (const [adName, byPos] of Object.entries(ref.adapters)) {
    const mine = got.adapters.find((a) => a.name === adName);
    const positions = Object.keys(byPos).map(Number);
    let worst = 0, at = 0;
    positions.forEach((p) => { const v = mine && mine.curve[p - 1] ? mine.curve[p - 1][1] : 0, d = Math.abs(v - byPos[p]); if (d > worst) { worst = d; at = p; } });
    check(name, `adapter ${adName} (${positions.length} positions; worst at ${at})`, mine && mine.curve.length === positions.length && worst < 0.001,
      mine ? `${mine.curve.length} positions, ${(mine.curve[at - 1] || [0, 0])[1]}` : "missing", `${positions.length} positions, ${byPos[at]}`);
  }
  // GC per read: every read counted once, and the peak where FastQC's is
  const fq = ref.gcCounts, total = Object.values(fq).reduce((a, b) => a + b, 0);
  let mode = 0, fqMode = 0;
  got.gcCounts.forEach((v, i) => { if (v > got.gcCounts[mode]) mode = i; });
  Object.entries(fq).forEach(([i, v]) => { if (fq[fqMode] === undefined || v > fq[fqMode]) fqMode = Number(i); });
  const counted = got.gcCounts.reduce((a, b) => a + b, 0);
  check(name, "GC per read covers every read", counted === got.reads, counted, got.reads);
  check(name, "GC per read peaks where FastQC's does (within 1%)", Math.abs(mode - fqMode) <= 1, mode, fqMode);
  console.log(`${name}: ${pass - before} checks agree; reads ${got.reads}; GC per read peaks at ${mode}% (FastQC's model ${fqMode}%, total ${Math.round(total)})`);
}
console.log(`${pass} agree, ${fail} differ`);
process.exit(fail ? 1 : 0);
