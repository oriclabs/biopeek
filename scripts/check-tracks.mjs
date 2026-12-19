// BioPeek's genome-track functions against the standard tools.
//
//   node scripts/check-tracks.mjs DIR tracks.json
//
// tracks.json is what scripts/track-reference.py wrote for the files in
// DIR. For each check this runs src/tracks.js (and src/bam.js) in Node on
// the same file, as the Tracks view does, and compares:
// - depth, base by base, with samtools depth -a;
// - the rows in each window with tabix;
// - genes, transcripts and exons in each window with Ensembl's REST API.
// Exits 1 when anything differs.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const tracks = require("../src/tracks.js");
const bam = require("../src/bam.js");

const [dir, refFile] = process.argv.slice(2);
if (!dir || !refFile) {
  console.error("usage: node scripts/check-tracks.mjs DIR tracks.json");
  process.exit(2);
}
const reference = JSON.parse(fs.readFileSync(refFile, "utf8"));
let compared = 0, differ = 0;

function report(name, what, bad, n) {
  compared += n;
  differ += bad.length;
  console.log(`${bad.length ? "DIFFERS" : "ok     "} ${name}  ${what}: ${n - bad.length} of ${n} agree`);
  for (const b of bad.slice(0, 6)) console.log(`          ${b}`);
}

function textOf(file) {
  const buf = fs.readFileSync(file);
  return (file.endsWith(".gz") ? zlib.gunzipSync(buf) : buf).toString("utf8");
}

// Rows as BioPeek's readers give them: tab-separated, the coordinates as numbers
function tableRows(text, numeric) {
  return text.split("\n").filter((l) => l && !/^(#|track|browser)/.test(l)).map((l) => {
    const f = l.replace(/\r$/, "").split("\t");
    for (const i of numeric) f[i] = Number(f[i]);
    return f;
  });
}

const key = (a) => a.join(":");
function sameSets(name, label, shown, wanted) {
  const want = new Map(), got = new Map();
  for (const w of wanted) want.set(key(w), (want.get(key(w)) || 0) + 1);
  for (const s of shown) got.set(key(s), (got.get(key(s)) || 0) + 1);
  const bad = [];
  for (const [k, n] of want) if (got.get(k) !== n) bad.push(`${label} ${k}: reference ${n}, BioPeek ${got.get(k) || 0}`);
  for (const [k, n] of got) if (!want.has(k)) bad.push(`${label} ${k}: BioPeek ${n}, not in the reference`);
  return bad;
}

for (const check of reference.checks) {
  const file = path.join(dir, check.file);
  if (check.kind === "depth") {
    const b = new Uint8Array(fs.readFileSync(file));
    const source = { size: b.length, read: async (s, e) => b.slice(s, e) };
    const head = await bam.openBam(source);
    const { rows } = await bam.readRecords(source, head);
    const t = tracks.prepare({ format: "sam", rows, header: head.text, refs: head.refs });
    for (const w of check.windows) {
      const ix = t.per.get(w.chrom);
      const blocks = ix ? tracks.countedBlocks(ix) : null;
      const got = blocks ? Array.from(tracks.depthBins(blocks.starts, blocks.ends, blocks.n, w.start - 1, 1, w.depth.length)) : [];
      const bad = [];
      w.depth.forEach((d, i) => { if (got[i] !== d) bad.push(`${w.chrom}:${w.start + i} samtools ${d}, BioPeek ${got[i]}`); });
      report(check.file, `depth ${w.chrom}:${w.start}-${w.end} (${check.tool})`, bad, w.depth.length);
    }
  } else if (check.kind === "overlap") {
    const rows = tableRows(textOf(file), [1, 2]);
    const t = tracks.prepare({ format: "bed", rows });
    for (const w of check.windows) {
      const items = tracks.overlapping(t.per.get(w.chrom), w.start - 1, w.end);
      const shown = items.map((it) => [w.chrom, rows[it.row][1], rows[it.row][2]]);
      report(check.file, `rows in ${w.chrom}:${w.start}-${w.end} (${check.tool})`, sameSets(check.file, "row", shown, w.rows), Math.max(w.rows.length, shown.length));
    }
  } else if (check.kind === "models") {
    const rows = tableRows(textOf(file), [3, 4]);
    const t = tracks.prepare({ format: "gff", rows });
    for (const w of check.windows) {
      const items = tracks.overlapping(t.per.get(w.chrom), w.start - 1, w.end);
      const genes = items.filter((it) => !it.parent && /gene$/i.test(it.type)).map((it) => [it.start + 1, it.end, it.strand]);
      const transcripts = items.filter((it) => it.parent).map((it) => [it.start + 1, it.end, it.strand]);
      // a transcript's exons that lie in the window (Ensembl gives an exon
      // once, however many transcripts share it)
      const exonSet = new Map();
      for (const it of items) for (const p of it.parts) {
        if (p.cds || !/^exon$/i.test(p.type) || p.end <= w.start - 1 || p.start >= w.end) continue;
        exonSet.set(key([p.start + 1, p.end, p.strand]), [p.start + 1, p.end, p.strand]);
      }
      const unique = (list) => Array.from(new Map(list.map((x) => [key(x), x])).values());
      const where = `${w.chrom}:${w.start}-${w.end}`;
      report(check.file, `genes in ${where} (${check.tool})`, sameSets(check.file, "gene", genes, w.genes.map((g) => g.slice(0, 3))), w.genes.length);
      report(check.file, `transcripts in ${where}`, sameSets(check.file, "transcript", transcripts, w.transcripts.map((g) => g.slice(0, 3))), w.transcripts.length);
      report(check.file, `exons in ${where}`, sameSets(check.file, "exon", Array.from(exonSet.values()), unique(w.exons)), unique(w.exons).length);
    }
  }
}
console.log(`\n${compared} values compared: ${compared - differ} agree, ${differ} differ.`);
process.exit(differ ? 1 : 0);
