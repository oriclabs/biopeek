// Genome tracks without a page: places, gene models, read shapes, depth.
// Depth and mismatches are compared with samtools and pysam, from the files
// tests/fixtures/make-bam.py made.
// Run with: node --test tests/unit/tracks.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const tracks = require("../../src/tracks.js");
const bam = require("../../src/bam.js");

const DIR = path.join(__dirname, "..", "fixtures", "bam");
const many = JSON.parse(fs.readFileSync(path.join(DIR, "many.json"), "utf8"));
const sha = (list) => createHash("sha256").update(list.join("\n")).digest("hex");

async function open(name) {
  const b = new Uint8Array(fs.readFileSync(path.join(DIR, name)));
  const source = { size: b.length, read: async (s, e) => b.slice(s, e) };
  const head = await bam.openBam(source);
  const { rows } = await bam.readRecords(source, head);
  return { source, head, rows, index: bam.parseBai(new Uint8Array(fs.readFileSync(path.join(DIR, name + ".bai")))) };
}

test("depth is samtools depth, base by base", async () => {
  const f = await open("many.bam");
  const t = tracks.prepare({ format: "sam", rows: f.rows, header: f.head.text, refs: f.head.refs });
  const b = tracks.countedBlocks(t.per.get("chr1"));
  assert.equal(sha(Array.from(tracks.depthBins(b.starts, b.ends, b.n, 0, 1, 60000))), many.depth_chr1_sha256);
  // Larger bins hold the mean of their bases
  const each = many.depth["chr1:30001-30200"];
  const bins = Array.from(tracks.depthBins(b.starts, b.ends, b.n, 30000, 8, 25));
  bins.forEach((v, i) => assert.ok(Math.abs(v - each.slice(i * 8, i * 8 + 8).reduce((x, y) => x + y) / 8) < 1e-9));
});

test("depth read through the index is the same", async () => {
  const f = await open("many.bam"), b = new tracks.Blocks();
  const got = await bam.readRegion(f.source, f.head, f.index, 0, 30000, 30200, { keep: 5, skip: 4 | 256 | 512 | 1024, onBlock: (s, e) => b.add(s, e) });
  assert.deepEqual(Array.from(tracks.depthBins(b.starts, b.ends, b.n, 30000, 1, 200)), many.depth["chr1:30001-30200"]);
  assert.equal(got.rows.length, 5); // no more kept than asked
  assert.equal(got.kept, false);
  assert.ok(bam.regionBytes(f.index, 0, 30000, 30200) > 0);
});

test("mismatches are those pysam finds", async () => {
  const f = await open("many.bam"), found = [];
  for (const r of f.rows) {
    if (r[1] & 4) continue;
    const s = tracks.readShape(r[3] - 1, r[5], r[9], (r[11].match(/MD:Z:(\S+)/) || [])[1]);
    s.mismatches.forEach(([at, base]) => found.push(`${r[0]}:${at}${base}`));
  }
  assert.equal(found.length, many.mismatches[0]);
  assert.equal(sha(found), many.mismatches[1]);
});

test("a read's shape from its CIGAR", () => {
  const s = tracks.readShape(100, "3S4M2I3M2D5M10N4=1X2H", "AAACCCCGGTTTAAAAACCCCG");
  assert.deepEqual(s.blocks, [[100, 107], [109, 114], [124, 129]]);
  assert.deepEqual(s.deletions, [[107, 109]]);
  assert.deepEqual(s.skips, [[114, 124]]);
  assert.deepEqual(s.insertions, [[104, 2]]);
  assert.deepEqual(s.mismatches, [[128, "G"]]);
  assert.equal(s.end, 129);
  assert.equal(s.known, true);
  assert.equal(tracks.readShape(0, "10M", "ACGTACGTAC").known, false);
});

test("genes, transcripts and their parts from GFF3 and GTF", () => {
  const gff3 = [
    ["1", "e", "chromosome", 1, 9000, ".", ".", ".", "ID=chromosome:1"],
    ["1", "e", "gene", 100, 900, ".", "+", ".", "ID=gene:G1;Name=ABC%2C1"],
    ["1", "e", "mRNA", 100, 900, ".", "+", ".", "ID=transcript:T1;Parent=gene:G1;Name=ABC-201"],
    ["1", "e", "exon", 100, 300, ".", "+", ".", "Parent=transcript:T1"],
    ["1", "e", "CDS", 200, 300, ".", "+", "0", "ID=CDS:P1;Parent=transcript:T1"],
    ["1", "e", "CDS", 2000, 2300, ".", "-", "0", "ID=x;gene=lone"],
  ];
  const g = tracks.geneModels(gff3);
  assert.equal(g.undrawn, 1);
  assert.deepEqual(g.items.map((i) => [i.name, i.type, i.top, i.children, i.parts.length]),
    [["ABC,1", "gene", true, 1, 0], ["ABC-201", "mRNA", false, 0, 2], ["lone", "CDS", true, 0, 0]]);

  // A GTF with exon lines only, as UCSC writes them
  const gtf = [
    ["chr1", "u", "exon", 11, 20, ".", "-", ".", 'gene_id "G"; transcript_id "T"; gene_name "XYZ";'],
    ["chr1", "u", "exon", 31, 40, ".", "-", ".", 'gene_id "G"; transcript_id "T"; gene_name "XYZ";'],
  ];
  const [only, ...rest] = tracks.geneModels(gtf).items;
  assert.equal(rest.length, 0);
  assert.deepEqual([only.name, only.start, only.end, only.parts.length, only.top], ["XYZ", 10, 40, 2, true]);
});

test("BED blocks, with their thick part", () => {
  const it = tracks.bedItem(["chr1", 1000, 5000, "g", 0, "+", 1200, 4800, "0", "2", "567,488,", "0,3512"], 0);
  assert.deepEqual(it.parts, [{ start: 1000, end: 1567, cds: false }, { start: 1200, end: 1567, cds: true },
    { start: 4512, end: 5000, cds: false }, { start: 4512, end: 4800, cds: true }]);
  assert.deepEqual(tracks.bedItem(["chr1", 5, 5], 0).end, 6); // a place between bases still shows
});

test("rows overlapping a window, with one long row among short ones", () => {
  const rows = [["c", 0, 100000]];
  for (let i = 0; i < 1000; i++) rows.push(["c", i * 100, i * 100 + 50]);
  const ix = tracks.prepare({ format: "bed", rows }).per.get("c");
  const brute = (s, e) => rows.filter((r) => r[2] > s && r[1] < e).length;
  for (const [s, e] of [[0, 1], [50, 100], [5000, 5100], [99949, 99950], [99950, 100000], [100000, 100100]]) {
    assert.equal(tracks.overlapping(ix, s, e).length, brute(s, e), `${s}-${e}`);
  }
});

test("what each file says of its assembly, and nothing when it does not", () => {
  const sam = tracks.statedReference("sam", "@HD\tVN:1.6\n@SQ\tSN:chr1\tLN:248956422\tAS:GRCh38\n");
  assert.equal(sam.assembly, "GRCh38");
  assert.equal(sam.lengths.get("chr1"), 248956422);
  const vcf = tracks.statedReference("vcf", "##reference=file:///data/hg19.fa\n##contig=<ID=1,length=249250621,assembly=b37>\n");
  assert.equal(vcf.assembly, "hg19.fa, b37");
  assert.equal(vcf.lengths.get("1"), 249250621);
  assert.equal(tracks.statedReference("gff", "##gff-version 3\n#!genome-build GRCh38.p14\n##sequence-region 22 1 50818468\n").assembly, "GRCh38.p14");
  assert.equal(tracks.statedReference("bed", 'track name="x" db=mm39\n').assembly, "mm39");
  assert.equal(tracks.statedReference("bed", "chr1\t1\t2\n").assembly, "");
});

test("one list of sequences for files that name them differently", () => {
  const t = (names) => tracks.prepare({ format: "bed", rows: names.map((n) => [n, 0, 10]) });
  assert.deepEqual(tracks.allSequences([t(["chr1", "chr2"]), t(["1", "2", "X"])]), ["chr1", "chr2", "X"]);
  // 1 and Chr1 in one file are two sequences; chr1 is the nearer name, so 1 stays apart
  assert.deepEqual(tracks.allSequences([t(["chr1"]), t(["1", "Chr1"])]), ["chr1", "1"]);
  assert.deepEqual(tracks.allSequences([t(["chrM"]), t(["MT"])]), ["chrM", "MT"]);
});

test("finding a gene by name", () => {
  const gff = tracks.prepare({ format: "gff", rows: [
    ["1", "e", "mRNA", 100, 900, ".", "+", ".", "ID=t;Parent=g;Name=TP53"],
    ["1", "e", "gene", 100, 900, ".", "+", ".", "ID=g;Name=TP53"],
    ["1", "e", "gene", 2000, 2900, ".", "+", ".", "ID=h;Name=TP53BP1"],
  ] });
  const hits = tracks.findNames([gff], "tp53");
  assert.deepEqual(hits.map((h) => [h.item.name, h.item.type]), [["TP53", "gene"], ["TP53", "mRNA"], ["TP53BP1", "gene"]]);
  assert.deepEqual(tracks.findNames([gff], "brca"), []);
});

test("lanes keep items apart and count what does not fit", () => {
  const items = [0, 5, 10, 20].map((s) => ({ start: s, end: s + 12 }));
  assert.deepEqual(tracks.packLanes(items, 1, 2), { lanes: [0, 1, -1, 0], used: 2, left: 1 });
});

test("the ruler steps by 1, 2 or 5", () => {
  assert.deepEqual([10, 100, 1234, 1e6, 2.5e8].map((n) => tracks.rulerStep(n, 8)), [2, 20, 200, 200000, 5e7]);
  assert.equal(tracks.placeText("chr1", 99, 200), "chr1:100-200");
});

test("mismatches against a reference for reads with no MD tag: aligned bases only, N is no mismatch", () => {
  const ref = "ACGTACGTACGTACGT";
  // 2 soft-clipped, 4 aligned, a 2-base deletion, 3 aligned, an insertion, 2 aligned
  const s = tracks.readShape(0, "2S4M2D3M1I2M", "GGACGAACGTAN", null);
  assert.equal(s.known, false);
  // ACGA at 0-3 (ref ACGT): 3 differs; ACG at 6-8 (ref GTA): all three; T inserted; AN at 9-10 (ref CG): 9, and N is no mismatch
  assert.deepEqual(tracks.refMismatches(s, "GGACGAACGTAN", (p) => ref.charAt(p)), [[3, "A"], [6, "A"], [7, "C"], [8, "G"], [9, "A"]]);
  assert.deepEqual(tracks.refMismatches(s, "*", (p) => ref.charAt(p)), []);
});

test("assemblies stated differently are said before tracks are mixed; GRCh37 and hg19 are one", () => {
  const t = (label, assembly) => ({ file: { label }, assembly });
  assert.match(tracks.assemblyWarning([t("a.vcf", "GRCh38"), t("b.gff3", "GRCh37.p13")]), /different assemblies: GRCh38 \(a\.vcf\); GRCh37\.p13 \(b\.gff3\)/);
  assert.equal(tracks.assemblyWarning([t("a.vcf", "GRCh37"), t("b.vcf", "hg19")]), "");
  assert.match(tracks.assemblyWarning([t("a.vcf", "hg38"), t("b.bed", "")]), /hg38 is stated by a\.vcf; b\.bed does not say/);
  assert.equal(tracks.assemblyWarning([t("a.bed", ""), t("b.bed", "")]), "");
});
