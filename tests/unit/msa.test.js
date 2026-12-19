// Multiple sequence alignments (src/msa.js). Files from Biopython's tests
// and Pfam are checked against Biopython in scripts/check-msa.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Msa = require("../../src/msa.js");

const CLUSTAL = `CLUSTAL W (1.83) multiple sequence alignment


seq1      MKV-LAG 6
seq2      MKI-LAG 6
seq3      MKVQLSG 7
          **: *.*

seq1      DE
seq2      DE
seq3      DK
          *:
`;

test("Clustal: blocks joined, residue counts dropped, the conservation line kept under its columns", () => {
  const a = Msa.parse(CLUSTAL);
  assert.equal(a.kind, "clustal");
  assert.deepEqual(a.names, ["seq1", "seq2", "seq3"]);
  assert.deepEqual(a.seqs, ["MKV-LAGDE", "MKI-LAGDE", "MKVQLSGDK"]);
  assert.equal(a.marks, "**: *.**:");
  assert.equal(a.alphabet, "protein");
  // BioPeek's marks: V/I/V are in MILV (strong); A/A/S in STA (strong) — Clustal wrote "." there, and
  // the check below is that BioPeek's are worked out, not copied
  const s = Msa.summary(a);
  assert.equal(s.marks, "**: *:**:");
  assert.equal(s.consensus, "MKV-LAGDE".replace("-", "Q"));
});

test("Stockholm: sequences over blocks, #=GF, #=GS, #=GR and #=GC lines, and a wrong #=GF SQ said", () => {
  const a = Msa.parse(`# STOCKHOLM 1.0
#=GF ID   TEST
#=GF DE   A test
#=GF SQ   3
#=GS s1/1-5 AC P00001
s1/1-5     AC.GU
#=GR s1/1-5 SS <<.>>
s2/1-4     AC-G.
#=GC SS_cons <<.>>

s1/1-5     AA
s2/1-4     A-
#=GC SS_cons ..
//
`);
  assert.equal(a.kind, "stockholm");
  assert.deepEqual(a.seqs, ["AC.GUAA", "AC-G.A-"]);
  assert.equal(a.gc.SS_cons, "<<.>>..");
  assert.equal(a.gr["s1/1-5"].SS, "<<.>>");
  assert.deepEqual(a.gs["s1/1-5"].AC, ["P00001"]);
  assert.deepEqual(a.gf.ID, ["TEST"]);
  assert.equal(a.alphabet, "nucleotide");
  assert.match(a.warnings.join(" "), /says \(#=GF SQ\) it has 3 sequences; it has 2/);
  const t = Msa.table(a);
  assert.equal(t.stats["Stockholm ID"], "TEST");
  assert.deepEqual(t.rows[1].slice(0, 3), ["s2/1-4", 4, 3]);
});

test("information content: Schneider's small-sample correction, gaps left out", () => {
  // A column of four A: log2(4) - (0 + 3 / (2 ln2 * 4))
  assert.ok(Math.abs(Msa.bits({ A: 4 }, 4, 4) - (2 - 3 / (8 * Math.LN2))) < 1e-12);
  // An even column carries nothing
  assert.equal(Msa.bits({ A: 1, C: 1, G: 1, T: 1 }, 4, 4), 0);
  const cols = Msa.columns(Msa.fromFasta(["a", "b", "c"], ["A-", "AC", "AC"]));
  assert.equal(cols[1].gaps, 1);
  assert.ok(Math.abs(cols[1].bits - Msa.bits({ C: 2 }, 2, 4)) < 1e-12);
  assert.equal(cols[0].mark, "*");
  assert.equal(cols[1].mark, " ");
});

test("pairwise identity counts columns where both have a residue; aligned FASTA needs gaps and one length", () => {
  assert.equal(Msa.pairIdentity("AC-GT", "ACTGA", true), 3 / 4);
  assert.equal(Msa.pairIdentity("ACGU", "acgt", true), 1);
  assert.equal(Msa.pairIdentity("--", "AC", true), null);
  assert.equal(Msa.looksAligned(["AC-G", "ACTG"]), true);
  assert.equal(Msa.looksAligned(["ACG", "ACTG"]), false);
  assert.equal(Msa.looksAligned(["ACTG", "ACTG"]), false);
  assert.equal(Msa.looksAligned(["AC-G"]), false);
});

test("Clustal's strong and weak groups, as its documentation lists them", () => {
  const col = (res) => Msa.columns(Msa.fromFasta(res.map((_, i) => "s" + i), res))[0].mark;
  assert.equal(col(["S", "T", "A"]), ":");
  assert.equal(col(["F", "Y", "W"]), ":");
  assert.equal(col(["S", "G", "N", "D"]), ".");
  assert.equal(col(["W", "D"]), " ");
  assert.equal(col(["S", "-"]), " ");
});

test("many sequences of other lengths are padded to the longest, without Math.max.apply's stack limit", () => {
  const n = 200000, names = [], seqs = [];
  for (let i = 0; i < n; i++) { names.push("s" + i); seqs.push(i === 12345 ? "ACGTACGT" : "AC-T"); }
  const a = Msa.fromFasta(names, seqs);
  assert.equal(a.width, 8);
  assert.equal(a.seqs[0], "AC-T----");
});

test("Stockholm tags and names like built-ins (constructor, __proto__, toString) are kept as text", () => {
  const a = Msa.parse(`# STOCKHOLM 1.0
#=GF constructor first
#=GF toString second
#=GS __proto__ AC P1
#=GS s1 constructor x
#=GR toString SS <<>>
#=GC __proto__ ..xx
s1 ACGT
toString AC-T
//
`);
  assert.deepEqual(a.gf.constructor, ["first"]);
  assert.deepEqual(a.gf.toString, ["second"]);
  assert.deepEqual(a.gs.__proto__.AC, ["P1"]);
  assert.deepEqual(a.gs.s1.constructor, ["x"]);
  assert.equal(a.gr.toString.SS, "<<>>");
  assert.equal(a.gc.__proto__, "..xx");
  assert.deepEqual(Object.keys(a.gc), ["__proto__"]);
});

test("residues in a saved logo are written as XML text", () => {
  assert.equal(Msa.xmlText("A"), "A");
  assert.equal(Msa.xmlText("<"), "&lt;");
  assert.equal(Msa.xmlText("&"), "&amp;");
  assert.equal(Msa.xmlText("\x01"), "\ufffd");
});
