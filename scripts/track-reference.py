"""Reference figures for the genome tracks, from the standard tools.

For windows of real files it writes what each tool reports, for
scripts/check-tracks.mjs to compare with BioPeek's track functions:

- depth: `samtools depth -a` base by base over windows of a BAM file
  (windows placed at reads spread through the file);
- rows in a window: `tabix` on a sorted, bgzipped copy of a BED file (a
  GFF's track items are gene models, checked against Ensembl instead);
- gene models: Ensembl's REST API (genes, transcripts and exons that
  overlap a window) for Ensembl's own GFF3 file of the same release.

    python3 scripts/track-reference.py --cache DIR > tracks.json

The tools are found on PATH or in BIOTOOLS. The Ensembl GFF3 is downloaded
into the cache folder.
"""

import argparse
import gzip
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request

BIN = os.environ.get("BIOTOOLS", "")
REST = "https://rest.ensembl.org"


def tool(name):
    path = os.path.join(BIN, name) if BIN else shutil.which(name)
    if not path or not os.path.exists(path):
        raise RuntimeError(f"{name} not found (set BIOTOOLS to its folder)")
    return path


def run(*args, text=True):
    done = subprocess.run(args, capture_output=True, text=text)
    if done.returncode != 0:
        raise RuntimeError(f"{args[0]}: {done.stderr.strip()[-300:]}")
    return done.stdout


def rest(path):
    for attempt in range(5):
        try:
            req = urllib.request.Request(REST + path, headers={"Content-Type": "application/json", "User-Agent": "biopeek-tracks-check"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read())
        except OSError:
            time.sleep(3 * (attempt + 1))
    raise RuntimeError("Ensembl REST did not answer " + path)


# ── Depth ───────────────────────────────────────────────────────────────

def depth_windows(bam, count=4, width=2000):
    """Windows of `width` bases starting at reads spread through the file;
    samtools depth -a for each (every base, zeros too)."""
    if not os.path.exists(bam + ".bai"):
        run(tool("samtools"), "index", bam)
    total = int(run(tool("samtools"), "view", "-c", "-F", "4", bam).strip())
    starts = []
    want = [int(total * (k + 0.5) / count) for k in range(count)]
    proc = subprocess.Popen([tool("samtools"), "view", "-F", "4", bam], stdout=subprocess.PIPE, text=True)
    for i, line in enumerate(proc.stdout):
        if i in want:
            f = line.split("\t", 4)
            starts.append((f[2], int(f[3])))
            if len(starts) == count:
                break
    proc.kill()
    windows = []
    for chrom, pos in starts:
        region = f"{chrom}:{pos}-{pos + width - 1}"
        out = run(tool("samtools"), "depth", "-a", "-r", region, bam)
        values = [int(l.split("\t")[2]) for l in out.splitlines() if l]
        windows.append({"chrom": chrom, "start": pos, "end": pos + width - 1, "depth": values})
    return {"file": os.path.basename(bam), "kind": "depth", "tool": run(tool("samtools"), "--version").splitlines()[0], "windows": windows}


# ── tabix ───────────────────────────────────────────────────────────────

def tabix_windows(path, preset, windows, cache):
    """tabix on a sorted, bgzipped copy; each window's rows as (chrom,
    start, end) in the file's own coordinates."""
    base = os.path.basename(path)
    sorted_copy = os.path.join(cache, base.replace(".gz", "") + ".sorted.gz")
    if not os.path.exists(sorted_copy + ".tbi"):
        opener = gzip.open if path.endswith(".gz") else open
        with opener(path, "rt") as f:
            rows = [l for l in f if l.strip() and not l.startswith(("#", "track", "browser"))]
        start_col = 3 if preset == "gff" else 1
        rows.sort(key=lambda l: (l.split("\t")[0], int(l.split("\t")[start_col])))
        plain = sorted_copy[:-3]
        with open(plain, "w") as out:
            out.writelines(rows)
        run(tool("bgzip"), "-f", plain)
        run(tool("tabix"), "-f", "-p", preset, sorted_copy)
    out = []
    for chrom, start, end in windows:
        lines = run(tool("tabix"), sorted_copy, f"{chrom}:{start}-{end}").splitlines()
        if preset == "gff":
            got = [[l.split("\t")[0], int(l.split("\t")[3]), int(l.split("\t")[4])] for l in lines]
        else:
            got = [[l.split("\t")[0], int(l.split("\t")[1]), int(l.split("\t")[2])] for l in lines]
        out.append({"chrom": chrom, "start": start, "end": end, "rows": got})
    return {"file": base, "kind": "overlap", "format": "gff" if preset == "gff" else "bed",
            "tool": "tabix " + run(tool("tabix"), "--version").splitlines()[0].split()[-1], "windows": out}


# ── Ensembl gene models ─────────────────────────────────────────────────

def ensembl_models(cache, species, assembly_name, windows):
    release = rest("/info/data")["releases"][0]
    # the current GFF3, as the REST API serves the current release; the
    # file carries its own number in its name
    import re
    folder = f"https://ftp.ensembl.org/pub/current_gff3/{species}/"
    with urllib.request.urlopen(folder, timeout=120) as r:
        listing = r.read().decode()
    name = re.search(r'href="(%s\.%s\.\d+\.gff3\.gz)"' % (species.capitalize(), re.escape(assembly_name)), listing).group(1)
    path = os.path.join(cache, name)
    if not os.path.exists(path):
        url = folder + name
        with urllib.request.urlopen(url, timeout=300) as r, open(path + ".part", "wb") as f:
            shutil.copyfileobj(r, f)
        os.replace(path + ".part", path)
    out = []
    for chrom, start, end in windows:
        region = f"/overlap/region/{species}/{chrom}:{start}-{end}"
        genes = rest(region + "?feature=gene")
        transcripts = rest(region + "?feature=transcript")
        exons = rest(region + "?feature=exon")
        out.append({
            "chrom": chrom, "start": start, "end": end,
            "genes": sorted([g["start"], g["end"], "+" if g["strand"] == 1 else "-", g["id"]] for g in genes),
            "transcripts": sorted([t["start"], t["end"], "+" if t["strand"] == 1 else "-", t["id"]] for t in transcripts),
            "exons": sorted([e["start"], e["end"], "+" if e["strand"] == 1 else "-"] for e in exons),
        })
    return {"file": name, "kind": "models", "tool": f"Ensembl REST, release {release}", "windows": out}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--cache", required=True)
    args = parser.parse_args()
    c = args.cache
    result = {"_reference": "scripts/track-reference.py", "checks": []}
    for bam in ("ENCFF998HLF.bam", "ENCFF098PYR.bam"):
        result["checks"].append(depth_windows(os.path.join(c, bam)))
        print("depth", bam, file=sys.stderr)
    result["checks"].append(tabix_windows(os.path.join(c, "ENCFF439DYW.bed.gz"), "bed",
                                          [("chr1", 1, 5000000), ("chr17", 7600000, 7700000), ("chrX", 1, 156040895)], c))
    print("tabix", file=sys.stderr)
    result["checks"].append(ensembl_models(c, "saccharomyces_cerevisiae", "R64-1-1",
                                           [("I", 1, 50000), ("IV", 500000, 560000), ("XII", 450000, 470000), ("Mito", 1, 85779)]))
    print("ensembl", file=sys.stderr)
    json.dump(result, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
