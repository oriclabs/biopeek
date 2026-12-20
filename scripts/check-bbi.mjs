// BioPeek's bigWig and bigBed reader (src/bbi.js) against UCSC's tools, from
// scripts/bbi-reference.py: bigWigInfo/bigBedInfo figures, every record of
// each chromosome (count and SHA-256 of bigWigToBedGraph/bigBedToBed text),
// the records of chosen regions (bigWigToBedGraph cuts them at the region's
// edges), and bigWigSummary's mean, min and max bins. Its coverage comes
// from zoom levels by a rounding it does not document: reported, not checked.
//   node scripts/check-bbi.mjs REFERENCE.json
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Bbi = require("../src/bbi.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const local = (p) => p.replace(/^\/mnt\/([a-z])\//, (m, d) => d.toUpperCase() + ":/");
let pass = 0, fail = 0, shown = 0;
function check(name, what, ok, got, want) {
  if (ok) pass++;
  else { fail++; if (shown++ < 40) console.log(`  DIFF ${name} ${what}: BioPeek ${got}, UCSC ${want}`); }
}
function fileSource(path) {
  const fd = fs.openSync(path, "r"), size = fs.fstatSync(fd).size;
  return { size, read: async (s, e) => { e = Math.min(e, size); const b = Buffer.alloc(Math.max(0, e - s)); fs.readSync(fd, b, 0, b.length, s); return new Uint8Array(b.buffer, b.byteOffset, b.length); } };
}
// C's %g (6 significant digits), as UCSC prints values
function g(v) {
  if (v === 0) return "0";
  if (!isFinite(v)) return String(v);
  const exp = Number(v.toExponential(5).split("e")[1]);
  if (exp < -4 || exp >= 6) {
    let [m, e] = v.toExponential(5).split("e");
    m = m.replace(/\.?0+$/, "");
    const n = Math.abs(Number(e));
    return m + "e" + (Number(e) < 0 ? "-" : "+") + (n < 10 ? "0" : "") + n;
  }
  return v.toFixed(Math.max(0, 5 - exp)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
const line = (kind) => kind === "wig" ? (x) => `${x.chrom}\t${x.start}\t${x.end}\t${g(x.value)}` : (x) => `${x.chrom}\t${x.start}\t${x.end}` + (x.rest ? "\t" + x.rest : "");
const close = (a, b) => Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(b));

for (const [name, ref] of Object.entries(refs)) {
  if (name.startsWith("_")) continue;
  const before = pass, r = await Bbi.open(fileSource(local(ref.path))), inf = Bbi.info(r), fmt = line(ref.kind);
  check(name, "chromosomes", inf.chromosomes === ref.info.chromCount, inf.chromosomes, ref.info.chromCount);
  check(name, "zoom levels", inf.zoomLevels === ref.info.zoomLevels, inf.zoomLevels, ref.info.zoomLevels);
  if (ref.kind === "wig") {
    check(name, "basesCovered", inf.basesCovered === ref.info.basesCovered, inf.basesCovered, ref.info.basesCovered);
    for (const k of ["mean", "min", "max", "std"]) check(name, k, Math.abs(inf[k] - ref.info[k]) < 5e-6 * Math.max(1, Math.abs(ref.info[k])), inf[k], ref.info[k]);
  } else {
    check(name, "itemCount", inf.items === ref.info.itemCount, inf.items, ref.info.itemCount);
    check(name, "basesCovered", inf.basesCovered === ref.info.basesCovered, inf.basesCovered, ref.info.basesCovered);
  }
  for (const [chrom, size] of ref.chroms) {
    const want = ref.records[chrom];
    const got = (await Bbi.records(r, chrom, 0, size)).records;
    if (!want) { check(name, `${chrom} records`, got.length === 0, got.length, 0); continue; }
    const h = crypto.createHash("sha256");
    got.forEach((x) => h.update(fmt(x) + "\n"));
    check(name, `${chrom} every record (${want.count})`, got.length === want.count && h.digest("hex") === want.sha256, got.length, want.count);
  }
  for (const reg of ref.regions) {
    const got = (await Bbi.records(r, reg.chrom, reg.start, reg.end)).records
      .map((x) => ref.kind === "wig" ? { ...x, start: Math.max(x.start, reg.start), end: Math.min(x.end, reg.end) } : x).map(fmt);
    const ok = got.length === reg.lines.length && got.every((l, i) => l === reg.lines[i]);
    check(name, `region ${reg.chrom}:${reg.start}-${reg.end} (${reg.lines.length} lines)`, ok, got.length + " " + (got.find((l, i) => l !== reg.lines[i]) || ""), reg.lines.length + " " + (reg.lines.find((l, i) => l !== got[i]) || ""));
  }
  let coverage = 0;
  for (const s of ref.summaries) {
    if (!s.values) continue;
    const zoom = Bbi.zoomFor(r, s.end - s.start, s.bins);
    const items = zoom ? await Bbi.zoomRecords(r, zoom, s.chrom, s.start, s.end) : (await Bbi.records(r, s.chrom, s.start, s.end)).records;
    const bins = Bbi.binStats(items, s.start, s.end, s.bins, !!zoom);
    const got = bins.map((b) => !b.covered ? "n/a" : s.type === "mean" ? b.mean : s.type === "min" ? b.min : s.type === "max" ? b.max : b.covered / (b.end - b.start));
    if (s.type === "coverage") {
      got.forEach((v, i) => { if (v !== "n/a" && s.values[i] !== "n/a") coverage = Math.max(coverage, Math.abs(v - Number(s.values[i]))); });
      continue;
    }
    const ok = got.every((v, i) => (v === "n/a") === (s.values[i] === "n/a") && (v === "n/a" || close(v, Number(s.values[i]))));
    check(name, `summary ${s.type} ${s.bins} bins ${s.chrom}:${s.start}-${s.end} (${zoom ? "zoom " + zoom.reduction : "full"})`, ok,
      got.slice(0, 4).map((v) => typeof v === "number" ? v.toPrecision(6) : v).join(" "), s.values.slice(0, 4).join(" "));
  }
  console.log(`${name}: ${pass - before} agree` + (ref.kind === "wig" ? `; coverage within ${coverage.toFixed(4)} of bigWigSummary's` : ""));
}
console.log(`${pass} agree, ${fail} differ`);
process.exit(fail ? 1 : 0);
