// The Stats report: one HTML page with the file's SHA-256, its figures and
// charts, and what they cover; no records.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openViewer, loadFixture, setTheme } = require('./helpers');

async function report(page) {
  await page.locator('#vw-view-stats').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save report' }).click()]);
  return { name: download.suggestedFilename(), html: fs.readFileSync(await download.path(), 'utf8') };
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a table: its SHA-256, figures with what they mean, charts, the column table, and no records', async ({ page }) => {
  await setTheme(page, 'dark');
  await loadFixture(page, 'sample.vcf');
  const { name, html } = await report(page);
  expect(name).toBe('sample_report.html');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.vcf'))).digest('hex');
  expect(html).toContain(`<code>${sha}</code>`);
  expect(html).toContain('<h2>Figures</h2>');
  expect(html).toContain('Ti/Tv');
  expect(html).toMatch(/Agrees with [^<]*bcftools/);
  expect((html.match(/<figure>/g) || []).length).toBeGreaterThan(1);
  expect(html).toContain('The whole file was read.');
  expect(html).not.toContain('var(--');
  expect(html).not.toMatch(/<script/i);
  // no records: a variant's ID is not in it
  const id = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.vcf'), 'utf8').split('\n').find((l) => l && !l.startsWith('#')).split('\t')[2];
  if (id !== '.') expect(html).not.toContain(id);
  // the page is dark again
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
});

test('a CSV with the table charts and the column table', async ({ page }) => {
  await loadFixture(page, 'sample.csv');
  const { html } = await report(page);
  expect(html).toContain('<h2>Columns</h2>');
  expect(html).toContain('Pearson correlation of');
  // no records (row names may label a heatmap; a row's own values are not there)
  expect(html).not.toContain('43044295');
  expect(html).not.toContain('click to open');
});
