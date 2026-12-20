"""RDKit's figures for each molecule of SDF and MOL2 files, for
check-molecules.mjs.

python -I scripts/molecules-reference.py <folder>  (needs rdkit)
Writes <file>.rdkit.json beside each .sdf / .mol / .mol2(.gz): per
molecule, the formula, molecular weight, heavy atoms, atoms and bonds as
the file has them, net formal charge, N+O and NH+OH counts (Lipinski).
"""
import gzip, json, os, re, sys
from rdkit import Chem, RDLogger
from rdkit.Chem import Descriptors, Lipinski, rdMolDescriptors
RDLogger.DisableLog("rdApp.*")

def figures(mol):
    if mol is None: return None
    try:
        Chem.SanitizeMol(mol)
    except Exception:
        mol.UpdatePropertyCache(strict=False)
    return {"formula": rdMolDescriptors.CalcMolFormula(mol), "weight": round(Descriptors.MolWt(mol), 3),
            "heavy": mol.GetNumHeavyAtoms(), "atoms": mol.GetNumAtoms(), "bonds": mol.GetNumBonds(),
            "charge": Chem.GetFormalCharge(mol), "no": Lipinski.NOCount(mol), "nhoh": Lipinski.NHOHCount(mol)}

def records(path):
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8", errors="replace") as f:
        text = f.read()
    if path.endswith((".mol2", ".mol2.gz")):
        for part in re.split(r"(?m)^(?=@<TRIPOS>MOLECULE)", text):
            if part.strip(): yield Chem.MolFromMol2Block(part, sanitize=False, removeHs=False)
    else:
        # A record ends at a line of $$$$; its first line (the name) may be empty
        for part in re.split(r"(?m)^\$\$\$\$[^\n]*\n?", text):
            if part.strip(): yield Chem.MolFromMolBlock(part, sanitize=False, removeHs=False)

for dirpath, _, names in os.walk(sys.argv[1]):
    for n in sorted(names):
        if not re.search(r"\.(sdf|sd|mol|mol2)(\.gz)?$", n): continue
        p = os.path.join(dirpath, n)
        out = [figures(m) for m in records(p)]
        with open(p + ".rdkit.json", "w") as f: json.dump(out, f)
        print(n, len(out), sum(1 for o in out if o is None), "unread")
