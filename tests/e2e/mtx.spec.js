// 10x count matrices: the matrix with its barcodes and features becomes
// one tab, a row per cell. The figures are checked in tests/unit/mtx.test.js
// and against SciPy and 10x's own summary in scripts/check-mtx.mjs.
const { test, expect } = require('@playwright/test');
const zlib = require('node:zlib');
const { openViewer } = require('./helpers');

// Four genes (one mitochondrial, one ribosomal) by three cells
const MATRIX = '%%MatrixMarket matrix coordinate integer general\n%metadata_json: {}\n4 3 6\n1 1 5\n2 1 5\n3 2 2\n4 2 8\n1 3 1\n3 3 3\n';
const files = () => [
  { name: 'matrix.mtx.gz', mimeType: 'application/gzip', buffer: zlib.gzipSync(MATRIX) },
  { name: 'barcodes.tsv.gz', mimeType: 'application/gzip', buffer: zlib.gzipSync('AAAC-1\nAAAG-1\nAAAT-1\n') },
  { name: 'features.tsv.gz', mimeType: 'application/gzip', buffer: zlib.gzipSync('ENSG1\tCD3E\tGene Expression\nENSG2\tMT-CO1\tGene Expression\nENSG3\tRPL13\tGene Expression\nENSG4\tMS4A1\tGene Expression\n') }
];

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a matrix with its barcodes and features opens as one tab, a row per cell', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles(files());
  await expect(page.locator('#vw-format-chip')).toHaveText('10x matrix');
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(3);
  await expect(page.locator('.vw-table thead')).toContainText('pct_counts_mt');
  // Cell 1: CD3E 5 and MT-CO1 5, so 50% mitochondrial
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('AAAC-1');
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('50');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Non-zero entries' })).toContainText('6');
  await expect(page.locator('.vw-stat-card', { hasText: 'Median counts per cell' })).toContainText('10');
  await expect(page.getByText('Genes with the most counts')).toBeVisible();
  await expect(page.locator('#vw-view-scatter')).toBeVisible();
});

test('a matrix alone names cells by number and says what to add', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([files()[0]]);
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('cell 1');
  await expect(page.getByText('Open barcodes.tsv(.gz) together with the matrix').first()).toBeVisible();
});
