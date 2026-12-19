// BioPeek's trees (src/tree.js) against Biopython's Bio.Phylo
// (scripts/tree-reference.py). Bio.Phylo's root-to-tip distances count
// the branch above the root; BioPeek's do not, so it is taken off.
//
//   python -I scripts/tree-reference.py DIR/*.nwk DIR/*.nex > ref.json
//   node scripts/check-tree.mjs ref.json DIR
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Tree = require("../src/tree.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dir = process.argv[3];
let pass = 0, fail = 0;
function check(name, what, ok, got, want) {
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}: ${what}: got ${got}, want ${want}`); }
}
const near = (x, y, tol = 1e-9) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));

for (const ref of refs) {
  if (ref.error) { console.log(`${ref.file}: Bio.Phylo could not read it (${ref.error})`); continue; }
  const file = Tree.parse(fs.readFileSync(path.join(dir, ref.file), "utf8"));
  check(ref.file, "trees", file.trees.length === ref.trees.length, file.trees.length, ref.trees.length);
  ref.trees.forEach((r, k) => {
    const t = file.trees[k], s = Tree.summary(t), n = `${ref.file} #${k + 1}`;
    if (!t) return;
    check(n, "tips", s.tips === r.tips, s.tips, r.tips);
    check(n, "inner nodes", s.inner === r.inner, s.inner, r.inner);
    const sha = crypto.createHash("sha256").update(t.tips.map((x) => x.name).join("\n")).digest("hex");
    check(n, "tip names in order", sha === r.names_sha256, t.tips.slice(0, 3).map((x) => x.name).join("|"), r.first_names.join("|"));
    check(n, "total branch length", near(s.total, r.total_branch_length), s.total, r.total_branch_length);
    check(n, "root to tip, shortest", near(s.minDepth, r.depth_min - r.root_branch_length), s.minDepth, r.depth_min - r.root_branch_length);
    check(n, "root to tip, longest", near(s.maxDepth, r.depth_max - r.root_branch_length), s.maxDepth, r.depth_max - r.root_branch_length);
    check(n, "root to tip, mean", near(s.meanDepth, r.depth_mean - r.root_branch_length), s.meanDepth, r.depth_mean - r.root_branch_length);
    check(n, "support values", s.support.length === r.support_count, s.support.length, r.support_count);
    if (r.support_count) {
      check(n, "support, lowest", near(s.support[0], r.support_min), s.support[0], r.support_min);
      check(n, "support, highest", near(s.support[s.support.length - 1], r.support_max), s.support[s.support.length - 1], r.support_max);
      check(n, "support, sum", near(s.support.reduce((a, b) => a + b, 0), r.support_sum), s.support.reduce((a, b) => a + b, 0), r.support_sum);
    }
    check(n, "inner nodes with two children", s.twoChildren === r.two_children, s.twoChildren, r.two_children);
    check(n, "root's children", s.rootChildren === r.root_children, s.rootChildren, r.root_children);
  });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
