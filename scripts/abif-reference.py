"""What Biopython reads from Sanger trace files (ABIF: .ab1, .abi, .fsa).

    python -I scripts/abif-reference.py DIR > abif-reference.json

For each file: the base calls and Phred qualities (SeqIO "abi"), the read
after Biopython's trimming (SeqIO "abi-trim", Richard Mott's algorithm,
cutoff 0.05), the peak locations, the four traces' lengths and their sums,
the base order of the traces, and the run's details. A file Biopython
cannot read is recorded with its error. scripts/check-abif.mjs compares
BioPeek's reader with this.
"""

import json
import os
import sys

from Bio import SeqIO


def describe(path):
    try:
        rec = SeqIO.read(path, "abi")
    except Exception as e:  # noqa: BLE001 - the error is the reference
        return {"error": type(e).__name__ + ": " + str(e)[:200]}
    raw = rec.annotations.get("abif_raw", {})
    q = rec.letter_annotations.get("phred_quality", [])
    out = {
        "name": rec.name,
        "id": rec.id,
        "sequence": str(rec.seq),
        "length": len(rec.seq),
        "qualities": list(q),
        "mean quality": round(sum(q) / len(q), 6) if q else None,
        "Q20 bases": sum(1 for x in q if x >= 20),
        "Q30 bases": sum(1 for x in q if x >= 30),
        "peaks": list(raw.get("PLOC2") or raw.get("PLOC1") or []),
        "base order": raw.get("FWO_1").decode("ascii") if isinstance(raw.get("FWO_1"), bytes) else raw.get("FWO_1"),
        "traces": {},
        "sample well": _text(rec.annotations.get("sample_well")),
        "dye": _text(rec.annotations.get("dye")),
        "polymer": _text(rec.annotations.get("polymer")),
        "machine model": _text(rec.annotations.get("machine_model")),
        "run start": rec.annotations.get("run_start"),
        "run finish": rec.annotations.get("run_finish"),
    }
    for tag in ("DATA9", "DATA10", "DATA11", "DATA12"):
        data = raw.get(tag)
        if data is not None:
            out["traces"][tag] = {"length": len(data), "sum": int(sum(data)), "max": int(max(data)) if len(data) else 0}
    try:
        trimmed = SeqIO.read(path, "abi-trim")
        out["trimmed"] = str(trimmed.seq)
    except Exception as e:  # noqa: BLE001
        out["trimmed error"] = type(e).__name__
    return out


def _text(v):
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    return v


def main():
    folder = sys.argv[1]
    result = {"_reference": "Biopython " + __import__("Bio").__version__ + " SeqIO abi and abi-trim"}
    for name in sorted(os.listdir(folder)):
        if name.lower().endswith((".ab1", ".abi", ".fsa", ".ab")):
            result[name] = describe(os.path.join(folder, name))
    json.dump(result, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
