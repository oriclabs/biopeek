"""Parquet tables for check-parquet.mjs, written by pyarrow from real files
with each compression and encoding BioPeek reads.

python -I scripts/parquet-samples.py <out folder> <gene_info.tsv> <gff3>
"""
import os, sys
import pyarrow as pa, pyarrow.csv as pcsv, pyarrow.parquet as pq, pyarrow.compute as pc

out, gene_info, gff = sys.argv[1:4]
genes = pcsv.read_csv(gene_info, parse_options=pcsv.ParseOptions(delimiter="\t"))
genes = genes.rename_columns([c.lstrip("#") for c in genes.column_names])
# Missing values are "-" in gene_info: empty cells, so nulls are tested
genes = pa.table({c: pc.if_else(pc.equal(genes[c].cast(pa.string()), "-"), None, genes[c]) if genes[c].type == pa.string() else genes[c] for c in genes.column_names})
names = ["seqid", "source", "type", "start", "end", "score", "strand", "phase", "attributes"]
feats = pcsv.read_csv(gff, read_options=pcsv.ReadOptions(column_names=names), parse_options=pcsv.ParseOptions(delimiter="\t", invalid_row_handler=lambda r: "skip"),
                      convert_options=pcsv.ConvertOptions(column_types={"seqid": pa.string(), "score": pa.string(), "phase": pa.string()}))
feats = feats.filter(pc.invert(pc.starts_with(feats["seqid"], "#")))
feats = feats.append_column("length", pc.add(pc.subtract(feats["end"], feats["start"]), 1).cast(pa.int32()))
feats = feats.append_column("gc", pc.divide(pc.cast(feats["start"], pa.float64()), 1e7))
feats = feats.append_column("tags", pc.split_pattern(pc.utf8_slice_codeunits(feats["attributes"], 0, 40), ";"))
feats = feats.append_column("when", pa.array([1700000000000000 + i * 1234567 for i in range(feats.num_rows)], pa.timestamp("us")))

def write(t, name, **kw):
    pq.write_table(t, os.path.join(out, name + ".parquet"), **kw)
    print(name, t.num_rows)

for codec in ("none", "snappy", "gzip", "zstd", "lz4", "brotli"):
    write(genes, "gene_info." + codec, compression=codec, row_group_size=50000)
write(genes, "gene_info.plain", compression="snappy", use_dictionary=False)
write(genes, "gene_info.v2", compression="zstd", data_page_version="2.0", data_page_size=65536)
write(feats, "chr22_gff.snappy", compression="snappy", row_group_size=40000)
write(feats, "chr22_gff.zstd19", compression="zstd", compression_level=19)
write(feats, "chr22_gff.delta", compression="none", use_dictionary=False,
      column_encoding={"start": "DELTA_BINARY_PACKED", "end": "DELTA_BINARY_PACKED", "attributes": "DELTA_BYTE_ARRAY", "type": "DELTA_LENGTH_BYTE_ARRAY", "gc": "BYTE_STREAM_SPLIT"})
