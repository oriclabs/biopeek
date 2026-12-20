// The view layer and VCF sample decoding in src/viewer-core.js.
// Run with: node --test tests/unit/view.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

// ── VCF samples ─────────────────────────────────────────────────────────

test("GT: 0/1 is het with the real alleles", () => {
  assert.strictEqual(core.decodeGenotype("0/1", "A", "G").text, "het, A/G");
});

test("GT: phased and two ALT alleles", () => {
  assert.strictEqual(core.decodeGenotype("1|2", "C", "T,G").text, "het, two ALT alleles, T|G (phased)");
});

test("GT: hom ref, hom alt, haploid and missing", () => {
  assert.strictEqual(core.decodeGenotype("0/0", "T", "C").text, "hom ref, T/T");
  assert.strictEqual(core.decodeGenotype("1/1", "A", "G").text, "hom alt, G/G");
  assert.strictEqual(core.decodeGenotype("1", "A", "G").text, "haploid alt, G");
  assert.strictEqual(core.decodeGenotype("./.", "A", "G").text, "missing");
  assert.strictEqual(core.decodeGenotype("0/.", "A", "G").text, "partly missing, A/.");
});

test("GT: an allele beyond REF and ALT is named, not guessed", () => {
  assert.match(core.decodeGenotype("0/3", "A", "G").text, /allele not in REF\/ALT/);
});

test("a sample may drop trailing FORMAT keys; they read as missing", () => {
  assert.deepStrictEqual(core.vcfSampleFields("GT:AD:DP:GQ", "0/1:3,2"), { GT: "0/1", AD: "3,2", DP: ".", GQ: "." });
});

test("the summary labels AD's depths with their alleles", () => {
  const cols = ["CHROM", "POS", "ID", "REF", "ALT", "QUAL", "FILTER", "INFO", "FORMAT", "S1"];
  const s = core.vcfSampleSummary(["1", 5, ".", "C", "T,G", ".", "PASS", ".", "GT:AD:DP:GQ", "1|2:2,9,11:22:60"], cols, 9);
  assert.strictEqual(s.GT, "1|2 (het, two ALT alleles, T|G (phased))");
  assert.strictEqual(s.AD, "C 2, T 9, G 11");
  assert.strictEqual(s.DP, "22");
  assert.strictEqual(s.GQ, "60");
  const none = core.vcfSampleSummary(["1", 5, ".", "T", "C", ".", "PASS", ".", "GT:DP", "0/0:12"], cols, 9);
  assert.strictEqual(none.GQ, "not given");
  assert.strictEqual(none.AD, "not given");
});

// ── The view ────────────────────────────────────────────────────────────

const wrap = (rows) => rows.map((row, idx) => ({ row, idx }));

test("text sorts by character code, numbers by value", () => {
  const rows = wrap([["b", 10], ["B", 9], ["a", 100]]);
  const byText = core.sortView({ sort: [{ col: 0, asc: true }] }, rows).map((r) => r.row[0]);
  assert.deepStrictEqual(byText, ["B", "a", "b"]);
  const byNum = core.sortView({ sort: [{ col: 1, asc: true }] }, rows).map((r) => r.row[1]);
  assert.deepStrictEqual(byNum, [9, 10, 100]);
});

test("equal keys keep the file's order, also descending", () => {
  const rows = wrap([["x", 1], ["y", 2], ["x", 3]]);
  const out = core.sortView({ sort: [{ col: 0, asc: false }] }, rows).map((r) => r.idx);
  assert.deepStrictEqual(out, [1, 0, 2]);
});

test("six allowed values filter, and a region keeps overlapping records", () => {
  const rows = wrap([
    ["chr1", 100, ".", "A", "G", 50, "PASS", "."],
    ["chr1", 300, ".", "ACGT", "A", 50, "q10", "."],
    ["chr1", 500, ".", "A", "G", 50, "PASS", "."],
    ["chr1", 900, ".", "A", "G", 50, "LowQual", "."]
  ]);
  const view = {
    format: "vcf", filters: [{ col: 6, values: ["PASS", "q10", "a", "b", "c", "d"] }],
    region: { col: 0, name: "chr1", start: 302, end: 600 }
  };
  // POS 300 with REF ACGT spans 300-303, so it overlaps 302.
  assert.deepStrictEqual(core.filterView(view, rows).map((r) => r.idx), [1, 2]);
});

// ── The BioLang it copies ───────────────────────────────────────────────

const VCF = {
  format: "vcf", file: "sample.vcf",
  columns: ["CHROM", "POS", "ID", "REF", "ALT", "QUAL", "FILTER", "INFO"],
  colTypes: ["str", "num", "str", "seq", "seq", "num", "str", "str"]
};

test("every allowed value is written, however many", () => {
  const { code, notes } = core.bioLangFromView({ ...VCF, filters: [{ col: 6, values: ["PASS", "q10", "a", "b", "c", "d"] }] });
  assert.match(code, /\["PASS", "q10", "a", "b", "c", "d"\] \|> contains\(r\.filter\)/);
  assert.deepStrictEqual(notes, []);
});

test("numbers are matched as numbers, text as text", () => {
  const { code } = core.bioLangFromView({ ...VCF, filters: [{ col: 5, values: ["50", "."] }] });
  assert.match(code, /\[50\] \|> contains\(if r\.qual == nil \{ "\." \} else \{ r\.qual \}\) or \["\."\] \|> contains/);
});

test("the region and the sort are written; text is not subtracted", () => {
  const { code } = core.bioLangFromView({
    ...VCF, region: { col: 0, name: "chr1", start: 10, end: 20 },
    sort: [{ col: 4, asc: false }, { col: 1, asc: true }]
  });
  assert.match(code, /filter\(\|r\| r\.pos <= 20 and/);
  assert.match(code, /sort_by\(\|a, b\| if order\(b\.alt, a\.alt\) != 0 \{ order\(b\.alt, a\.alt\) \} else \{ order\(a\.pos, b\.pos\) \}\)/);
  assert.doesNotMatch(code, /a\.\w+ - b\./);
});

test("what BioLang cannot express is named, not left out", () => {
  const { code, notes } = core.bioLangFromView({ ...VCF, sort: [{ col: 7, asc: true }], bookmarks: new Set([1]) });
  assert.strictEqual(notes.length, 2);
  assert.match(code, /# Not reproduced: the sort uses the column INFO/);
  assert.match(code, /# Not reproduced: only starred records are shown/);
});

test("quotes and odd column names are written safely", () => {
  const { code } = core.bioLangFromView({
    format: "csv", file: 'my "data".csv', columns: ["gene name", "type"], colTypes: ["str", "str"],
    filters: [{ col: 0, values: ['a"b'] }], sort: [{ col: 1, asc: true }]
  });
  assert.match(code, /read_csv\("my \\"data\\"\.csv"\)/);
  assert.match(code, /\["a\\"b"\] \|> contains\(if r\["gene name"\] == nil/);
  assert.match(code, /order\(if a\["type"\] == nil/);
});

// ── Genome browser links ────────────────────────────────────────────────

test("assembly names map to one assembly, or none when they disagree", () => {
  assert.strictEqual(core.assemblyFromName("GRCh38.p14").key, "hg38");
  assert.strictEqual(core.assemblyFromName("hs37d5").key, "hg19");
  assert.strictEqual(core.assemblyFromName("GRCm38").key, "mm10");
  assert.strictEqual(core.assemblyFromName("/refs/Homo_sapiens/hg19.fa.gz").key, "hg19");
  assert.strictEqual(core.assemblyFromName("GRCh38, hg38").key, "hg38");
  assert.strictEqual(core.assemblyFromName("GRCh38, GRCh37"), null);
  assert.strictEqual(core.assemblyFromName("my_assembly"), null);
  assert.strictEqual(core.assemblyFromName(""), null);
});

test("a BED interval's 0-based start becomes 1-based in the link", () => {
  const span = core.rowSpan("bed", ["chr1", 1000, 5000]);
  assert.deepStrictEqual(span, { name: "chr1", start: 1001, end: 5000 });
  assert.strictEqual(core.genomeLink("ucsc", "hg19", span).url,
    "https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=chr1%3A1001-5000");
});

test("a VCF record covers its REF; UCSC gets chr names, Ensembl drops them", () => {
  const span = core.rowSpan("vcf", ["1", 200, ".", "ACG", "A"]);
  assert.strictEqual(core.genomeLink("ucsc", "hg38", span).url,
    "https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chr1%3A200-202");
  assert.strictEqual(core.genomeLink("ensembl", "hg38", span).url,
    "https://www.ensembl.org/Homo_sapiens/Location/View?r=1%3A200-202");
  assert.strictEqual(core.genomeLink("ensembl", "hg38", { name: "chrM", start: 5, end: 5 }).url,
    "https://www.ensembl.org/Homo_sapiens/Location/View?r=MT%3A5-5");
  assert.strictEqual(core.genomeLink("ucsc", "hg38", { name: "MT", start: 5, end: 5 }).url,
    "https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=chrM%3A5-5");
});

test("each assembly goes to its own Ensembl site and species", () => {
  const at = { name: "chr2", start: 10, end: 20 };
  assert.match(core.genomeLink("ensembl", "hg19", at).url, /^https:\/\/grch37\.ensembl\.org\/Homo_sapiens\//);
  assert.match(core.genomeLink("ensembl", "mm39", at).url, /^https:\/\/www\.ensembl\.org\/Mus_musculus\//);
  assert.match(core.genomeLink("ensembl", "mm10", at).url, /^https:\/\/nov2020\.archive\.ensembl\.org\/Mus_musculus\//);
  assert.match(core.genomeLink("ucsc", "mm10", at).url, /db=mm10&/);
});

test("no link rather than a wrong one", () => {
  const at = { name: "chr1", start: 1, end: 2 };
  assert.strictEqual(core.genomeLink("ensembl", "hs1", at).url, null);
  assert.strictEqual(core.genomeLink("ucsc", null, at).url, null);
  assert.strictEqual(core.genomeLink("ucsc", "hg38", null).url, null);
});

// ── Reading in pieces ───────────────────────────────────────────────────

test("a preview ends at the last whole line, or whole FASTQ record", () => {
  assert.strictEqual(core.wholeRecordsEnd("a\nb\nc", "vcf"), 4);
  const fq = "@r1\nACGT\n+\nIIII\n@r2\nAC";
  assert.strictEqual(core.wholeRecordsEnd(fq, "fastq"), "@r1\nACGT\n+\nIIII\n".length);
  assert.strictEqual(core.wholeRecordsEnd("@r1\nACGT\n+\n", "fastq"), 0);
});

test("records are counted the same however the text is cut", () => {
  const vcf = "##fileformat=VCFv4.2\n#CHROM\tPOS\n" + Array.from({ length: 50 }, (_, i) => "chr1\t" + i + "\n").join("");
  for (const size of [1, 7, 64, 1000]) {
    const c = core.recordCounter("vcf");
    for (let i = 0; i < vcf.length; i += size) c.add(vcf.slice(i, i + size));
    assert.strictEqual(c.end(), 50, "pieces of " + size);
  }
  const fq = Array.from({ length: 9 }, (_, i) => "@r" + i + "\nACGT\n+\n@III\n").join("");
  const c = core.recordCounter("fastq");
  for (let i = 0; i < fq.length; i += 5) c.add(fq.slice(i, i + 5));
  assert.strictEqual(c.end(), 9, "a quality line starting with @ is not a record");
  const bed = core.recordCounter("bed");
  bed.add("track name=x\nbrowser position chr1:1-10\nchr1\t0\t5\r\nchr1\t5\t9");
  assert.strictEqual(bed.end(), 2);
});

test("a sort on a column named r keeps the column's name", () => {
  const view = { format: "csv", columns: ["r", "gene r"], colTypes: ["num", "str"], rows: [], sort: [{ col: 0, asc: true }, { col: 1, asc: false }] };
  const { code } = core.bioLangFromView(view);
  assert.match(code, /order\(if a\.r == nil \{ "" \} else \{ a\.r \}, if b\.r == nil/);
  assert.match(code, /b\["gene r"\]/);
  assert.doesNotMatch(code, /a\.a\b|b\.b\b|gene b/);
});

test("a filter on a text column matches numbers as text", () => {
  const view = { format: "csv", columns: ["gene", "count"], colTypes: ["str", "num"], rows: [], filters: [{ col: 0, values: ["12", "BRCA1"] }, { col: 1, values: ["12"] }] };
  const { code } = core.bioLangFromView(view);
  assert.match(code, /\["12", "BRCA1"\] \|> contains/);
  assert.match(code, /\[12\] \|> contains/);
});

test("repeated column names are made different, as R's make.unique", () => {
  assert.deepStrictEqual(core.uniqueNames(["b", "b.1", "b", "a", "b"]), ["b", "b.1", "b.2", "a", "b.3"]);
  const code = core.bioLangTable("data", ["x", "x"], ["num", "num"], [[1, 2]], 1);
  assert.match(code, /"x": \[1\]/);
  assert.match(code, /"x\.1": \[2\]/);
});

test("firstRowIsData: a first row of values is data, a header of names or years is not", () => {
  const rows = [[4.9, 3.0, "Iris-setosa"], [7.0, 3.2, "Iris-versicolor"], [6.3, 3.6, "Iris-virginica"]];
  const types = ["num", "num", "str"];
  assert.strictEqual(core.firstRowIsData(["5.1", "3.5", "Iris-setosa"], rows, types), true);
  assert.strictEqual(core.firstRowIsData(["sepal_length", "sepal_width", "class"], rows, types), false);
  // years as column names over percentages: outside the values, a header
  assert.strictEqual(core.firstRowIsData(["2019", "2020", "gene"], [[12.5, 40], [80, 3.2]], types), false);
  // no number columns: nothing to tell by, the first row stays the header
  assert.strictEqual(core.firstRowIsData(["a", "b"], [["x", "y"]], ["str", "str"]), false);
});
