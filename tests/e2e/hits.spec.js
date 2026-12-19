// PAF and BLAST tabular files: their tables, figures and charts. The
// figures are checked in tests/unit/hits.test.js and against paftools.js,
// pandas and BLAST in scripts/check-hits.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer, lowContrastText, setTheme } = require('./helpers');

const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const PAF = text('a.paf', 'q1\t1000\t0\t600\t+\tt1\t5000\t100\t700\t580\t605\t60\ttp:A:P\tNM:i:25\ts2:i:10\tcg:Z:300M3I297M2D\n' +
  'q1\t1000\t500\t900\t-\tt1\t5000\t2000\t2400\t390\t400\t60\ttp:A:P\tNM:i:10\ts2:i:0\tcg:Z:400M\n');
const BLAST = text('hits.txt', '# BLASTN 2.17.0+\n# Query: q1\n# Database: db\n# Fields: query acc.ver, subject acc.ver, % identity, alignment length, mismatches, gap opens, q. start, q. end, s. start, s. end, evalue, bit score\n# 1 hits found\n' +
  'q1\ts1\t99.5\t200\t1\t0\t1\t200\t11\t210\t1e-100\t370\n# BLAST processed 1 queries\n');

async function open(page, file) {
  await page.locator('#vw-file-input').setInputFiles([file]);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a PAF file: named columns with its tags, paftools figures and a dot plot', async ({ page }) => {
  await open(page, PAF);
  await expect(page.locator('#vw-format-chip, .vw-format-chip').first()).toHaveText('PAF');
  await expect(page.locator('.vw-table thead')).toContainText('tstart');
  await expect(page.locator('.vw-table thead')).toContainText('cg');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Query bases covered by primary alignments' })).toContainText('900 (90.00%)');
  await expect(page.locator('.vw-stat-card', { hasText: 'Dot plot' }).locator('svg')).toBeVisible();
  for (const dark of [true, false]) {
    await setTheme(page, dark);
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  }
  await expect(page.locator('#vw-view-scatter')).toBeVisible();
});

test('BLAST -outfmt 7, whatever its name: columns from its Fields line, and its own counts agree', async ({ page }) => {
  await open(page, BLAST);
  await expect(page.locator('.vw-table thead')).toContainText('pident');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Hits per query against BLAST' })).toContainText('Agree for all 1 queries');
  await expect(page.locator('.vw-stat-card', { hasText: '% identity of each hit' })).toBeVisible();
});
