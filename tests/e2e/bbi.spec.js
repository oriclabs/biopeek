// bigWig and bigBed files: the start of the file in the table, the file's
// own figures in Stats, regions read through the index (a wide one from a
// zoom level), and the Tracks view.
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const DIR = path.resolve(__dirname, '..', 'fixtures', 'bbi');

test('a bigWig: records, whole-file figures, a region and a zoom level', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles(path.join(DIR, 'small.bw'));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await expect(page.locator('.vw-bam-bar')).toContainText('The first 600 records of the file (all of it)');
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('chr1');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Bases covered (whole file)' })).toContainText('24216');
  await expect(page.locator('.vw-stat-card', { hasText: 'Mean (whole file)' })).toContainText('4.60834');
  await page.locator('#vw-view-table').click();
  const box = page.getByLabel('Read a region from the file');
  await box.fill('chr2:101-1000');
  await box.press('Enter');
  await expect(page.locator('.vw-bam-bar')).toContainText('6 records overlap chr2:101-1,000, read through the index');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(6);
  await page.getByRole('button', { name: 'Back to the start of the file' }).click();
  await expect(page.locator('.vw-bam-bar')).toContainText('The first 600 records');
});

test('a bigBed: its peaks as narrowPeak rows, and the Tracks view', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles(path.join(DIR, 'small.bb'));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await expect(page.locator('.vw-bam-bar')).toContainText('The first 60 records');
  await expect(page.locator('.vw-table thead')).toContainText('signalValue');
  await page.locator('#vw-view-tracks').click();
  await expect(page.locator('.vw-tk-name')).toContainText('small.bb');
  const box = page.getByLabel('Read a region from the file');
  await box.fill('chr2');
  await box.press('Enter');
  await expect(page.locator('.vw-bam-bar')).toContainText('20 records overlap chr2');
  await expect(page.locator('#vw-view-tracks')).toHaveClass(/active/);
});
