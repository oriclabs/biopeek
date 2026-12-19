"""Biopython's backbone angles, contacts and ligand pockets for check-structure-geometry.mjs.

python -I scripts/structure-geometry-reference.py <file.pdb|file.cif> ...
Writes <file>.geometry.json: phi and psi of each amino acid of the first
model (PPBuilder, any amino acid, peptide bonds up to 1.8 A), the pairs of
polymer residues whose CA (C1' for nucleotides) are within 8 A, and each
ligand's pocket: residues (not water) with an atom within 5 A.
"""
import json, math, sys, warnings
import numpy as np
from Bio.PDB import PDBParser, MMCIFParser, PPBuilder, NeighborSearch
from Bio.PDB.Polypeptide import is_aa
warnings.filterwarnings("ignore")
NUC = set("A C G U I T DA DC DG DT DU DI N DN".split())
WATER = set("HOH WAT DOD H2O TIP".split())

def key(res):
    c = res.get_parent().id.strip()
    return [c, res.id[1], res.id[2].strip(), res.get_resname().strip()]

for path in sys.argv[1:]:
    parser = MMCIFParser(QUIET=True) if path.endswith(".cif") else PDBParser(QUIET=True)
    model = next(iter(parser.get_structure("s", path)))
    out = {"phipsi": [], "contacts": 0, "pockets": {}}
    for pp in PPBuilder(radius=1.8).build_peptides(model, aa_only=False):
        for res, (phi, psi) in zip(pp, pp.get_phi_psi_list()):
            out["phipsi"].append(key(res) + [None if phi is None else math.degrees(phi), None if psi is None else math.degrees(psi)])
    pts = []
    for res in model.get_residues():
        name = res.get_resname().strip()
        if "CA" in res and is_aa(res, standard=False): pts.append(res["CA"].coord)
        elif name in NUC and ("C1'" in res or "C1*" in res): pts.append((res["C1'"] if "C1'" in res else res["C1*"]).coord)
    if pts:
        P = np.array(pts, dtype=float)
        n = 0
        for i in range(len(P)):
            d = np.sqrt(((P[i + 1:] - P[i]) ** 2).sum(axis=1))
            n += int((d < 8.0).sum())
        out["contacts"] = n
    atoms = [a for a in model.get_atoms() if a.get_parent().get_resname().strip() not in WATER]
    ns = NeighborSearch(atoms)
    for res in model.get_residues():
        name = res.get_resname().strip()
        if res.id[0] == " " or name in WATER or is_aa(res, standard=False) or name in NUC or len(res) < 2: continue
        near = set()
        for a in res.get_atoms():
            for r in ns.search(a.coord, 5.0, level="R"):
                if r is not res: near.add(tuple(key(r)))
        out["pockets"]["|".join(map(str, key(res)))] = sorted(near, key=lambda k: (k[0], k[1], k[2]))
    with open(path + ".geometry.json", "w") as f: json.dump(out, f)
    print(path.split("/")[-1], len(out["phipsi"]), "residues,", out["contacts"], "contacts,", len(out["pockets"]), "ligands")
