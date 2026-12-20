"""Every value of Parquet files as pyarrow reads it, for check-parquet.mjs.

python -I scripts/parquet-reference.py <folder> ...  (needs pyarrow)

Writes <file>.ref.json beside each .parquet: the row count, row groups,
footer null counts, and each column's cells written as BioPeek shows them
(struct fields as "a.b", lists as "[a, b]", times as "YYYY-MM-DD HH:MM:SS").
Columns BioPeek does not show (maps, lists of lists or of records) are left
out and listed.
"""
import base64, datetime, decimal, json, math, os, sys
import pyarrow as pa, pyarrow.parquet as pq, pyarrow.types as T

UNITS = {"s": 1, "ms": 1000, "us": 10**6, "ns": 10**9}

def stamp(v, unit):
    per = UNITS[unit]
    secs, frac = divmod(v, per)
    d = datetime.datetime(1970, 1, 1) + datetime.timedelta(seconds=secs)
    s = d.strftime("%Y-%m-%d %H:%M:%S")
    if d.year < 1000: s = "%04d" % d.year + s[s.index("-"):]
    return s + ("." + str(frac).rjust(len(str(per)) - 1, "0") if frac else "")

def clock(v, unit):
    per = UNITS[unit]
    secs, frac = divmod(v, per)
    s = "%02d:%02d:%02d" % (secs // 3600, secs // 60 % 60, secs % 60)
    return s + ("." + str(frac).rjust(len(str(per)) - 1, "0") if frac else "")

def num(x):
    if isinstance(x, float):
        if math.isnan(x): return "NaN"
        if math.isinf(x): return "Infinity" if x > 0 else "-Infinity"
        return x
    if isinstance(x, int) and abs(x) > 2**53 - 1: return str(x)
    return x

def js(x):
    # A number written as JavaScript's String() writes it, inside lists
    if isinstance(x, str): return x
    if isinstance(x, float) and x.is_integer() and abs(x) < 1e21: return str(int(x))
    return str(x)

def raw(b):
    try: return b.decode("utf-8")
    except UnicodeDecodeError: return "0x" + b.hex()

def cells(arr):
    t = arr.type
    if T.is_timestamp(t) or T.is_time(t):
        ints = arr.cast(pa.int64()).to_pylist()
        f = stamp if T.is_timestamp(t) else clock
        return ["" if v is None else f(v, t.unit) for v in ints]
    if T.is_date32(t):
        return ["" if v is None else v.isoformat() for v in arr.to_pylist()]
    if T.is_boolean(t):
        return ["" if v is None else ("true" if v else "false") for v in arr.to_pylist()]
    if T.is_decimal(t):
        return ["" if v is None else num(float(v)) for v in arr.to_pylist()]
    if T.is_binary(t) or T.is_large_binary(t) or T.is_fixed_size_binary(t):
        return ["" if v is None else raw(v) for v in arr.to_pylist()]
    if T.is_float16(t):
        return ["" if v is None else num(float(v)) for v in arr.to_pylist()]
    if T.is_list(t) or T.is_large_list(t):
        out = []
        for i in range(len(arr)):
            if not arr[i].is_valid: out.append(""); continue
            inner = cells(arr[i].values)
            out.append("[" + ", ".join("null" if (v == "" and not arr[i].values[k].is_valid) else js(v) for k, v in enumerate(inner)) + "]")
        return out
    if T.is_dictionary(t):
        return cells(arr.cast(t.value_type))
    return ["" if v is None else num(v) for v in arr.to_pylist()]

def shown(t):
    if T.is_map(t): return "a map"
    if T.is_list(t) or T.is_large_list(t):
        v = t.value_type
        if T.is_list(v) or T.is_large_list(v): return "a list of lists"
        if T.is_struct(v) or T.is_map(v): return "a list of records"
    return None

def flat(table):
    cols, skipped = [], {}
    def walk(name, arr):
        t = arr.type
        if T.is_struct(t):
            for k in range(t.num_fields):
                walk(name + "." + t.field(k).name, pa.chunked_array([c.field(k) for c in arr.chunks], type=t.field(k).type))
            return
        why = shown(t)
        if why: skipped[name] = why
        else: cols.append((name, arr))
    for name, arr in zip(table.column_names, table.columns):
        walk(name, arr)
    return cols, skipped

def main():
    for root in sys.argv[1:]:
        for dirpath, _, names in os.walk(root):
            for n in sorted(names):
                if not n.endswith(".parquet"): continue
                p = os.path.join(dirpath, n)
                out = {"file": n}
                try:
                    f = pq.ParquetFile(p)
                    md = f.metadata
                    out["rows"], out["row_groups"] = md.num_rows, md.num_row_groups
                    table = f.read()
                    cols, skipped = flat(table)
                    out["columns"] = [c for c, _ in cols]
                    out["skipped"] = skipped
                    out["cells"] = [cells(pa.concat_arrays(a.chunks) if a.num_chunks != 1 else a.chunk(0)) for _, a in cols]
                    out["codecs"] = sorted({md.row_group(g).column(c).compression for g in range(md.num_row_groups) for c in range(md.num_columns)})
                except Exception as e:
                    out["error"] = "%s: %s" % (type(e).__name__, e)
                with open(p + ".ref.json", "w", encoding="utf-8") as fh:
                    json.dump(out, fh)
                print(n, out.get("rows"), "error" if "error" in out else "ok", out.get("error", "")[:100])

main()
