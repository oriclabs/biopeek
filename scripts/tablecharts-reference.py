"""Reference figures for BioPeek's table charts (scripts/check-tablecharts.mjs).

python -I scripts/tablecharts-reference.py <out.json>
Box plots from matplotlib's boxplot_stats, violin densities from SciPy's
gaussian_kde at R's bw.nrd0 bandwidth, correlations from pandas'
DataFrame.corr, clustered heatmap leaf orders from seaborn's clustermap.
Inputs (under D:/work/bio/data/biopeek-published): UCI iris and abalone,
the airway DESeq2 results, and two GEO expression tables (GSE319804,
GSE353214). The columns themselves are written too, so both sides read the
same numbers.
"""
import json, math, sys
import numpy as np, pandas as pd
import matplotlib
matplotlib.use("Agg")
from matplotlib import cbook
from scipy.stats import gaussian_kde
import seaborn as sns

D = "D:/work/bio/data/biopeek-published/"
def nums(s): return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else float(v) for v in s]

def bw_nrd0(x):
    x = np.asarray(x, float); hi = x.std(ddof=1); lo = min(hi, (np.quantile(x, .75) - np.quantile(x, .25)) / 1.34)
    if not lo > 0: lo = hi or abs(x[0]) or 1.0
    return 0.9 * lo * len(x) ** -0.2

def boxes(df, value, group):
    out = {}
    for g, sub in df.groupby(group, sort=False):
        x = sub[value].dropna().to_numpy(float)
        s = cbook.boxplot_stats(x, whis=1.5)[0]
        h = bw_nrd0(x); grid = np.linspace(x.min(), x.max(), 64)
        dens = gaussian_kde(x, bw_method=h / x.std(ddof=1))(grid)
        out[str(g)] = {"n": len(x), "q1": s["q1"], "median": s["med"], "q3": s["q3"], "whiskerLow": s["whislo"], "whiskerHigh": s["whishi"],
                       "outliers": len(s["fliers"]), "mean": s["mean"], "bandwidth": h, "density": dens.tolist()}
    return out

def corr(df, cols):
    return {m: [[None if math.isnan(v) else v for v in row] for row in df[cols].corr(method=m).to_numpy().tolist()] for m in ("pearson", "spearman")}

def heat(df, cols, scale, method, log=False, most=1000):
    m = df[cols]
    if log: m = np.log2(m.where(m >= 0) + 1)
    m = m.dropna()
    kept = len(m)
    if len(m) > most:
        v = m.var(axis=1, ddof=1).to_numpy()
        keep = np.sort(np.argsort(-v, kind="stable")[:most])
        m = m.iloc[keep]
    g = sns.clustermap(m, z_score=0 if scale == "row" else 1 if scale == "column" else None, method=method, metric="euclidean")
    rows = [int(i) for i in g.dendrogram_row.reordered_ind]; cs = [int(i) for i in g.dendrogram_col.reordered_ind]
    heights = sorted(float(h) for h in g.dendrogram_row.linkage[:, 2])
    matplotlib.pyplot.close("all")
    # the rows kept, as positions in the table
    pos = [int(df.index.get_loc(i)) for i in m.index]
    return {"scale": scale, "method": method, "log": log, "rows": pos, "order": rows, "colOrder": cs, "rowHeights": heights[-5:], "kept": len(m) if len(m) < most else int(kept)}

sets = []
iris = pd.read_csv(D + "iris.data", header=None, names=["sepal_length", "sepal_width", "petal_length", "petal_width", "species"]).dropna(how="all")
ab = pd.read_csv(D + "abalone.data", header=None, names=["sex", "length", "diameter", "height", "whole", "shucked", "viscera", "shell", "rings"])
air = pd.read_csv(D + "airway_deseq2.csv")
g1 = pd.read_excel(D + "xlsx/GSE319804_gene_expression.xlsx")
g2 = pd.read_excel(D + "xlsx/GSE353214_ProcessedData.xlsx")
for name, df, group, heats in [
    ("iris", iris, "species", [("column", "average")]),
    ("abalone", ab, "sex", [("column", "complete")]),
    ("airway DESeq2", air, None, []),
    ("GSE319804", g1, None, [("row", "complete"), ("row", "average"), ("row", "complete", True)]),
    ("GSE353214", g2, None, [("row", "complete"), ("row", "average"), (None, "average"), ("row", "average", True), ("column", "complete", True)]),
]:
    num = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]
    item = {"name": name, "columns": {c: nums(df[c]) for c in num}, "numeric": num, "corr": corr(df, num), "heat": [heat(df, num, *h) for h in heats]}
    if group:
        item["group"] = [str(v) for v in df[group]]
        item["box"] = {c: boxes(df, c, group) for c in num}
    sets.append(item)
    print(name, len(df), "rows,", len(num), "numeric columns")
json.dump(sets, open(sys.argv[1], "w"))
