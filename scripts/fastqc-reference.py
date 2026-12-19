"""FastQC's figures for the Compare view: duplication levels and the
deduplicated share, overrepresented sequences, adapter content by position,
%GC and per-read GC counts, from fastqc_data.txt of `fastqc --nogroup`.

Runs in WSL, where FastQC is installed (BIOTOOLS: its bin folder):
  BIOTOOLS=~/micromamba/envs/biotools/bin python3 -I scripts/fastqc-reference.py OUT.json FILE...
"""
import json, os, subprocess, sys, tempfile, zipfile

BIN = os.path.expanduser(os.environ.get("BIOTOOLS", "~/micromamba/envs/biotools/bin"))


def sections(text):
    out, name, head = {}, None, {}
    for line in text.splitlines():
        if line.startswith(">>END_MODULE"):
            name = None
        elif line.startswith(">>"):
            name = line[2:].split("\t")[0]
            out[name] = []
        elif name is not None:
            if line.startswith("#Total Deduplicated Percentage"):
                head[name] = float(line.split("\t")[1])
            elif line.startswith("#"):
                continue
            else:
                out[name].append(line.split("\t"))
    return out, head


def fastqc(path):
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([os.path.join(BIN, "fastqc"), "--nogroup", "--quiet", "--extract", "--outdir", tmp, path], check=True)
        base = next(n for n in os.listdir(tmp) if n.endswith("_fastqc") and os.path.isdir(os.path.join(tmp, n)))
        text = open(os.path.join(tmp, base, "fastqc_data.txt"), encoding="utf-8").read()
        version = text.splitlines()[0].split("\t")[1]
    s, head = sections(text)
    basic = {r[0]: r[1] for r in s["Basic Statistics"]}
    adapter = s.get("Adapter Content", [])
    names = None
    for line in text.splitlines():
        if line.startswith("#Position\t") and "Adapter" in line:
            names = line.split("\t")[1:]
    return {
        "fastqc": version,
        "reads": int(basic["Total Sequences"]),
        "gc": float(basic["%GC"]),
        "deduplicated": head.get("Sequence Duplication Levels"),
        "levels": [{"level": r[0], "ofTotal": float(r[1])} for r in s["Sequence Duplication Levels"]],
        "overrepresented": [{"sequence": r[0], "count": int(r[1]), "percent": float(r[2])} for r in s.get("Overrepresented sequences", [])],
        "adapters": {n: {int(r[0]): float(r[k + 1]) for r in adapter} for k, n in enumerate(names or [])},
        "gcCounts": {int(r[0]): float(r[1]) for r in s["Per sequence GC content"]},
    }


def main():
    out, files = sys.argv[1], sys.argv[2:]
    result = {}
    for f in files:
        print("fastqc", f, file=sys.stderr)
        result[os.path.basename(f)] = fastqc(f)
    json.dump(result, open(out, "w"), indent=1)


main()
