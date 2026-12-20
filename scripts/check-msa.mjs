// BioPeek's alignment figures (src/msa.js) against Biopython's reading of
// the same files (scripts/msa-reference.py), and BioPeek's Clustal
// conservation marks against the line Clustal wrote in the file.
//
//   python -I scripts/msa-reference.py DIR/*.aln DIR/*.sto* > ref.json
//   node scripts/check-msa.mjs ref.json DIR
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Msa = require("../src/msa.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dir = process.argv[3];
let pass = 0, fail = 0;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
function check(name, what, ok, got, want) {
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}: ${what}: got ${got}, want ${want}`); }
}
const near = (x, y, tol = 1e-6) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
const GC = { "consensus secondary structure": "SS_cons", secondary_structure: "SS_cons", "consensus sequence": "seq_cons", "GC:seq_cons": "seq_cons" };

for (const ref of refs) {
  let raw = fs.readFileSync(path.join(dir, ref.file));
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = zlib.gunzipSync(raw);
  const a = Msa.parse(raw.toString("utf8")), cols = Msa.columns(a), s = Msa.summary(a, cols), n = ref.file;
  if (ref.error) { console.log(`${n}: Biopython could not read it (${ref.error}); BioPeek read ${a.seqs.length} sequences`); continue; }
  check(n, "sequences", a.seqs.length === ref.sequences, a.seqs.length, ref.sequences);
  check(n, "columns", a.width === ref.columns, a.width, ref.columns);
  check(n, "names", sha(a.names.join("\n")) === ref.names_sha256, "differ", "");
  // Biopython writes Stockholm's "." gaps as "-"
  const rows = a.kind === "stockholm" ? a.seqs.map((r) => r.replace(/\./g, "-")) : a.seqs;
  check(n, "aligned rows", sha(rows.join("\n")) === ref.rows_sha256, "differ", "");
  check(n, "alphabet", a.alphabet === ref.alphabet, a.alphabet, ref.alphabet);
  check(n, "consensus", s.consensus === ref.consensus, s.consensus.slice(0, 40), ref.consensus.slice(0, 40));
  check(n, "gap %", near(s.gapPct, ref.gap_pct), s.gapPct, ref.gap_pct);
  check(n, "columns without gaps", s.gapFree === ref.gap_free_columns, s.gapFree, ref.gap_free_columns);
  const bits = cols.map((c) => c.bits);
  check(n, "logo bits, sum", near(bits.reduce((x, y) => x + y, 0), ref.bits_sum), bits.reduce((x, y) => x + y, 0), ref.bits_sum);
  check(n, "logo bits, every column", sha(bits.map((b) => b.toFixed(6)).join(",")) === ref.bits_sha, "differ", "");
  if (ref.mean_pairwise_identity_pct != null) check(n, "mean pairwise identity %", near(s.meanIdentity, ref.mean_pairwise_identity_pct), s.meanIdentity, ref.mean_pairwise_identity_pct);
  for (const [k, v] of Object.entries(ref.column_annotations || {})) {
    if (k === "clustal_consensus") {
      const want = v.padEnd(a.width, " ");
      let differ = 0;
      for (let c = 0; c < a.width; c++) if (want[c] !== s.marks[c]) differ++;
      check(n, "Clustal marks (*:.) against the file's line", differ === 0, differ + " columns differ", "0");
      check(n, "the file's line as read", a.marks.replace(/\s+$/, "") === v.replace(/\s+$/, ""), "differs", "");
    } else if (GC[k]) check(n, "#=GC " + GC[k], a.gc[GC[k]] === v, a.gc[GC[k]], v);
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
