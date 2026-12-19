// @ts-check
// With a search, filter or picked points on, the statistics cover the rows the
// table shows, or every record, as the tabs above them say. The rows the
// table shows come first, so the figures match it; the choice stays for the
// file. Without one, there are no tabs. The files are made here, in a
// temporary folder, and removed afterwards.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer } = require('./helpers');

let dir, small;
test.beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-scope-'));
  // 12 records: 3 with GENE=NEEDLE, of them 2 SNPs and 1 insertion
  const lines = ['##fileformat=VCFv4.2', '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO'];
  for (let i = 0; i < 12; i++) {
    const needle = i % 4 === 1;
    const alt = needle && i === 9 ? 'AT' : 'G';
    lines.push(`chr${1 + (i % 2)}\t${100 + i}\tv${i}\tA\t${alt}\t50\tPASS\tGENE=${needle ? 'NEEDLE' : 'hay'}`);
  }
  small = path.join(dir, 'scope.vcf');
  fs.writeFileSync(small, lines.join('\n') + '\n');
});
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function card(page, label) {
  const c = page.locator('.vw-stat-card').filter({ has: page.locator('.vw-stat-label', { hasText: new RegExp('^' + label + '$') }) });
  return (await c.locator('.vw-stat-value').first().textContent()).trim();
}
async function open(page) {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(small);
  await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
}
async function search(page, term) {
  await page.locator('#vw-search').fill(term);
  await page.locator('#vw-search').press('Enter');
  await page.waitForTimeout(400);
}
const tab = (page, name) => page.getByRole('tab', { name });

test('without a filter there are no tabs, and the stats cover every record', async ({ page }) => {
  await open(page);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByRole('tablist', { name: 'Rows the statistics cover' })).toHaveCount(0);
  expect(await card(page, 'Variants')).toBe('12');
});

test('a search: the stats cover the rows found, or every record', async ({ page }) => {
  await open(page);
  await search(page, 'NEEDLE');
  await page.locator('#vw-view-stats').click();
  await expect(tab(page, 'Filtered (3 records)')).toHaveAttribute('aria-selected', 'true');
  expect(await card(page, 'Variants')).toBe('3');
  expect(await card(page, 'SNPs')).toBe('2');
  expect(await card(page, 'Indels')).toBe('1');
  await expect(page.getByText('Variants by Chromosome (3 filtered records)')).toBeVisible();

  await tab(page, 'All records').click();
  await expect(tab(page, 'All records')).toHaveAttribute('aria-selected', 'true');
  expect(await card(page, 'Variants')).toBe('12');
  await expect(page.getByText('Variants by Chromosome', { exact: true })).toBeVisible();

  // The choice stays for the file
  await page.locator('#vw-view-table').click();
  await page.locator('#vw-view-stats').click();
  await expect(tab(page, 'All records')).toHaveAttribute('aria-selected', 'true');
});
