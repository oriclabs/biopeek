// @ts-check
// Files open as the right format: a table named .tsv stays a table even when
// its columns look like SAM, a .vcf.bgz is a VCF, a two-column CSV is a table.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { openViewer } = require('./helpers');

const FIX = path.join(__dirname, '..', 'fixtures');
let dir;
test.beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-sniff-')); });
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function open(page, file) {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file);
  await page.waitForSelector('.vw-table tbody tr', { timeout: 15000 });
}

test('a wide numeric table named .tsv opens as TSV, not SAM', async ({ page }) => {
  await open(page, path.join(FIX, 'sniff', 'wide-table.tsv'));
  await expect(page.locator('#vw-format-chip')).toContainText(/TSV/i);
});

test('a .vcf.bgz opens as VCF', async ({ page }) => {
  const f = path.join(dir, 'calls.vcf.bgz');
  fs.writeFileSync(f, zlib.gzipSync(fs.readFileSync(path.join(FIX, 'sample.vcf'))));
  await open(page, f);
  await expect(page.locator('#vw-format-chip')).toContainText(/VCF/i);
});

test('a two-column CSV with no known extension opens as a table', async ({ page }) => {
  const f = path.join(dir, 'de.out');
  fs.copyFileSync(path.join(FIX, 'sniff', 'two-col.txt'), f);
  await open(page, f);
  await expect(page.locator('#vw-format-chip')).toContainText(/CSV/i);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
});
