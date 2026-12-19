// Parquet: a table from the file's row groups, whole-file figures from its
// footer, and the schema in Raw. Values are checked in
// tests/unit/parquet.test.js and against pyarrow in scripts/check-parquet.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer } = require('./helpers');
const { parquet } = require('../helpers/parquet-build.js');

const file = () => ({
  name: 'genes.parquet', mimeType: 'application/octet-stream',
  buffer: parquet([
    { name: 'gene', type: 'string', values: ['TP53', 'BRCA1', 'MYC', 'EGFR'] },
    { name: 'start', type: 'int64', values: [7668402, 43044295, 127735434, 55019017] },
    { name: 'score', type: 'double', optional: true, values: [1.5, null, -0.25, null] }
  ], { codec: 'snappy' })
});

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a Parquet file opens as a table, with its footer\'s figures and schema', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([file()]);
  await expect(page.locator('#vw-format-chip')).toHaveText('Parquet');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(4);
  await expect(page.locator('.vw-table tbody')).toContainText('127,735,434');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Rows (whole file)' })).toContainText('4');
  await expect(page.locator('.vw-stat-card', { hasText: 'Compression' })).toContainText('Snappy');
  await expect(page.locator('.vw-stat-card', { hasText: 'Columns with empty cells' })).toContainText('1 of 3');
  await expect(page.locator('.vw-stat-card', { hasText: 'score (mean)' })).toContainText('0.63');
  await page.locator('#vw-view-raw').click();
  await expect(page.locator('#vw-content')).toContainText('score\tDOUBLE\t2 empty');
});
