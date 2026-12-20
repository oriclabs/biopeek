"""UCSC's own figures for BioPeek's bigWig and bigBed reader (src/bbi.js):
bigWigInfo / bigBedInfo, every record of the file (bigWigToBedGraph /
bigBedToBed, as a count and SHA-256 per chromosome), the records of a few
regions (as text), and bigWigSummary's bins (mean, min, max, coverage).

Runs in WSL (BIOTOOLS: the folder with the UCSC tools):
  python3 -I scripts/bbi-reference.py OUT.json FILE...
"""
import hashlib, json, os, re, subprocess, sys

BIN = os.path.expanduser(os.environ.get("BIOTOOLS", "~/micromamba/envs/biotools/bin"))
tool = lambda n: os.path.join(BIN, n)


def run(args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def info(path, big):
    out = {}
    text = run([tool("bigWigInfo" if big == "wig" else "bigBedInfo"), "-chroms", path])
    chroms = []
    for line in text.splitlines():
        m = re.match(r"^\t(\S+) (\d+) (\d+)$", line)
        if m:
            chroms.append((m.group(1), int(m.group(3))))
        elif ":" in line:
            k, v = line.split(":", 1)
            v = v.strip().replace(",", "")
            try:
                out[k.strip()] = float(v) if "." in v else int(v)
            except ValueError:
                out[k.strip()] = v
    return out, chroms


def every_record(path, big):
    args = [tool("bigWigToBedGraph"), path, "stdout"] if big == "wig" else [tool("bigBedToBed"), path, "stdout"]
    per = {}
    with subprocess.Popen(args, stdout=subprocess.PIPE, text=True) as p:
        for line in p.stdout:
            chrom = line.split("\t", 1)[0]
            e = per.setdefault(chrom, [0, hashlib.sha256()])
            e[0] += 1
            e[1].update(line.encode())
    return {c: {"count": e[0], "sha256": e[1].hexdigest()} for c, e in per.items()}


def regions_for(chroms):
    big = sorted(chroms, key=lambda c: -c[1])[:2]
    out = []
    for name, size in big:
        mid = size // 2
        out += [(name, 0, min(size, 200000)), (name, mid, min(size, mid + 50000)), (name, max(0, size - 100000), size), (name, 0, size)]
    return out


def main():
    result = {"_reference": "UCSC " + run([tool("bigWigInfo")] if False else ["bash", "-c", tool("bigWigInfo") + " 2>&1 | head -1 || true"]).strip()}
    for path in sys.argv[2:]:
        print(path, file=sys.stderr)
        big = "wig" if path.endswith((".bw", ".bigWig")) else "bed"
        figures, chroms = info(path, big)
        entry = {"path": path, "kind": big, "info": figures, "chroms": chroms, "records": every_record(path, big), "regions": [], "summaries": []}
        for name, s, e in regions_for(chroms):
            if e - s <= 200000:
                if big == "wig":
                    text = run([tool("bigWigToBedGraph"), f"-chrom={name}", f"-start={s}", f"-end={e}", path, "stdout"])
                else:
                    text = run([tool("bigBedToBed"), f"-chrom={name}", f"-start={s}", f"-end={e}", path, "stdout"])
                entry["regions"].append({"chrom": name, "start": s, "end": e, "lines": text.splitlines()[:20000]})
            if big == "wig":
                for n in (1, 10, 100):
                    for kind in ("mean", "min", "max", "coverage"):
                        p = subprocess.run([tool("bigWigSummary"), f"-type={kind}", path, name, str(s), str(e), str(n)], capture_output=True, text=True)
                        entry["summaries"].append({"chrom": name, "start": s, "end": e, "bins": n, "type": kind,
                                                   "values": p.stdout.split() if p.returncode == 0 else None})
        result[os.path.basename(path)] = entry
    json.dump(result, open(sys.argv[1], "w"), indent=0)


main()
