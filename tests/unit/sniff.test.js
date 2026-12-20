// Format sniffing on small files written for each case (tests/fixtures/sniff).
// Run with: node --test tests/unit/sniff.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../../src/viewer-core.js");

const DIR = path.join(__dirname, "..", "fixtures", "sniff");
// Read as LF whatever git did on checkout; CRLF cases add the \r themselves
const text = (name) => fs.readFileSync(path.join(DIR, name), "utf8").replace(/\r/g, "");
const crlf = (s) => s.replace(/\n/g, "\r\n");

test("SAM: a data line is SAM only when FLAG, POS, MAPQ and CIGAR are SAM's", () => {
  assert.strictEqual(core.detectFormat("reads.out", text("reads.txt")), "sam");
  assert.strictEqual(core.detectFormat("reads.out", crlf(text("reads.txt"))), "sam");
  assert.strictEqual(core.detectFormat("x.out", text("not-sam.txt")), "tsv");
  // parseInt read MAPQ "12.5" as 12; a wide numeric table is not SAM
  assert.strictEqual(core.detectFormat("hits.out", text("wide-table.txt")), "tsv");
  const big = text("reads.txt").replace("\t0\tchr1", "\t70000\tchr1");
  assert.notStrictEqual(core.detectFormat("x.out", big), "sam");
  const mapq = text("reads.txt").replace("\t60\t8M", "\t256\t8M");
  assert.notStrictEqual(core.detectFormat("x.out", mapq), "sam");
});

test("a file named .tsv or .csv stays a table unless its own header says otherwise", () => {
  assert.strictEqual(core.detectFormat("hits.tsv", text("wide-table.tsv")), "tsv");
  assert.strictEqual(core.detectFormat("reads.tsv", text("reads.txt")), "tsv");
  assert.strictEqual(core.detectFormat("features.tsv", text("features.txt")), "tsv");
  assert.strictEqual(core.detectFormat("regions.tsv", text("regions.txt")), "tsv");
  // A header is the file's own word
  assert.strictEqual(core.detectFormat("calls.tsv", "##fileformat=VCFv4.2\n#CHROM\tPOS\n"), "vcf");
});

test("GFF needs a strand and a phase as GFF writes them", () => {
  assert.strictEqual(core.detectFormat("f.out", text("features.txt")), "gff");
  assert.strictEqual(core.detectFormat("f.out", crlf(text("features.txt"))), "gff");
  assert.notStrictEqual(core.detectFormat("f.out", text("nine-col.txt")), "gff");
});

test("BED needs whole-number start and end, with start no greater than end", () => {
  assert.strictEqual(core.detectFormat("r.out", text("regions.txt")), "bed");
  assert.strictEqual(core.detectFormat("r.out", crlf(text("regions.txt"))), "bed");
  assert.notStrictEqual(core.detectFormat("r.out", text("backwards.txt")), "bed");
});

test("FASTQ: the + line may repeat the name, and lines may end in CRLF", () => {
  assert.strictEqual(core.detectFormat("reads.out", text("plus-name.txt")), "fastq");
  assert.strictEqual(core.detectFormat("reads.out", crlf(text("plus-name.txt"))), "fastq");
  const plain = "@r1\nACGT\n+\nIIII\n";
  assert.strictEqual(core.detectFormat("reads.out", crlf(plain)), "fastq");
});

test(".gz and .bgz are both stripped before the extension is read", () => {
  assert.strictEqual(core.detectFormatFromName("calls.vcf.gz"), "vcf");
  assert.strictEqual(core.detectFormatFromName("calls.vcf.bgz"), "vcf");
  assert.strictEqual(core.detectFormatFromName("calls.VCF.BGZ"), "vcf");
  assert.strictEqual(core.detectFormatFromName("reads.fq.gz"), "fastq");
  assert.strictEqual(core.detectFormat("calls.vcf.bgz", ""), "vcf");
});

test("two columns make a table when at least two lines agree; one comma in prose does not", () => {
  assert.strictEqual(core.detectFormat("de.out", text("two-col.txt")), "csv");
  assert.strictEqual(core.detectFormat("de.out", text("two-col-tab.txt")), "tsv");
  assert.strictEqual(core.detectFormat("de.out", crlf(text("two-col.txt"))), "csv");
  assert.notStrictEqual(core.detectFormat("notes.out", text("prose.txt")), "csv");
  assert.notStrictEqual(core.detectFormat("one.out", "gene,log2fc\n"), "csv");
});

test("a table's comment preamble is passed over; a #header is not", () => {
  const withNotes = "# Sample tabular data\n# expression values\n\nGene_ID\tS1\tS2\nG1\t1\t2\nG2\t3\t4\n";
  assert.strictEqual(core.tablePreamble(withNotes), "# Sample tabular data\n# expression values\n\n".length);
  assert.strictEqual(core.detectFormat("sample.tsv", withNotes), "tsv");
  const hashHeader = "#tax_id\tGeneID\tSymbol\n9606\t1\tA1BG\n";
  assert.strictEqual(core.tablePreamble(hashHeader), 0);
  assert.strictEqual(core.detectFormat("x.dat", "\uFEFFgene,a,b\nx,1,2\n"), "csv");
});
