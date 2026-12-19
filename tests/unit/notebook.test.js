// core.notebookFromView: a .bln that BioLang 1.9 and the version 1 rules
// both read (key: value front matter, plain ```bl cells).
const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

const view = {
  format: "csv", file: "genes: test.csv", columns: ["gene", "chrom", "score"], colTypes: ["str", "str", "num"],
  filters: [{ col: 1, values: ["chr1"] }], region: null, search: { term: "", regex: false }, motif: "", sort: [{ col: 2, asc: false }], hidden: []
};
const info = { sha256: "a".repeat(64), bytes: 2048, size: "2.0 KB", version: "1.5.0", made: "2026-12-20T10:00:00.000Z", shown: 3, total: 10, figures: [["Rows", "10", "Data rows | all"]], groupCol: 1 };

test("a notebook for a filtered, sorted CSV", () => {
  const nb = core.notebookFromView(view, info);
  const [, front] = nb.split(/^---$/m);
  assert.deepStrictEqual(front.trim().split("\n"), ["bln: 1", 'title: "genes: test.csv, as BioPeek showed it"', "date: 2026-12-20", 'biolang: ">=1.9"']);
  assert.match(nb, /\(2\.0 KB, 2,048 bytes, SHA-256 `a{64}`\) on 2026-12-20 10:00:00 UTC/);
  assert.match(nb, /The table showed 3 of 10 records, with its filters, search and order\. This cell gives the same ones/);
  assert.match(nb, /\| Rows \| 10 \| Data rows \\\| all \|/);
  const cells = nb.match(/^```bl\n[\s\S]*?\n```$/gm);
  assert.ok(cells.every((c) => !/\{/.test(c.split("\n")[0])), "no attributes on the fence");
  assert.match(cells[0], /\|> filter\(/);
  assert.match(cells[0], /\|> sort_by\(/);
  assert.ok(cells.some((c) => /# Summary of score\ndata \|> map\(\|r\| number\(r\.score\)\)/.test(c)));
  assert.ok(cells.some((c) => /# Records by chrom\n/.test(c)));
});

test("no notebook for a format BioLang does not read; no GC for proteins; a partial read says so", () => {
  assert.strictEqual(core.notebookFromView(Object.assign({}, view, { format: "genbank" }), info), null);
  const fasta = Object.assign({}, view, { format: "fasta", columns: ["id", "description", "length", "sequence"], colTypes: ["str", "str", "num", "seq"], filters: [], sort: [] });
  assert.match(core.notebookFromView(fasta, Object.assign({}, info, { shown: 10 })), /# Summary of GC %/);
  const prot = core.notebookFromView(fasta, Object.assign({}, info, { shown: 10, protein: true, partial: true, warnings: ["2 lines were skipped"] }));
  assert.doesNotMatch(prot, /GC %/);
  assert.match(prot, /BioPeek read the first 10 records of the file .* This cell reads the whole file\./);
  assert.match(prot, /BioPeek warned about this file[^\n]*\n\n- 2 lines were skipped/);
});
