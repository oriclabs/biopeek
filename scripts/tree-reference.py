"""What Biopython's Bio.Phylo reads from Newick and Nexus trees.

    python -I scripts/tree-reference.py FILE... > tree-reference.json

For each tree in each file: the tips (names in order, sha256), inner
nodes, total branch length, the root-to-tip distances of the tips
(Tree.depths, which counts the branch above the root too), the support values of inner nodes (Clade.confidence),
how many inner nodes have two children, and the root's children. A file
Bio.Phylo cannot read is recorded with its error. scripts/check-tree.mjs
compares BioPeek's tree.js with this.
"""

import hashlib
import json
import os
import sys

from Bio import Phylo


def unquote(s):
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "'\"":
        return s[1:-1].replace(s[0] * 2, s[0])
    return s


def fmt_of(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        head = f.read(200).lstrip()
    return "nexus" if head.upper().startswith("#NEXUS") else "newick"


def describe(path):
    out = {"file": os.path.basename(path), "format": fmt_of(path), "trees": []}
    try:
        trees = list(Phylo.parse(path, out["format"]))
    except Exception as e:  # recorded, not fatal
        out["error"] = f"{type(e).__name__}: {e}"
        return out
    for t in trees:
        tips = t.get_terminals()
        inner = t.get_nonterminals()
        depths = t.depths()
        tip_depths = [depths[c] for c in tips]
        conf = sorted(c.confidence for c in inner if c.confidence is not None)
        out["trees"].append({
            "name": t.name,
            "tips": len(tips),
            "inner": len(inner),
            # Bio.Phylo keeps a Nexus name's quotes; the name is what is inside them
            "names_sha256": hashlib.sha256("\n".join(unquote(c.name or "") for c in tips).encode()).hexdigest(),
            "root_branch_length": t.root.branch_length or 0,
            "first_names": [c.name for c in tips[:3]],
            "total_branch_length": t.total_branch_length(),
            "depth_min": min(tip_depths),
            "depth_max": max(tip_depths),
            "depth_mean": sum(tip_depths) / len(tip_depths),
            "support_count": len(conf),
            "support_min": conf[0] if conf else None,
            "support_max": conf[-1] if conf else None,
            "support_sum": sum(conf),
            "two_children": sum(1 for c in inner if len(c.clades) == 2),
            "root_children": len(t.root.clades),
        })
    return out


if __name__ == "__main__":
    print(json.dumps([describe(p) for p in sys.argv[1:]], indent=1))
