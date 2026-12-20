// The Compare view: open files side by side, their figures in one table,
// FastQC's charts overlaid for FASTQ, and a common number column otherwise.
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const FIX = path.resolve(__dirname, '..', 'fixtures');
const fastq = (name, reads) => ({ name, mimeType: 'text/plain',
  buffer: Buffer.from(reads.map((s, i) => `@r${i}\n${s}\n+\n${'I'.repeat(s.length)}\n`).join('')) });

test('two FASTQ files: figures, FastQC charts and the files chosen', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([
    fastq('a.fastq', ['ACGTACGTAC', 'ACGTACGTAC', 'GGGGCCCCAA', 'TTAGATCGGAAGAGTT']),
    fastq('b.fastq', ['AAAAACCCCC', 'CCCCCGGGGG'])
  ]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.locator('#vw-view-compare').click();
  const view = page.locator('.vw-compare');
  await expect(view.locator('thead th').nth(1)).toContainText('a.fastq');
  await expect(view.locator('thead th').nth(1)).toContainText('whole file');
  await expect(view.locator('thead th').nth(2)).toContainText('b.fastq');
  for (const title of ['Mean quality by position', 'GC content of each read', 'Read length', 'Duplication levels', "Adapter content (each file's highest)", 'FastQC figures']) {
    await expect(view.locator('.vw-stat-label', { hasText: title })).toHaveCount(1);
  }
  const figures = view.locator('.vw-stat-card', { hasText: 'FastQC figures' });
  await expect(figures.locator('tr', { hasText: 'Deduplicated' })).toContainText('75.00%');
  await expect(figures.locator('tr', { hasText: 'Deduplicated' })).toContainText('100.00%');
  await expect(figures.locator('tr', { hasText: 'Illumina Universal Adapter' })).toContainText('25.00%');
  // one file only: nothing to compare
  await view.getByLabel('b.fastq').uncheck();
  await expect(view.locator('.vw-compare-note')).toContainText('Tick two files or more');
  await view.getByLabel('b.fastq').check();
  await expect(view.locator('.vw-compare-table').first()).toBeVisible();
});

test('BED files: a number column on common bins, and the way in from Stats', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([path.join(FIX, 'sample.bed'), path.join(FIX, 'sample.narrowPeak')]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.locator('#vw-view-stats').click();
  await page.getByRole('button', { name: 'Compare them side by side' }).click();
  const view = page.locator('.vw-compare');
  await expect(view.getByLabel('Distribution of')).toHaveValue('~size');
  await expect(view.locator('.vw-stat-label', { hasText: 'Interval size (end - start)' })).toHaveCount(1);
  await expect(view.locator('.vw-compare-legend li')).toHaveCount(2);
  await page.keyboard.press('1');
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await page.keyboard.press('9');
  await expect(view).toBeVisible();
});

const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const VH = '##fileformat=VCFv4.2\n##contig=<ID=1,length=1000>\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n';

test('two VCFs: shared and own records as bcftools isec gives them, each set opens as a tab', async ({ page }) => {
  await page.goto(WEB_URL);
  // ALT order and case do not matter; A>G and A>G,C are not the same record
  await page.locator('#vw-file-input').setInputFiles([
    text('a.vcf', VH + '1\t100\t.\tA\tG,T\t.\t.\t.\n1\t200\t.\tA\tG\t.\t.\t.\n1\t300\t.\tAC\tA\t.\t.\t.\n1\t400\t.\tA\tG\t.\t.\t.\n1\t400\t.\tA\tC\t.\t.\t.\n1\t500\t.\ta\tg\t.\t.\t.\n'),
    text('b.vcf', VH + '1\t100\t.\tA\tT,G\t.\t.\t.\n1\t200\t.\tA\tG,C\t.\t.\t.\n1\t300\t.\tAC\tA\t.\t.\t.\n1\t400\t.\tA\tC\t.\t.\t.\n1\t500\t.\tA\tG\t.\t.\t.\n')
  ]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.locator('#vw-view-compare').click();
  const overlap = page.locator('.vw-overlap');
  await expect(overlap.locator('tr', { hasText: 'In the other file too' })).toContainText('4 (66.7%)');
  await expect(overlap.locator('tr', { hasText: 'In the other file too' })).toContainText('4 (80.0%)');
  await expect(overlap.locator('tr', { hasText: 'Only in this file' })).toContainText('2 (33.3%)');
  await overlap.locator('tr', { hasText: 'Only in this file' }).locator('td').nth(1).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.vw-tab')).toHaveCount(3);
  await expect(page.locator('.vw-tab').nth(2)).toContainText('a.only.vcf');
  await page.locator('#vw-view-table').click();
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
});

test('two interval files: bedtools intersect and jaccard figures', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([
    text('a.bed', 'c\t10\t20\ta1\nc\t20\t20\ta2\nc\t30\t30\ta3\nc\t40\t50\ta4\nc\t60\t70\ta5\n'),
    text('b.bed', 'c\t20\t30\tb1\nc\t35\t35\tb2\nc\t45\t45\tb3\nc\t70\t80\tb4\nc\t15\t15\tb5\n')
  ]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.keyboard.press('9');
  const overlap = page.locator('.vw-overlap');
  // the same as bedtools 2.31.1 on these files (0-length intervals included)
  await expect(overlap.locator('tr', { hasText: 'Overlapping the other file' })).toContainText('4 (80.0%)');
  await expect(overlap.locator('tr', { hasText: 'Overlapping the other file' })).toContainText('3 (60.0%)');
  await expect(overlap.locator('.vw-overlap-jaccard')).toContainText('Jaccard 0.113208: 6 bases covered by both, of 53');
  await expect(overlap.locator('.vw-overlap-jaccard')).toContainText('4 overlapping pieces');
});

test('two tables: rows by a key column, which can be changed', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([
    text('a.csv', 'gene,score\nTP53,1\nBRCA1,2\nEGFR,3\n'),
    text('b.csv', 'symbol,gene,score\nx,EGFR,5\ny,KRAS,6\n')
  ]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.keyboard.press('9');
  const overlap = page.locator('.vw-overlap');
  await expect(overlap.locator('tr', { hasText: 'In the other file too' })).toContainText('1 (33.3%)');
  await expect(overlap.locator('tr', { hasText: 'In the other file too' })).toContainText('1 (50.0%)');
  await overlap.getByLabel('Key of b.csv').selectOption('symbol');
  await expect(page.locator('.vw-overlap tr', { hasText: 'In the other file too' })).toContainText('0 (0.0%)');
});
