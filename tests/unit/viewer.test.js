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

test("accessions: each goes to its database", () => {
  const db = (id) => core.checkAccession(id).db;
  for (const id of ["NM_000546", "nm_000546.6", "NC_012920.1", "NZ_CP012345.1", "U12345", "AF123456", "MN908947.3", "JAAAAA010000001"]) assert.strictEqual(db(id), "nucleotide", id);
  for (const id of ["NP_000537.3", "WP_000000001", "AAA12345.1", "1crn_A"]) assert.strictEqual(db(id), "protein", id);
  for (const id of ["P04637", "p04637-2", "Q9Y6K9", "A0A024R1R8"]) assert.strictEqual(db(id), "uniprot", id);
  assert.strictEqual(core.checkAccession("1crn_a").id, "1CRN_a"); // chains a and A differ
});

test("accessions: what names no sequence says what to do instead", () => {
  const says = { BRCA1: /For a gene/, rs121434568: /dbSNP/, SRR1234567: /SRA or ENA/, GSE12345: /GEO/, "GCF_000001405.40": /assembly/,
    ENST00000269305: /Ensembl/, 12345: /number/, "1CRN": /chain/, NM_12: /not an accession/, "foo?": /not an accession/, "https://x.org/a": /Load box/ };
  for (const [id, why] of Object.entries(says)) {
    assert.match(core.checkAccession(id).problem, why, id);
    assert.strictEqual(core.checkAccession(id).db, undefined, id);
  }
});

test("accessions: a list is taken once each, and refused whole when one is wrong", () => {
  assert.deepStrictEqual(core.checkAccessions("NM_000546; nm_000546 P04637").wanted.map((w) => w.id), ["NM_000546", "P04637"]);
  assert.match(core.checkAccessions("NM_000546 BRCA1").problem, /^BRCA1 is not an accession/);
  assert.match(core.checkAccessions(" , ").problem, /Enter an accession/);
  const many = (n) => Array.from({ length: n }, (_, i) => "NM_" + (100000 + i)).join(" ");
  assert.strictEqual(core.checkAccessions(many(50)).wanted.length, 50);
  assert.match(core.checkAccessions(many(51)).problem, /51 accessions; 50 at most/);
});

test("validateParsed — long sequences are no reason for a warning", () => {
  const few = (format) => { const r = { format, columns: ["id", "sequence"], rows: [["a", "ACGT"]], _rawLineCount: 500 }; core.validateParsed(r, "x"); return r.warnings; };
  assert.deepStrictEqual(few("fasta"), []);
  assert.deepStrictEqual(few("genbank"), []);
  assert.match(few("bed").join(" "), /Only 1 records parsed/);
});

test("the order of columns: moved ones, then those it does not name", () => {
  assert.deepEqual(core.columnOrder(null, 3), [0, 1, 2]);
  assert.deepEqual(core.columnOrder([2, 0, 2, 9, -1], 4), [2, 0, 1, 3]);
  assert.deepEqual(core.moveColumn([0, 1, 2, 3], 0, 2), [1, 2, 0, 3]);
  assert.deepEqual(core.moveColumn([0, 1, 2, 3], 3, 1), [0, 3, 1, 2]);
  assert.deepEqual(core.moveColumn([2, 0, 1], 1, 2), [1, 2, 0]);
});

test("recent files: the name decides, but a made-up name only with the same content", () => {
  const is = (a, b) => core.sameRecent({ size: 1, content: "x", ...a }, { size: 1, content: "x", ...b });
  assert.ok(is({ name: "a.vcf" }, { name: "a.vcf", size: 9, content: "edited" }));
  assert.ok(!is({ name: "a.vcf" }, { name: "b.vcf" }));
  for (const name of ["pasted.fasta", "merged_vcf_2files.vcf", "batch_3_sequences.fasta", "remote-file.txt", "shared-file.txt"]) {
    assert.ok(is({ name }, { name }), name);
    assert.ok(!is({ name }, { name, content: "y" }), name);
  }
});

test("links: good ones are completed and named", () => {
  const is = (text, url, name, secure = true) => assert.deepStrictEqual(core.checkLink(text, secure), { url, name });
  is(" example.org/a.vcf ", "https://example.org/a.vcf", "a.vcf");
  is("<https://example.org/a%20b.vcf.gz?x=1>", "https://example.org/a%20b.vcf.gz?x=1", "a b.vcf.gz");
  is("https://example.org/get?id=5", "https://example.org/get?id=5", "get");
  is("localhost:8000/a.bed", "http://localhost:8000/a.bed", "a.bed");
  is("http://example.org/a.bed", "http://example.org/a.bed", "a.bed", false);
  is("https://nas/a.bed", "https://nas/a.bed", "a.bed");
  is("https://github.com/o/r/blob/main/d/a.vcf", "https://raw.githubusercontent.com/o/r/main/d/a.vcf", "a.vcf");
});

test("links: others say what is wrong", () => {
  const says = { "": /Paste/, "http://example.org/a.vcf": /http:\/\/ links/, "ftp://ftp.example.org/a.gz": /ftp/, "C:\\data\\a.vcf": /on this computer/,
    "/home/me/a.vcf": /on this computer/, "s3://b/a.bam": /storage address/, NM_000546: /NCBI box/, hello: /not a link/, "nothing/a.vcf": /not the address/,
    "https://example.org/": /not to a file/, "https://u:p@example.org/a.vcf": /password/, "javascript:alert(1)": /Only http/, "data:text/plain,a": /Only http/,
    "a.org/a.vcf b.org/b.vcf": /One link/, "https://[::1": /not a link/ };
  for (const [link, why] of Object.entries(says)) {
    assert.match(core.checkLink(link, true).problem || "", why, link);
    assert.strictEqual(core.checkLink(link, true).url, undefined, link);
  }
});

test("links: a web page is told from a file", () => {
  assert.ok(core.isWebPage("\uFEFF\n<!DOCTYPE html><html>"));
  assert.ok(core.isWebPage("<html lang=en>"));
  assert.ok(!core.isWebPage(">seq\nACGT"));
  assert.ok(!core.isWebPage("<?xml version='1.0'?><a/>"));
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
    rec("CC", "CC"),          // ALT the same as REF: no variant (bcftools' stats.counts.vcf)
    rec("C", "C,T"),          // C>C is no allele; C>T a transition
  ]);
  assert.deepStrictEqual({ ...s }, { snps: 5, indels: 3, other: 3, refOnly: 3, ti: 5, tv: 2 });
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

// ── The BioLang console's table ─────────────────────────────────────────

test("console table: a GFF '.' score is nil, not code", () => {
  const code = core.bioLangTable("data", ["seqid", "score", "start"], ["str", "num", "num"],
    [["chr1", ".", "100"], ["chr2", "2.5", ""], ["chr3", "1e-7", "x"]], 10);
  assert.strictEqual(code,
    'let data = table({\n  "seqid": ["chr1", "chr2", "chr3"],\n  "score": [nil, 2.5, 1e-7],\n  "start": [100, nil, nil]\n})\n');
});

test("console table: text is kept whole and escaped, names too", () => {
  const long = "A".repeat(300) + '\\"';
  const code = core.bioLangTable("data", ['na"me'], ["str"], [[long], ["a\nb\r\tc\u0001"], [undefined]], 10);
  assert.ok(code.includes('"na\\"me": ['));
  assert.ok(code.includes('"' + "A".repeat(300) + '\\\\\\""'), code.slice(0, 80));
  assert.ok(code.includes('"a\\nb\\r\\tc\\u{1}"'));
  assert.ok(code.includes(", nil]"));
});

test("console table: only the first maxRows rows", () => {
  const code = core.bioLangTable("t", ["n"], ["num"], [[1], [2], [3]], 2);
  assert.ok(code.includes('"n": [1, 2]'));
});
