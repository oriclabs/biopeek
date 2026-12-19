"""SciPy's figures for 10x count matrices, for check-mtx.mjs.

python -I scripts/mtx-reference.py <folder with matrix.mtx(.gz)> ...
Writes mtx-reference.json beside each matrix: per cell, the total counts,
genes with a count, and the percent of counts in MT- and RPS/RPL genes
(Scanpy's calculate_qc_metrics, by hand); the medians, genes detected and
the 20 genes with the most counts.
"""
import gzip, json, os, sys
import numpy as np
from scipy.io import mmread

def lines(p):
    op = gzip.open if p.endswith(".gz") else open
    with op(p, "rt") as f: return [l.rstrip("\n").split("\t") for l in f if l.strip()]

def find(d, names):
    for n in names:
        for ext in ("", ".gz"):
            if os.path.exists(os.path.join(d, n + ext)): return os.path.join(d, n + ext)

for d in sys.argv[1:]:
    m = mmread(find(d, ["matrix.mtx"])).tocsc()
    genes = [w[1] for w in lines(find(d, ["features.tsv", "genes.tsv"]))]
    mt = np.array([g.upper().startswith("MT-") for g in genes]); ribo = np.array([g.upper().startswith(("RPS", "RPL")) for g in genes])
    total = np.asarray(m.sum(axis=0)).ravel(); ngenes = np.asarray((m != 0).sum(axis=0)).ravel()
    mtc = np.asarray(m[mt, :].sum(axis=0)).ravel(); rbc = np.asarray(m[ribo, :].sum(axis=0)).ravel()
    gsum = np.asarray(m.sum(axis=1)).ravel(); gcells = np.asarray((m != 0).sum(axis=1)).ravel()
    order = sorted(range(len(gsum)), key=lambda k: (-gsum[k], k))[:20]
    out = {"rows": m.shape[0], "cols": m.shape[1], "nnz": int(m.nnz), "total": float(gsum.sum()),
           "median_counts": float(np.median(total)), "median_genes": float(np.median(ngenes)), "detected": int((gcells > 0).sum()),
           "total_counts": total.tolist(), "n_genes": ngenes.tolist(),
           "pct_mt": (100 * mtc / np.where(total == 0, 1, total)).tolist(), "pct_ribo": (100 * rbc / np.where(total == 0, 1, total)).tolist(),
           "top": [[genes[k], float(gsum[k])] for k in order]}
    with open(os.path.join(d, "mtx-reference.json"), "w") as f: json.dump(out, f)
    print(d, m.shape, m.nnz, "median counts", out["median_counts"], "median genes", out["median_genes"], "detected", out["detected"])
