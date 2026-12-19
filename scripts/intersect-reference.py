"""bedtools and bcftools figures for BioPeek's Overlap (src/intersect.js).

Pairs of interval files: the records of each that overlap the other and
those that do not (bedtools intersect -u / -v, both ways) and bedtools
jaccard. Pairs of VCFs: bcftools isec's four sets (A only, B only, shared
as A writes them, shared as B writes them).

Runs in WSL (BIOTOOLS: the folder with bedtools, bcftools, bgzip, tabix):
  python3 -I scripts/intersect-reference.py OUT.json bed:A,B vcf:A,B ...
"""
import json, os, subprocess, sys, tempfile

BIN = os.path.expanduser(os.environ.get("BIOTOOLS", "~/micromamba/envs/biotools/bin"))


def tool(name):
    return os.path.join(BIN, name)


def count(args):
    out = subprocess.run(args, check=True, capture_output=True, text=True).stdout
    return sum(1 for line in out.splitlines() if line and not line.startswith(("#", "track", "browser")))


def sorted_copy(path, tmp, name):
    out = os.path.join(tmp, name + ".bed")
    cat = "gzip -dc" if path.endswith(".gz") else "cat"
    subprocess.run(f"{cat} '{path}' | grep -v -E '^(#|track|browser)' | sort -k1,1 -k2,2n > '{out}'", shell=True, check=True)
    return out


def bed_pair(a, b):
    bt = tool("bedtools")
    with tempfile.TemporaryDirectory() as tmp:
        sa, sb = sorted_copy(a, tmp, "a"), sorted_copy(b, tmp, "b")
        j = subprocess.run([bt, "jaccard", "-a", sa, "-b", sb], check=True, capture_output=True, text=True).stdout.splitlines()[1].split("\t")
        return {
            "aShared": count([bt, "intersect", "-u", "-a", sa, "-b", sb]),
            "aOnly": count([bt, "intersect", "-v", "-a", sa, "-b", sb]),
            "bShared": count([bt, "intersect", "-u", "-a", sb, "-b", sa]),
            "bOnly": count([bt, "intersect", "-v", "-a", sb, "-b", sa]),
            "intersection": int(j[0]), "union": int(j[1]), "jaccard": float(j[2]), "intersections": int(j[3]),
        }


def vcf_pair(a, b):
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for k, path in enumerate((a, b)):
            gz = os.path.join(tmp, f"{k}.vcf.gz")
            subprocess.run([tool("bcftools"), "view", "-Oz", "-o", gz, path], check=True)
            subprocess.run([tool("tabix"), "-p", "vcf", gz], check=True)
            files.append(gz)
        out = os.path.join(tmp, "isec")
        subprocess.run([tool("bcftools"), "isec", "-p", out] + files, check=True)
        n = [count(["cat", os.path.join(out, f"000{k}.vcf")]) for k in range(4)]
        return {"aOnly": n[0], "bOnly": n[1], "aShared": n[2], "bShared": n[3]}


def main():
    result = {"_reference": subprocess.run([tool("bedtools"), "--version"], capture_output=True, text=True).stdout.strip() + "; " +
              subprocess.run([tool("bcftools"), "--version"], capture_output=True, text=True).stdout.splitlines()[0]}
    for arg in sys.argv[2:]:
        kind, pair = arg.split(":", 1)
        a, b = pair.split(",")
        print(kind, a, b, file=sys.stderr)
        result[os.path.basename(a) + " + " + os.path.basename(b)] = {"kind": kind, "a": a, "b": b, **(bed_pair(a, b) if kind == "bed" else vcf_pair(a, b))}
    json.dump(result, open(sys.argv[1], "w"), indent=1)


main()
