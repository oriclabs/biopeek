// BioPeek viewer: unit tests of the code the viewer runs. The parsing,
// detection and statistics functions live in src/viewer-core.js, which the
// viewer loads before viewer.js; these tests require that same file.
// Run with: node --test tests/unit/viewer.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

// ── IUPAC motif expansion ───────────────────────────────────────────────

test("IUPAC: TATAWR expands to TATA[AT][AG]", () => {
  assert.strictEqual(core.expandIUPAC("TATAWR"), "TATA[AT][AG]");
});

test("IUPAC: CANNTG expands every N", () => {
  assert.strictEqual(core.expandIUPAC("CANNTG"), "CA[ACGT][ACGT]TG");
});

test("IUPAC: plain ACGT is unchanged", () => {
  assert.strictEqual(core.expandIUPAC("ATCGATCG"), "ATCGATCG");
});

test("IUPAC: a regular expression is passed through", () => {
  assert.strictEqual(core.expandIUPAC("GA[AT]+C"), "GA[AT]+C");
});

test("IUPAC: lowercase codes expand", () => {
  assert.strictEqual(core.expandIUPAC("tataw"), "tata[AT]");
});

test("IUPAC: every ambiguity code has its bases", () => {
  for (const [code, bases] of Object.entries(core.IUPAC_MAP)) {
    assert.strictEqual(core.expandIUPAC(code), bases);
  }
});

// ── Format detection ────────────────────────────────────────────────────

test("format from name: extensions and .gz", () => {
  const cases = {
    "a.fasta": "fasta", "a.fa": "fasta", "a.fna": "fasta", "a.faa": "fasta",
    "a.fastq": "fastq", "a.fq": "fastq", "a.vcf": "vcf", "a.bed": "bed",
    "a.gff": "gff", "a.gff3": "gff", "a.gtf": "gff", "a.csv": "csv", "a.tsv": "tsv",
    "a.sam": "sam", "a.vcf.gz": "vcf", "a.fastq.gz": "fastq", "a.txt": null, "noext": null
  };
  for (const [name, format] of Object.entries(cases)) {
    assert.strictEqual(core.detectFormatFromName(name), format, name);
  }
});

test("format from content overrides a wrong extension", () => {
  assert.strictEqual(core.detectFormat("reads.txt", "@r1\nACGT\n+\nIIII\n"), "fastq");
  assert.strictEqual(core.detectFormat("calls.txt", "##fileformat=VCFv4.2\n#CHROM\tPOS\n"), "vcf");
  assert.strictEqual(core.detectFormat("seqs.txt", ">chr1 test\nACGT\n"), "fasta");
  assert.strictEqual(core.detectFormat("notes.txt", "just some words\n"), "txt");
});

test("every detected format has an icon and colour", () => {
  for (const format of ["fasta", "fastq", "vcf", "bed", "gff", "csv", "tsv", "sam", "txt"]) {
    assert.ok(core.FORMAT_MAP[format] && core.FORMAT_MAP[format].color, format);
  }
});

// ── FASTA parsing ───────────────────────────────────────────────────────

test("FASTA: records, multi-line sequences and GC%", () => {
  const parsed = core.parseFasta(">seq1 first\nACGG\nCC\n>seq2\nAATT\n");
  assert.deepStrictEqual(parsed.columns, ["id", "description", "length", "gc_pct", "sequence"]);
  assert.deepStrictEqual(parsed.rows, [
    ["seq1", "seq1 first", 6, 83.3, "ACGGCC"],
    ["seq2", "seq2", 4, 0, "AATT"]
  ]);
  assert.strictEqual(parsed.seqType, "dna");
});

test("FASTA: Windows line endings and a missing final newline", () => {
  const parsed = core.parseFasta(">a\r\nACGT\r\n>b\r\nGG");
  assert.deepStrictEqual(parsed.rows.map((r) => r[4]), ["ACGT", "GG"]);
});

test("FASTA: empty input gives no records", () => {
  assert.strictEqual(core.parseFasta("").rows.length, 0);
});

test("FASTA: proteins are recognised and get protein columns", () => {
  const parsed = core.parseFasta(">sp|P69905|HBA_HUMAN\nMVLSPADKTNVKAAWGKVGAHAGEYGAEALERMFLSFPTTKTYFPHF\n");
  assert.strictEqual(parsed.seqType, "protein");
  assert.deepStrictEqual(parsed.columns, ["id", "description", "length", "sequence"]);
});

// ── Checks after parsing ────────────────────────────────────────────────

test("checks: a FASTA record with 0% GC is not reported as empty", () => {
  const parsed = core.parseFasta(">polyA\nAAAAAAAA\n");
  parsed.format = "fasta";
  assert.deepStrictEqual(core.validateParsed(parsed, "polyA.fa").warnings, []);
});

test("checks: a FASTA record with no sequence is reported", () => {
  const parsed = core.parseFasta(">empty\n>next\nACGT\n");
  parsed.format = "fasta";
  assert.match(core.validateParsed(parsed, "x.fa").warnings.join(" "), /sequences are empty/);
});

test("checks: few records from many lines explains multi-line FASTA", () => {
  const result = { format: "fasta", columns: ["id", "sequence"], rows: new Array(356).fill(["a", "ACGT"]), _rawLineCount: 49999 };
  assert.match(core.validateParsed(result, "x.fa").warnings.join(" "), /normal for multi-line FASTA/);
});

test("checks: FASTQ explains its 4-line records", () => {
  const result = { format: "fastq", columns: [], rows: new Array(1000).fill(["r", 4, 40, "ACGT", "IIII"]), _rawLineCount: 50000 };
  assert.match(core.validateParsed(result, "x.fq").warnings.join(" "), /4000 lines expected/);
});

test("checks: FASTQ sequence and quality of different lengths", () => {
  const result = { format: "fastq", columns: [], rows: [["r", 4, 40, "ACGT", "III"]] };
  assert.match(core.validateParsed(result, "x.fq").warnings.join(" "), /seq=4, qual=3/);
});

// ── Sequence statistics ─────────────────────────────────────────────────

test("k-mers: counts 4-mers and skips those with N", () => {
  const { counts, total } = core.countKmers(["ACGTNACGT"], 4);
  assert.deepStrictEqual(counts, { ACGT: 2 });
  assert.strictEqual(total, 2);
});

test("k-mers: several sequences, lowercase, empty and missing entries", () => {
  const { counts, total } = core.countKmers(["acgt", "", null, "ACGTA"], 4);
  assert.deepStrictEqual(counts, { ACGT: 2, CGTA: 1 });
  assert.strictEqual(total, 3);
  assert.strictEqual(core.countKmers([], 4).total, 0);
});

test("GC windows: 100% and 0% GC", () => {
  assert.ok(core.gcWindowPoints("GC".repeat(150), 100).every((p) => p.y === 100));
  assert.ok(core.gcWindowPoints("AT".repeat(150), 100).every((p) => p.y === 0));
});

test("GC windows: about 200 points along a long sequence", () => {
  const points = core.gcWindowPoints("ACGT".repeat(2500), 100);
  assert.ok(points.length > 150 && points.length <= 201, String(points.length));
  assert.strictEqual(points[0].x, 0);
  assert.strictEqual(points[0].y, 50);
});

test("GC windows: too short or missing sequences give none", () => {
  assert.deepStrictEqual(core.gcWindowPoints("ACGT".repeat(10), 100), []);
  assert.deepStrictEqual(core.gcWindowPoints(null, 100), []);
});

test("safeMin and safeMax: normal, empty and very large arrays", () => {
  assert.strictEqual(core.safeMin([3, -7, 5]), -7);
  assert.strictEqual(core.safeMax([3, -7, 5]), 5);
  assert.strictEqual(core.safeMin([]), 0);
  assert.strictEqual(core.safeMax([]), 0);
  const large = Array.from({ length: 200000 }, (_, i) => i);
  assert.strictEqual(core.safeMax(large), 199999);
});

// ── Fetching by accession and link ──────────────────────────────────────

test("accessions: commas, spaces and new lines", () => {
  assert.deepStrictEqual(core.parseAccessions("NM_000546, NP_000537\nP04637  Q9Y6K9"), ["NM_000546", "NP_000537", "P04637", "Q9Y6K9"]);
  assert.deepStrictEqual(core.parseAccessions("NM_000546"), ["NM_000546"]);
  assert.deepStrictEqual(core.parseAccessions("  "), []);
});

test("proxy: the link is sent whole and encoded, and a query is noticed", () => {
  const link = "https://bucket.example.org/reads.fq?X-Amz-Signature=abc&X-Amz-Expires=600";
  assert.strictEqual(core.proxyUrl(link), "https://api.allorigins.win/raw?url=" + encodeURIComponent(link));
  assert.strictEqual(core.linkCarriesQuery(link), true);
  assert.strictEqual(core.linkCarriesQuery("https://example.org/reads.fq"), false);
});

// ── VCF and BED statistics, against counts worked out by hand ──────────

test("vcfVariantStats — counts SNPs, indels and others; no-ALT and * are not variants", () => {
  const rec = (ref, alt) => ["chr1", 1, ".", ref, alt];
  const s = core.vcfVariantStats([
    rec("A", "G"),            // SNP, transition
    rec("C", "A"),            // SNP, transversion
    rec("A", "G,T"),          // SNP site: one transition, one transversion
    rec("c", "t"),            // lower case: SNP, transition
    rec("A", "."),            // reference-only (gVCF / all-sites)
    rec("G", "*"),            // only an upstream deletion's allele
    rec("A", "AT"),           // insertion
    rec("AT", "A"),           // deletion
    rec("A", "AT,G"),         // indel site; its A>G allele is a transition
    rec("AC", "GT"),          // MNP: other
    rec("N", "<DEL>"),        // symbolic structural variant: other
    rec("G", "G]17:198982]"), // breakend: other
  ]);
  assert.deepStrictEqual({ ...s }, { snps: 4, indels: 3, other: 3, refOnly: 2, ti: 4, tv: 2 });
});

test("bedCoveredBases — overlapping regions count their shared bases once", () => {
  const rows = [
    ["chr1", 150, 300], ["chr1", 100, 200], // overlap: 100-300
    ["chr1", 300, 400],                     // touching: 100-400 is 300 bp
    ["chr2", 0, 10], ["chr2", 20, 30],      // apart: 20 bp
    ["chr2", 50, 40],                       // end before start: skipped
  ];
  assert.strictEqual(core.bedCoveredBases(rows), 320);
  assert.strictEqual(core.bedCoveredBases([]), 0);
});

// ── Distinct values ─────────────────────────────────────────────────────

test("distinct values: long sequences count like any other value", () => {
  const n = core.distinctCounter(Infinity);
  ["A".repeat(150), "A".repeat(149) + "C", "A".repeat(150), 5, "5"].forEach(n.add);
  assert.strictEqual(n.result(), 3);
});

test("distinct values: a bound, said as one, when there are too many to keep", () => {
  const many = core.distinctCounter(Infinity);
  for (let i = 0; i < 10000; i++) many.add(i);
  assert.strictEqual(many.result(), 10000);
  many.add("one more");
  assert.strictEqual(many.result(), ">10,000");
  const long = core.distinctCounter(250);
  ["A", "C", "G"].forEach((b) => long.add(b.repeat(100)));
  long.add("T");
  assert.strictEqual(long.result(), "\u22653");
});
