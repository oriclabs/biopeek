table narrowPeak
"BED6+4 peaks"
(
    string chrom;        "Sequence name"
    uint   chromStart;   "Start, 0-based"
    uint   chromEnd;     "End"
    string name;         "Name"
    uint   score;        "Score 0-1000"
    char[1]  strand;     "Strand"
    float  signalValue;  "Enrichment"
    float  pValue;       "-log10 p"
    float  qValue;       "-log10 q"
    int   peak;          "Summit offset"
)
