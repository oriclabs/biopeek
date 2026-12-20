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

// The zstd library's level-19 frame of 60 BED lines (as in tests/unit/parquet.test.js)
const FRAME = '28b52ffd60d503e50700b6902311b0577380546b307425222db4e44ce4a84b1f001c001d00fc33be5dfc0a04f881965f223ecdf047842f11fc003c300c08bc9c71280802fc9085bfdc995505821f8806bf147c8a09fe84045f22821f71f08f0bcfc8f06562f8310fffb933ab0a083f20157e85844f32c21f11e18b84047766556ddbb66ddbde995511111111111111dd9955cd74f81d1a3ecd0c0f70a891b8a189f70d905baa0d1050621454e60ee9d63a25c7824406f408240d3319d02390a20820b7a0a4c0352d3c819302d7b4f004de5b229ca3ca69c9955ed9b99a63562425577ea64e6e5926ca362f52810877acc8d8a478b100e1c6b0e7458e629f8bd4a3916c9a47aa';

test('a .zst file opens as the file inside it', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([{ name: 'genes.bed.zst', mimeType: 'application/zstd', buffer: Buffer.from(FRAME, 'hex') }]);
  await expect(page.locator('#vw-format-chip')).toHaveText('BED');
  await expect(page.locator('.vw-tab').first()).toContainText('genes.bed');
  await expect(page.getByText('60 records').first()).toBeVisible();
  await page.locator('#vw-file-input').setInputFiles([{ name: 'cut.bed.zst', mimeType: 'application/zstd', buffer: Buffer.from(FRAME, 'hex').subarray(0, 120) }]);
  await expect(page.getByText('Could not decompress this Zstandard file')).toBeVisible();
});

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
