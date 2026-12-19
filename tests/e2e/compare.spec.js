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
