// The data dictionary (metrics.js aboutColumn): chosen by a table's columns.
const { test } = require("node:test");
const assert = require("node:assert");
const M = require("../../src/metrics.js");

test("columns are described by the format their table has", () => {
  const vcf = ["CHROM", "POS", "ID", "REF", "ALT", "QUAL", "FILTER", "INFO"];
  assert.match(M.aboutColumn(vcf, "POS"), /counted from 1/);
  const bed = ["chrom", "start", "end", "name"];
  assert.match(M.aboutColumn(bed, "start"), /counted from 0/);
  const gff = ["seqid", "source", "type", "start", "end", "score", "strand", "phase", "attributes"];
  assert.match(M.aboutColumn(gff, "start"), /counted from 1/);
  assert.match(M.aboutColumn(gff, "phase"), /codon/);
  const sam = ["QNAME", "FLAG", "RNAME", "POS", "MAPQ", "CIGAR"];
  assert.match(M.aboutColumn(sam, "FLAG"), /1024 duplicate/);
  assert.match(M.aboutColumn(sam, "POS"), /Leftmost/);
  assert.match(M.aboutColumn(["qseqid", "sseqid", "evalue"], "evalue"), /smaller is better/);
  assert.equal(M.aboutColumn(["a", "b"], "a"), null);
  assert.equal(M.aboutColumn(vcf, "NOT_A_COLUMN"), null);
});
