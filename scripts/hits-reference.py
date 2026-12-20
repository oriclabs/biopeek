"""Reference figures for PAF and BLAST tabular files.

    # paftools.js stat (minimap2) beside each PAF first:
    #   k8 paftools.js stat x.paf > x.paf.paftools.txt
    python -I scripts/hits-reference.py FILE... > hits-reference.json

PAF: paftools.js stat's own lines (primary and secondary alignments,
mapped sequences, bases, mapped bases, substitutions, insertions and
deletions by length), and from pandas: alignments, targets, matching
bases, block length, strands and MAPQ >= 60.

BLAST (-outfmt 6 or 7): from pandas over the rows: hits, queries with
hits, subjects, query-subject pairs, mean % identity, the mean % identity
of each query's best hit by bit score, mean alignment length and hits
with an e-value of 1e-5 or less; from -outfmt 7's comments, the queries
searched, those with no hits, and BLAST's hit count for each query.
"""

import io
import json
import os
import re
import sys

import pandas as pd

PAF = ["qname", "qlen", "qstart", "qend", "strand", "tname", "tlen", "tstart", "tend", "matches", "block_len", "mapq"]
STD = ["qseqid", "sseqid", "pident", "length", "mismatch", "gapopen", "qstart", "qend", "sstart", "send", "evalue", "bitscore"]
FIELD = {"query acc.ver": "qaccver", "subject acc.ver": "saccver", "% identity": "pident", "alignment length": "length",
         "mismatches": "mismatch", "gap opens": "gapopen", "q. start": "qstart", "q. end": "qend", "s. start": "sstart",
         "s. end": "send", "evalue": "evalue", "bit score": "bitscore", "query length": "qlen", "subject length": "slen",
         "% query coverage per subject": "qcovs", "query id": "qseqid", "subject id": "sseqid"}


def paf(path):
    rows = [line.rstrip("\n").split("\t")[:12] for line in open(path) if line.strip()]
    df = pd.DataFrame(rows, columns=PAF)
    for c in PAF:
        if c not in ("qname", "strand", "tname"):
            df[c] = df[c].astype(int)
    out = {
        "alignments": len(df), "targets": int(df.tname.nunique()), "matches": int(df.matches.sum()),
        "block": int(df.block_len.sum()), "forward": int((df.strand == "+").sum()), "reverse": int((df.strand == "-").sum()),
        "mapq60": int((df.mapq >= 60).sum()),
    }
    stat = path + ".paftools.txt"
    if os.path.exists(stat):
        p = {}
        for line in open(stat):
            m = re.match(r"Number of (.+?): (\d+)", line)
            if m:
                p[m.group(1)] = int(m.group(2))
        out["paftools"] = p
    return out


def blast(path):
    text = open(path).read()
    columns, said, queries, zero, current = None, [], 0, 0, None
    data = []
    for line in text.splitlines():
        if not line:
            continue
        if line.startswith("#"):
            m = re.match(r"# Fields: (.*)", line)
            if m and columns is None:
                columns = [FIELD.get(f.strip(), f.strip()) for f in m.group(1).split(", ")]
            m = re.match(r"# Query: (\S+)", line)
            if m:
                queries += 1
                current = [m.group(1), None, 0]
                said.append(current)
            m = re.match(r"# (\d+) hits found", line)
            if m and current:
                current[1] = int(m.group(1))
                zero += m.group(1) == "0"
            continue
        if current:
            current[2] += 1
        data.append(line)
    columns = columns or STD
    df = pd.read_csv(io.StringIO("\n".join(data)), sep="\t", header=None, names=columns)
    q = "qseqid" if "qseqid" in df else "qaccver"
    s = "sseqid" if "sseqid" in df else "saccver"
    best = df.loc[df.groupby(q)["bitscore"].idxmax()]
    return {
        "hits": len(df), "queries_with_hits": int(df[q].nunique()), "subjects": int(df[s].nunique()),
        "pairs": int(df[[q, s]].drop_duplicates().shape[0]), "mean_pident": float(df.pident.mean()),
        "best_pident": float(best.pident.mean()), "mean_length": float(df.length.mean()),
        "strong": int((df.evalue <= 1e-5).sum()), "queries": queries, "zero": zero,
        "said_differ": sum(1 for x in said if x[1] is not None and x[1] != x[2]), "said": sum(1 for x in said if x[1] is not None),
    }


def describe(path):
    name = os.path.basename(path)
    kind = "paf" if name.endswith(".paf") else "blast"
    out = {"file": name, "kind": kind}
    out.update(paf(path) if kind == "paf" else blast(path))
    return out


if __name__ == "__main__":
    print(json.dumps([describe(p) for p in sys.argv[1:]], indent=1))
