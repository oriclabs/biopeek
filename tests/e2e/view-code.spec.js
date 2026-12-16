// @ts-check
// "Copy .bl" gives the records the table shows, in its order: each view
// below is set on a real file, its code is run with the BioLang CLI, and
// the records it prints are compared with the table's, one by one.
// The CLI is BIOLANG_CLI, else `bl` on PATH; CI installs a pinned release.
const { test, expect } = require('@playwright/test');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer, loadFixture } = require('./helpers');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const BL = process.env.BIOLANG_CLI || 'bl';
const haveBl = spawnSync(BL, ['--version'], { encoding: 'utf8' }).status === 0;

// Each case: the file, the view, and the columns that name a record, as the
// table holds them and as BioLang reads them.
const CASES = [
  {
    name: 'VCF: six allowed FILTER values, sorted by ALT descending then POS',
    file: 'sample.vcf',
    view: { filters: [{ col: 6, values: ['PASS', 'LowQual', 'q10', 'x1', 'x2', 'x3'] }], sort: [{ col: 4, asc: false }, { col: 1, asc: true }] },
    key: [0, 1], bl: 'str(r.chrom) + ":" + str(r.pos)',
  },
  {
    name: 'VCF: a region, sorted by QUAL descending',
    file: 'sample.vcf',
    view: { region: { col: 0, name: 'chr1', start: 10000, end: 20000 }, sort: [{ col: 5, asc: false }] },
    key: [0, 1], bl: 'str(r.chrom) + ":" + str(r.pos)',
  },
  {
    name: 'VCF: grouped by CHROM, POS descending within each',
    file: 'sample.vcf',
    view: { groupBy: 0, sort: [{ col: 1, asc: false }] },
    key: [0, 1], bl: 'str(r.chrom) + ":" + str(r.pos)',
  },
  {
    name: 'GFF: types filtered, sorted by type then start descending',
    file: 'sample.gff',
    view: { filters: [{ col: 2, values: ['gene', 'exon', 'CDS'] }], sort: [{ col: 2, asc: true }, { col: 3, asc: false }] },
    key: [0, 3, 2], bl: 'str(r.seqid) + ":" + str(r.start) + ":" + str(r["type"])',
  },
  {
    name: 'SAM: a region (by CIGAR span), sorted by QNAME descending',
    file: 'sample.sam',
    view: { region: { col: 2, name: 'chr1', start: 10040, end: 15000 }, sort: [{ col: 0, asc: false }, { col: 1, asc: true }] },
    key: [0, 1], bl: 'str(r.qname) + ":" + str(r.flag)',
  },
  {
    name: 'BED: strand filter, sorted by name descending',
    file: 'sample.bed',
    view: { filters: [{ col: 5, values: ['+'] }], sort: [{ col: 3, asc: false }] },
    key: [0, 1], bl: 'str(r.chrom) + ":" + str(r.start)',
  },
  {
    name: 'CSV: text sort with mixed case, and a search',
    file: 'sample.csv',
    view: { search: 'chr', sort: [{ col: 1, asc: false }] },
    key: [0], bl: 'str(r.gene_id)',
  },
  {
    name: 'TSV: numeric sort descending',
    file: 'sample.tsv',
    view: { sort: [{ col: 8, asc: false }] },
    key: [0], bl: 'str(r.id)',
  },
  {
    name: 'FASTA: sorted by description',
    file: 'sample.fasta',
    view: { sort: [{ col: 1, asc: true }] },
    key: [0], bl: 'str(r.id)',
  },
];

test.describe('Copy .bl reproduces the view', () => {
  test.skip(!haveBl && !process.env.CI, 'BioLang CLI not found: set BIOLANG_CLI');

  for (const c of CASES) {
    test(c.name, async ({ page }) => {
      await openViewer(page);
      await loadFixture(page, c.file);
      const got = await page.evaluate((v) => {
        // @ts-ignore
        window.BioPeekView.apply(v);
        // @ts-ignore
        return { shown: window.BioPeekView.shown(), made: window.BioPeekView.code(), view: window.BioPeekView.describe() };
      }, c.view);
      expect(got.made.notes).toEqual([]);
      const expected = await page.evaluate(({ shown, key }) => {
        // The record cells, read from the export the table itself uses.
        // @ts-ignore
        const cells = window.BioPeekView.cells(shown, key);
        return cells.map((r) => r.join(':'));
      }, { shown: got.shown, key: c.key });

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-bl-'));
      fs.copyFileSync(path.join(FIXTURES, c.file), path.join(dir, c.file));
      const script = got.made.code + '\ndata |> each(|r| println(' + c.bl + '))\n';
      fs.writeFileSync(path.join(dir, 'view.bl'), script);
      const run = spawnSync(BL, ['run', 'view.bl'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', DO_NOT_TRACK: '1' } });
      fs.rmSync(dir, { recursive: true, force: true });
      expect(run.status, script + '\n' + run.stderr + run.stdout).toBe(0);
      const printed = run.stdout.split(/\r?\n/).filter((l) => l && !/^(▶|✓|  compute backend)/.test(l));
      expect(printed, script).toEqual(expected);
      expect(expected.length).toBeGreaterThan(0);
    });
  }
});
