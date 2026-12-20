// Newick and Nexus trees (src/tree.js). Real trees are checked against
// Biopython's Bio.Phylo in scripts/check-tree.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Tree = require("../../src/tree.js");

test("Newick: lengths, support values, quoted names (with ; inside), comments, and lines wrapped inside a name", () => {
  const f = Tree.parse("((A:1,B:2)95:0.5,'C; d''s':3[&comment],(D,Gink\ngo)'100.0:g__X':1);");
  const t = f.trees[0], s = Tree.summary(t);
  assert.deepEqual(t.tips.map((n) => n.name), ["A", "B", "C; d's", "D", "Ginkgo"]);
  assert.equal(s.tips, 5);
  assert.equal(s.inner, 3);
  assert.deepEqual(s.support, [95]);
  assert.equal(t.nodes.find((n) => n.name === "100.0:g__X").support, undefined);
  assert.equal(s.total, 1 + 2 + 0.5 + 3 + 1);
  assert.equal(s.maxDepth, 3);
  assert.equal(s.minDepth, 1);
  assert.equal(s.rootChildren, 3);
  assert.equal(s.bifurcating, false);
  assert.equal(Tree.newick(t), "((A:1,B:2)95:0.5,'C; d''s':3,(D,Ginkgo)'100.0:g__X':1);");
});

test("Nexus: the TREES block, its TRANSLATE table, [&R], and brackets inside quoted names", () => {
  const f = Tree.parse(`#NEXUS
begin taxa; dimensions ntax=3; end;
begin trees;
  translate 1 'one [a] name', 2 two, 3 three;
  tree first = [&R] ((1:1,2:1):1,3:2);
  tree * second = (1,(2,3));
end;`);
  assert.equal(f.kind, "nexus");
  assert.deepEqual(f.trees.map((t) => t.name), ["first", "second"]);
  assert.deepEqual(f.trees[0].tips.map((n) => n.name), ["one [a] name", "two", "three"]);
  assert.equal(Tree.summary(f.trees[0]).meanDepth, 2);
  const t = Tree.table(f);
  assert.equal(t.rows.length, 5);
  assert.match(t.stats["Trees in the file"], /^2 \(the table and figures are of the first, first\)/);
});

test("a tree cut short is read as far as it goes, and said", () => {
  const f = Tree.parse("((A,B),(C,D");
  assert.equal(Tree.summary(f.trees[0]).tips, 4);
  assert.match(Tree.table(f).warnings[0], /may be cut short/);
});

test("only text that is a tree is taken for one", () => {
  assert.equal(Tree.kindOf("(A,B);\n"), "newick");
  assert.equal(Tree.kindOf("#NEXUS\nbegin data; end;"), null);
  assert.equal(Tree.kindOf("(not a tree"), null);
});

test("a tree with more tips than Math.max.apply can take (GTDB has hundreds of thousands)", () => {
  const n = 200000, tips = [];
  for (let i = 0; i < n; i++) tips.push("t" + i + ":" + (1 + (i % 7)));
  const s = Tree.summary(Tree.parse("(" + tips.join(",") + ");").trees[0]);
  assert.equal(s.tips, n);
  assert.equal(s.minDepth, 1);
  assert.equal(s.maxDepth, 7);
});
