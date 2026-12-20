// A bgzipped VCF opened with its tabix index: the coordinate box reads a
// region from its place in the file, and goes back to the preview.
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { vcfWithIndex } = require('../helpers/tabix-build.js');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const made = vcfWithIndex(['chr1', 'chr2'], 60000, 40);

async function openBoth(page, files) {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles(files);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}
const gz = { name: 'big.vcf.gz', mimeType: 'application/gzip', buffer: made.gz };
const tbi = { name: 'big.vcf.gz.tbi', mimeType: 'application/octet-stream', buffer: made.tbi };

test('a region is read through the index, and the preview comes back', async ({ page }) => {
  await openBoth(page, [gz, tbi]);
  await expect(page.locator('.vw-preview-banner')).toBeVisible();
  const box = page.getByLabel('Go to a place or region');
  await box.fill('chr2:1000000-1004000');
  await box.press('Enter');
  const want = made.lines.filter((l) => l.name === 'chr2' && l.end > 999999 && l.beg < 1004000).length;
  await expect(page.locator('.vw-bam-bar')).toContainText(`${want} lines overlap chr2:1,000,000-1,004,000, read through the index`);
  await expect(page.locator('#vw-count-chip')).toContainText(String(want));
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('chr2');
  await page.getByRole('button', { name: 'Back to the start of the file' }).click();
  await expect(page.locator('.vw-bam-bar')).toHaveCount(0);
  await expect(page.locator('.vw-preview-banner')).toBeVisible();
});

test('an index opened after its file joins it', async ({ page }) => {
  await openBoth(page, [gz]);
  await page.locator('#vw-file-input').setInputFiles([tbi]);
  await expect(page.getByRole('status').filter({ hasText: 'Index added to big.vcf' })).toBeVisible();
  const box = page.getByLabel('Go to a place or region');
  await box.fill('chr1');
  await box.press('Enter');
  await expect(page.locator('.vw-bam-bar')).toContainText('60,000 lines overlap chr1, read through the index');
});

test('an index with no file to go with says so', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([tbi]);
  await expect(page.locator('#vw-file-error')).toContainText('An index without its file');
});
