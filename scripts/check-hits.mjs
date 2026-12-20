// BioPeek's PAF and BLAST tabular figures (src/hits.js) against
// paftools.js stat, pandas and BLAST's own hit counts
// (scripts/hits-reference.py).
//
//   node scripts/check-hits.mjs ref.json DIR...
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Hits = require("../src/hits.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dirs = process.argv.slice(3);
let pass = 0, fail = 0;
function check(name, what, ok, got, want) {
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}: ${what}: got ${got}, want ${want}`); }
}
const near = (x, y, tol = 1e-9) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
const find = (f) => dirs.map((d) => path.join(d, f)).find((p) => fs.existsSync(p));
const BINS = ["[0,50)", "[50,100)", "[100,300)", "[300,400)", "[400,1000)", "[1000,inf)"];

for (const r of refs) {
  const text = fs.readFileSync(find(r.file), "utf8"), n = r.file;
  check(n, "recognised as " + r.kind, Hits.kindOf(text) === r.kind, Hits.kindOf(text), r.kind);
  if (r.kind === "paf") {
    const f = Hits.pafFigures(Hits.parsePaf(text).paf.rows);
    for (const [k, want] of [["alignments", r.alignments], ["targets", r.targets], ["matches", r.matches], ["block", r.block], ["forward", r.forward], ["reverse", r.reverse], ["mapq60", r.mapq60]])
      check(n, k + " (pandas)", f[k] === want, f[k], want);
    const p = r.paftools;
    if (!p) continue;
    check(n, "primary alignments (paftools)", f.primary === p["primary alignments"], f.primary, p["primary alignments"]);
    check(n, "secondary alignments (paftools)", f.secondary === p["secondary alignments"], f.secondary, p["secondary alignments"]);
    check(n, "mapped sequences (paftools)", f.queries === p["mapped sequences"], f.queries, p["mapped sequences"]);
    check(n, "bases in mapped sequences (paftools)", f.queryBases === p["bases in mapped sequences"], f.queryBases, p["bases in mapped sequences"]);
    check(n, "mapped bases (paftools)", f.mapped === p["mapped bases"], f.mapped, p["mapped bases"]);
    check(n, "substitutions (paftools)", f.subs === p["substitutions"], f.subs, p["substitutions"]);
    BINS.forEach((b, i) => {
      check(n, "insertions in " + b + " (paftools)", f.ins[i] === p["insertions in " + b], f.ins[i], p["insertions in " + b]);
      check(n, "deletions in " + b + " (paftools)", f.del[i] === p["deletions in " + b], f.del[i], p["deletions in " + b]);
    });
  } else {
    const parsed = Hits.parseBlast(text), b = parsed.blast, f = Hits.blastFigures(b);
    for (const [k, got, want] of [["hits", f.hits, r.hits], ["queries with hits", f.queriesWithHits, r.queries_with_hits], ["subjects", f.subjects, r.subjects],
      ["query-subject pairs", f.pairs, r.pairs], ["e-value <= 1e-5", f.strong, r.strong]]) check(n, k + " (pandas)", got === want, got, want);
    check(n, "mean % identity (pandas)", near(f.meanPident, r.mean_pident), f.meanPident, r.mean_pident);
    check(n, "best hit % identity (pandas)", near(f.bestPident, r.best_pident), f.bestPident, r.best_pident);
    check(n, "mean alignment length (pandas)", near(f.lengthMean, r.mean_length), f.lengthMean, r.mean_length);
    if (r.queries) {
      check(n, "queries searched (BLAST's comments)", b.queries === r.queries, b.queries, r.queries);
      check(n, "queries with no hits (BLAST's comments)", b.zero === r.zero, b.zero, r.zero);
      const differ = b.said.filter((x) => x.said !== null && x.said !== x.rows).length;
      check(n, "hits per query against BLAST's own counts", differ === 0 && r.said_differ === 0, differ, 0);
    }
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
