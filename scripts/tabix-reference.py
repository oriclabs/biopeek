"""The lines `tabix` gives for regions of bgzipped files.

    python3 scripts/tabix-reference.py FILE.gz=REGION,REGION ... > tabix.json
    node scripts/check-tabix.mjs tabix.json

For each region: how many lines, their SHA-256 (joined by newlines), and the
first and last. scripts/check-tabix.mjs reads the same regions with
BioPeek's reader (src/tabix.js), through the file's .tbi and its .csi.

tabix is found on PATH, or in the folder BIOTOOLS names.
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys

BIN = os.environ.get("BIOTOOLS", "")


def tabix():
    path = os.path.join(BIN, "tabix") if BIN else shutil.which("tabix")
    if not path or not os.path.exists(path):
        raise RuntimeError("tabix not found (set BIOTOOLS to its folder)")
    return path


def main():
    version = subprocess.run([tabix(), "--version"], capture_output=True, text=True).stdout.splitlines()[0]
    out = {"_reference": version}
    for spec in sys.argv[1:]:
        path, regions = spec.split("=", 1)
        names = subprocess.run([tabix(), "-l", path], capture_output=True, text=True, check=True).stdout.split()
        entry = {"path": path, "names": names, "regions": {}}
        for region in regions.split(","):
            # streamed: a whole chromosome can be gigabytes of text
            proc = subprocess.Popen([tabix(), path, region], stdout=subprocess.PIPE)
            sha, n, first, last = hashlib.sha256(), 0, None, None
            for raw in proc.stdout:
                line = raw.rstrip(b"\n")
                if n:
                    sha.update(b"\n")
                sha.update(line)
                n += 1
                if first is None:
                    first = line[:200].decode("utf-8", "replace")
                last = line
            if proc.wait() != 0:
                raise RuntimeError(f"tabix failed on {path} {region}")
            entry["regions"][region] = {
                "lines": n,
                "sha256": sha.hexdigest(),
                "first": first,
                "last": last[:200].decode("utf-8", "replace") if last is not None else None,
            }
        out[os.path.basename(path)] = entry
    json.dump(out, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
