"""What Biopython reads from multiple sequence alignments (Clustal, Stockholm).

    python -I scripts/msa-reference.py FILE... > msa-reference.json

For each file: the names and aligned rows (Bio.Align.read), the
conservation line a Clustal file carries (Bio.AlignIO, the older reader,
when Bio.Align refuses a file), Stockholm's #=GC lines, and
from Biopython's rows, counted per column (case and U/T folded, '-' and
'.' gaps): the gaps, the consensus (the commonest
residue, ties to the first in alphabetical order) and the information
content in bits (Schneider et al. 1986 with their small-sample
correction). The mean pairwise identity is the mean, over every pair of
the first 300 sequences, of identities / (identities + mismatches) from
Biopython's AlignmentCounts. A file Biopython cannot read is recorded
with its error. scripts/check-msa.mjs compares BioPeek's msa.js with this.
"""

import gzip
import hashlib
import io
import json
import math
import os
import sys

from Bio import Align, AlignIO
from Bio.Seq import Seq

GAPS = "-.~"


def text_of(path):
    raw = open(path, "rb").read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return raw.decode("utf-8")


def kind_of(text):
    first = text.lstrip().split("\n", 1)[0]
    return "stockholm" if first.startswith("# STOCKHOLM") else "clustal"


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


def pair_identity(x, y):
    seqs, coords = Align.Alignment.parse_printed_alignment([x.encode(), y.encode()])
    c = Align.Alignment([Seq(s) for s in seqs], coords).counts()
    both = c.identities + c.mismatches
    return c.identities / both if both else None


def describe(path):
    text = text_of(path)
    kind = kind_of(text)
    out = {"file": os.path.basename(path), "kind": kind}
    try:
        a = Align.read(io.StringIO(text), kind)
        rows = [a[i] for i in range(len(a))]
        names = [s.id for s in a.sequences]
        annotations = getattr(a, "column_annotations", None) or {}
        out["parser"] = "Bio.Align"
    except Exception as e:
        # Bio.Align is strict about Stockholm's #=GR and #=GF SQ lines;
        # Bio.AlignIO, the older reader, is not
        out["bio_align_error"] = f"{type(e).__name__}: {e}"
        try:
            m = AlignIO.read(io.StringIO(text), kind)
        except Exception as e2:  # recorded, not fatal
            out["error"] = f"{type(e2).__name__}: {e2}"
            return out
        rows = [str(r.seq) for r in m]
        names = [r.id for r in m]
        annotations = m.column_annotations or {}
        out["parser"] = "Bio.AlignIO"
    length = len(rows[0]) if rows else 0
    out["sequences"] = len(rows)
    out["columns"] = length
    out["names_sha256"] = sha("\n".join(names))
    out["rows_sha256"] = sha("\n".join(rows))
    out["column_annotations"] = {k: v for k, v in annotations.items() if isinstance(v, str)}
    letters = sum(1 for r in rows for ch in r if ch not in GAPS)
    nt = sum(1 for r in rows for ch in r if ch.upper() in "ACGTUN")
    alphabet = "nucleotide" if letters and nt / letters >= 0.9 else "protein"
    out["alphabet"] = alphabet
    size = 4 if alphabet == "nucleotide" else 20
    gaps = [0] * length
    counts = [dict() for _ in range(length)]
    for r in rows:
        for c, letter in enumerate(r):
            if letter in GAPS:
                gaps[c] += 1
                continue
            k = letter.upper()
            if alphabet == "nucleotide" and k == "U":
                k = "T"
            counts[c][k] = counts[c].get(k, 0) + 1
    consensus, bits = [], []
    for c in range(length):
        cc = counts[c]
        if not cc:
            consensus.append("-")
            bits.append(0)
            continue
        most = max(cc.values())
        consensus.append(min(k for k, v in cc.items() if v == most))
        m = sum(cc.values())
        h = -sum(v / m * math.log2(v / m) for v in cc.values())
        e = (size - 1) / (2 * math.log(2) * m)
        bits.append(max(0.0, math.log2(size) - (h + e)))
    out["consensus"] = "".join(consensus)
    out["gap_pct"] = sum(gaps) / (len(rows) * length) * 100 if rows else 0
    out["gap_free_columns"] = sum(1 for g in gaps if g == 0)
    out["bits_sum"] = sum(bits)
    out["bits_sha"] = sha(",".join(f"{b:.6f}" for b in bits))
    upto = rows[:300]
    folded = [r.upper().replace("U", "T") if alphabet == "nucleotide" else r.upper() for r in upto]
    folded = [r.replace(".", "-").replace("~", "-") for r in folded]
    ids = []
    for i in range(len(folded)):
        for j in range(i + 1, len(folded)):
            p = pair_identity(folded[i], folded[j])
            if p is not None:
                ids.append(p)
    out["mean_pairwise_identity_pct"] = sum(ids) / len(ids) * 100 if ids else None
    return out


if __name__ == "__main__":
    print(json.dumps([describe(p) for p in sys.argv[1:]], indent=1))
