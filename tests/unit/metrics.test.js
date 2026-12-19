// What each figure means (src/metrics.js): every figure the Stats view shows
// has a definition, and every check it names is a known one.
// Run with: node --test tests/unit/metrics.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const metrics = require("../../src/metrics.js");

// The cards each reader gives (viewer.js, viewer-core.js, structure.js)
const CARDS = {
  fasta: ["Sequences", "Total bp", "Avg length", "Min length", "Max length", "N50", "GC %", "Total residues", "Type", "Top residues"],
  fastq: ["Reads", "Total bp", "Avg length", "Min length", "Max length", "Mean quality", "Q30 bases", "Q30+ reads"],
  vcf: ["Variants", "SNPs", "Indels", "Other", "Ti/Tv ratio", "No-variant records", "Meta lines", "Samples"],
  sam: ["Alignments", "Mapped", "Unmapped", "Paired", "Map rate", "Header lines"],
  bam: ["Alignments", "Mapped", "Unmapped", "Paired", "Map rate", "Header lines"],
  bed: ["Regions", "Total bp covered", "Avg region size", "Chromosomes", "Intervals", "Mean value", "Min value", "Max value", "Peaks", "Median width", "Mean signal", "q < 0.05"],
  gff: ["Features", "Chromosomes", "gene", "exon", "CDS"],
  genbank: ["Records", "Total length", "Features", "Genes", "CDS", "GC %", "Topology", "Organism"],
  csv: ["Rows", "Columns", "Comment lines", "length (mean)"],
  abi: ["Bases", "Mean quality", "Q20 bases", "Q30 bases", "Trimmed length", "Trimmed from", "Trace points", "Channels", "Sample", "Run started"],
  structure: ["Entry", "Models", "Atoms", "Atom records (all models)", "Chains", "Amino acids", "Nucleotides", "Ligands and ions", "Waters", "Method", "Resolution"],
};

test("every figure the Stats view shows says what it is and how it is worked out", () => {
  for (const [format, keys] of Object.entries(CARDS)) {
    for (const key of keys) {
      const a = metrics.about(format, key);
      assert.ok(a, `${format} ${key} has no definition`);
      assert.ok(a.what.length > 10 && a.how.length > 5, `${format} ${key}`);
      for (const c of a.checked) assert.ok(Object.values(metrics.sources).includes(c), `${format} ${key}: ${c} is not a known check`);
    }
  }
  assert.equal(metrics.about("fasta", "No such figure"), null);
});

test("charts are found by their title, whatever scope the title ends with", () => {
  assert.equal(metrics.aboutChart("Per-Base Quality (first 10,000 records)").key, "Per-Base Quality");
  assert.deepEqual(metrics.aboutChart("Per-Base Quality (whole file)").checked, ["FastQC 0.13"]);
  assert.equal(metrics.aboutChart("Something else"), null);
});

test("a figure counted per record says how tools that count alleles differ", () => {
  assert.match(metrics.about("vcf", "Variants").note, /each ALT allele/);
  assert.match(metrics.about("fasta", "GC %").note, /gc_pct/);
});
