#!/usr/bin/env python3
"""Writes tests/fixtures/structures/gemmi.json: each residue of the structure
fixtures as gemmi (pip install gemmi) reads it, for tests/unit/structure.test.js.

    python3 tests/fixtures/make-structures.py tests/fixtures/structures

1CRN.pdb and 1CRN.cif are crambin from the Protein Data Bank (files.rcsb.org),
whose data are free of copyright (CC0 1.0).
"""
import json
import os
import sys

import gemmi

folder = sys.argv[1]


def describe(path):
    st = gemmi.read_structure(path)
    residues = []
    for m in st:
        for c in m:
            for r in c:
                n = len(r)
                at = next((a.pos for a in r if a.name in ("CA", "C1'")), None)
                at = at or gemmi.Position(*(sum(getattr(a.pos, k) for a in r) / n for k in "xyz"))
                residues.append([m.num, c.name, r.seqid.num, r.seqid.icode.strip(), r.name, n,
                                 round(sum(a.b_iso for a in r) / n, 2), round(min(a.occ for a in r), 2),
                                 round(at.x, 3), round(at.y, 3), round(at.z, 3)])
    span = lambda kind, s: [kind, s.start.chain_name, s.start.res_id.seqid.num, s.end.res_id.seqid.num]
    ss = [span("helix", h) for h in st.helices] + [span("strand", t) for s in st.sheets for t in s.strands]
    return {"atoms": sum(r[5] for r in residues), "resolution": st.resolution or None, "ss": ss, "residues": residues}


out = {"gemmi": gemmi.__version__, "files": {n: describe(os.path.join(folder, n))
                                             for n in sorted(os.listdir(folder)) if n.endswith((".pdb", ".cif"))}}
with open(os.path.join(folder, "gemmi.json"), "w", newline="\n") as f:
    json.dump(out, f)
    f.write("\n")
