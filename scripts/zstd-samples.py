"""Zstandard samples for check-zstd.mjs: each input compressed at several
levels by the zstd reference library (python-zstandard).

python -I scripts/zstd-samples.py <out folder> <input file> ...
Writes <name>.<level>.zst and <name>.raw (the first 8 MB of each input),
plus generated inputs: random bytes, one repeated byte, short repeats.
"""
import os, random, sys
import zstandard as zstd

out = sys.argv[1]
inputs = {}
for p in sys.argv[2:]:
    with open(p, "rb") as f: inputs[os.path.basename(p)] = f.read(8 << 20)
rnd = random.Random(7)
inputs["random"] = bytes(rnd.getrandbits(8) for _ in range(300000))
inputs["one-byte"] = b"A" * 500000
inputs["repeats"] = b"".join(rnd.choice([b"ACGT", b"TTAGGG", b"N" * 37, b"\n", b"chr1\t"]) for _ in range(200000))
inputs["empty"] = b""
inputs["tiny"] = b"x"
for name, data in inputs.items():
    with open(os.path.join(out, name + ".raw"), "wb") as f: f.write(data)
    for level in (1, 3, 9, 19, 22, -5):
        c = zstd.ZstdCompressor(level=level, write_checksum=True, write_content_size=level != 9).compress(data)
        with open(os.path.join(out, "%s.%d.zst" % (name, level)), "wb") as f: f.write(c)
    # A stream without a size, written in pieces (several frames' worth of blocks)
    w = zstd.ZstdCompressor(level=3).compressobj()
    c = b"".join(w.compress(data[i:i + 70000]) for i in range(0, len(data), 70000)) + w.flush()
    with open(os.path.join(out, name + ".stream.zst"), "wb") as f: f.write(c)
    print(name, len(data))
