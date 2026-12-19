// Excel workbooks: a sheet as a table, and the list of sheets. Cells are
// checked in tests/unit/xlsx.test.js and against openpyxl in
// scripts/check-xlsx.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer } = require('./helpers');
const { xlsx } = require('../helpers/xlsx-build.js');

const book = () => ({
  name: 'results.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  buffer: xlsx([
    { name: 'About', rows: [] },
    { name: 'DE genes', rows: [['gene', 'log2fc', 'padj', 'when'], ['TP53', '1.5', 0.001, { date: 45000 }], ['BRCA1', '-2', 0.02, { date: 45001 }], ['MYC', '0.3', 0.5, { date: 45002 }]] },
    { name: 'Samples', rows: [['sample', 'group'], ['s1', 'ctrl'], ['s2', 'treated']] }
  ])
});

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a workbook opens at its first sheet with cells, with a list to change sheet', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([book()]);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await expect(page.locator('#vw-format-chip')).toHaveText('XLSX');
  await expect(page.getByLabel('Sheet of the workbook')).toHaveValue('1');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(3);
  await expect(page.locator('.vw-table tbody')).toContainText('2023-03-15');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Columns of numbers saved as text' })).toContainText('1 (read as numbers)');
  await expect(page.locator('.vw-stat-card', { hasText: 'log2fc (mean)' })).toContainText('-0.07');
  await page.locator('#vw-view-table').click();
  await page.getByLabel('Sheet of the workbook').selectOption('2');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
  await expect(page.locator('.vw-table thead')).toContainText('group');
  await expect(page.getByLabel('Sheet of the workbook')).toBeFocused();
  await expect(page.locator('#vw-view-scatter')).toBeHidden();
});

test('an old .xls is turned away with what to do', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([{ name: 'old.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('PK\x03\x04rest') }]);
  await expect(page.getByText('Save this one as .xlsx (or CSV) in Excel')).toBeVisible();
});
