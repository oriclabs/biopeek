"""Every cell of every sheet of Excel workbooks, as openpyxl reads them.

    python -I scripts/xlsx-reference.py FILE.xlsx... > xlsx-reference.json

openpyxl (load_workbook, data_only=True: a formula's cached value) gives
each cell's value: numbers, text, booleans, errors such as #N/A, and
dates or times for cells with a date format. Each is written as BioPeek
shows it: TRUE/FALSE, dates as YYYY-MM-DD, with the time when it is not
midnight, a time alone as HH:MM:SS. For each sheet: its name, the cells
that are not empty as [row, column, value] (0-based), and the sha256 of
that list. openpyxl reads no sheets from a Strict Open XML workbook
(conformance="strict"); for one, the cells come from the sheet XML read
here with ElementTree (shared strings, inline strings, numbers, booleans,
errors; no dates, so a Strict file with date cells is reported). scripts/
check-xlsx.mjs compares BioPeek's xlsx.js with this.
"""

import datetime as dt
import hashlib
import json
import os
import sys

import re
import zipfile
import xml.etree.ElementTree as ET

import openpyxl


def shown(v):
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, dt.datetime):
        s = v.strftime("%Y-%m-%d")
        if (v.hour, v.minute, v.second, v.microsecond) != (0, 0, 0, 0):
            s += v.strftime(" %H:%M:%S")
            if v.microsecond:
                s += ".%03d" % round(v.microsecond / 1000)
        return s
    if isinstance(v, dt.date):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, dt.time):
        return v.strftime("%H:%M:%S")
    if isinstance(v, dt.timedelta):
        return "timedelta " + str(v.total_seconds())
    if isinstance(v, (int, float)):
        return float(v)
    return str(v)


def local(tag):
    return tag.split("}")[-1]


def strict_cells(path):
    """The cells of a Strict Open XML workbook, from its XML."""
    z = zipfile.ZipFile(path)
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")):
            shared.append("".join(t.text or "" for t in si.iter() if local(t.tag) == "t" and not any(local(p.tag) == "rPh" for p in si if t in list(p.iter()))))
    sheets = []
    for sh in wb.iter():
        if local(sh.tag) != "sheet":
            continue
        rid = next(v for k, v in sh.attrib.items() if local(k) == "id")
        target = rels[rid].lstrip("/")
        target = target if target.startswith("xl/") else "xl/" + target
        cells = []
        for c in ET.fromstring(z.read(target)).iter():
            if local(c.tag) != "c":
                continue
            ref = c.get("r")
            col = 0
            for ch in re.match(r"[A-Z]+", ref).group(0):
                col = col * 26 + ord(ch) - 64
            row = int(re.search(r"\d+", ref).group(0)) - 1
            t = c.get("t", "n")
            v = next((x.text for x in c if local(x.tag) == "v"), None)
            if t == "s":
                val = shared[int(v)]
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter() if local(x.tag) == "t")
            elif t == "b":
                val = "TRUE" if v == "1" else "FALSE"
            elif t in ("str", "e"):
                val = v or ""
            elif v is None:
                continue
            else:
                val = float(v)
            if val == "":
                continue
            cells.append([row, col - 1, val])
        cells.sort()
        sheets.append((sh.get("name"), cells))
    return sheets


def describe(path):
    out = {"file": os.path.basename(path), "sheets": []}
    with zipfile.ZipFile(path) as z:
        if b'conformance="strict"' in z.read("xl/workbook.xml")[:4000]:
            out["reader"] = "ElementTree (openpyxl reads no sheets from Strict Open XML)"
            for name, cells in strict_cells(path):
                out["sheets"].append({"name": name, "cells": len(cells), "sha256": hashlib.sha256(json.dumps(cells).encode()).hexdigest(), "sample": cells[:3], "list": cells})
            return out
    try:
        wb = openpyxl.load_workbook(path, data_only=True, read_only=False)
    except Exception as e:  # recorded, not fatal
        out["error"] = f"{type(e).__name__}: {e}"
        return out
    for ws in wb.worksheets:
        cells = []
        for row in ws.iter_rows():
            for c in row:
                if c.value is None or c.value == "":
                    continue
                cells.append([c.row - 1, c.column - 1, shown(c.value)])
        cells.sort()
        out["sheets"].append({
            "name": ws.title, "cells": len(cells),
            "sha256": hashlib.sha256(json.dumps(cells).encode()).hexdigest(),
            "sample": cells[:3], "list": cells if len(cells) <= 200000 else None,
        })
    return out


if __name__ == "__main__":
    print(json.dumps([describe(p) for p in sys.argv[1:]]))
