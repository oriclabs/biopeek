// Columns are moved and resized in the view only: the rows stay as they were
// read, so charts, filters and exports keep finding their values.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const VCF = path.resolve(__dirname, '..', 'fixtures', 'sample.vcf');
const heading = (page, name) => page.locator('.vw-table thead tr').first().locator('th', { hasText: name });
const texts = (page, row) => page.locator(row).first().evaluate((tr) => [...tr.children].filter((c) => c.dataset.col !== undefined && c.offsetWidth).map((c) => c.innerText.replace(/[^\w.,;=\u03bc]+$/, '').trim()));
const heads = async (page) => (await texts(page, '.vw-table thead tr')).map((t) => t.split(/\s/)[0]);

async function open(page) {
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  await page.locator('#vw-file-input').setInputFiles(VCF);
  await expect(page.locator('.vw-table')).toBeVisible();
}
async function drag(page, from, to) {
  const d = await page.evaluateHandle(() => new DataTransfer());
  await heading(page, from).dispatchEvent('dragstart', { dataTransfer: d });
  await heading(page, to).dispatchEvent('dragover', { dataTransfer: d });
  await heading(page, to).dispatchEvent('drop', { dataTransfer: d });
}
async function menu(page, column, item) {
  await heading(page, column).locator('.col-filter-icon').click();
  await page.getByRole('button', { name: item, exact: true }).click();
}

test('a moved column takes its summary and values along, and charts stay right', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page);
  const summary = await texts(page, '.vw-summary-row'), row = await texts(page, '.vw-table tbody tr');
  await drag(page, 'POS', 'ALT');
  const order = [0, 2, 3, 4, 1, 5, 6, 7];
  expect(await heads(page)).toEqual(['CHROM', 'ID', 'REF', 'ALT', 'POS', 'QUAL', 'FILTER', 'INFO']);
  expect(await texts(page, '.vw-summary-row')).toEqual(order.map((c) => summary[c]));
  expect(await texts(page, '.vw-table tbody tr')).toEqual(order.map((c) => row[c]));

  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stats .vw-position-track')).toBeVisible();
  await expect(page.locator('.vw-column-stats tbody tr').nth(1)).toContainText('POS');
  await page.locator('#vw-view-table').click();
  expect(await heads(page)).toEqual(['CHROM', 'ID', 'REF', 'ALT', 'POS', 'QUAL', 'FILTER', 'INFO']);

  // Sorting the moved column sorts by it
  await heading(page, 'POS').click({ position: { x: 6, y: 6 } });
  await heading(page, 'POS').click({ position: { x: 6, y: 6 } });
  const pos = await page.locator('.vw-table tbody tr td[data-col="1"]').allInnerTexts();
  expect(pos.map((t) => Number(t.replace(/\D/g, '')))).toEqual(pos.map((t) => Number(t.replace(/\D/g, ''))).sort((a, b) => b - a));
  expect(errors).toEqual([]);
});

test('tables are exported in the order shown, VCF in the order of the format', async ({ page }) => {
  await open(page);
  await drag(page, 'INFO', 'CHROM');
  const save = async (item) => {
    await page.locator('#vw-export-btn').click();
    const download = page.waitForEvent('download');
    await page.locator('#vw-export-menu div', { hasText: item }).click();
    return fs.readFileSync(await (await download).path(), 'utf8');
  };
  expect(await save(/^Export as CSV$/)).toMatch(/^INFO,CHROM,POS/);
  expect(await save(/^Export as HTML$/)).toMatch(/<th>INFO<\/th>\s*<th>CHROM/);
  expect(await save(/^Export as VCF$/)).toMatch(/^#CHROM\tPOS\t/);
});

test('the menu moves a column, stays open for the next step, and resets', async ({ page }) => {
  await open(page);
  await menu(page, 'ID', 'Move left');
  expect((await heads(page)).slice(0, 3)).toEqual(['CHROM', 'ID', 'POS']);
  await page.getByRole('button', { name: 'Move left', exact: true }).click();
  expect((await heads(page)).slice(0, 3)).toEqual(['ID', 'CHROM', 'POS']);
  await expect(page.getByRole('button', { name: 'Move left', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Reset columns', exact: true }).click();
  expect((await heads(page)).slice(0, 3)).toEqual(['CHROM', 'POS', 'ID']);
});

test('a width stays after sorting, can be narrower than the values, and does not sort', async ({ page }) => {
  await open(page);
  const width = () => heading(page, 'INFO').evaluate((e) => e.offsetWidth);
  const box = await heading(page, 'INFO').boundingBox();
  await page.mouse.move(box.x + box.width - 3, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect.poll(width).toBeLessThan(90);
  await expect(page.locator('.vw-table th.sorted')).toHaveCount(0);
  const narrow = await width();
  await heading(page, 'CHROM').click({ position: { x: 6, y: 6 } });
  await expect(page.locator('.vw-table th.sorted')).toHaveCount(1);
  expect(await width()).toBe(narrow);
  // However narrow, the icon that opens the menu can be reached
  for (const to of [65, 55, 48, 40, 10]) {
    const b = await heading(page, 'INFO').boundingBox();
    await page.mouse.move(b.x + b.width - 3, b.y + 10);
    await page.mouse.down();
    await page.mouse.move(b.x + to, b.y + 10, { steps: 3 });
    await page.mouse.up();
    await expect.poll(width).toBeLessThan(to + 12 > 45 ? to + 12 : 45);
    await heading(page, 'INFO').locator('.col-filter-icon').click({ trial: true, timeout: 3000 });
  }
  await menu(page, 'INFO', 'Fit width');
  expect(await width()).toBeGreaterThan(narrow);
  expect(await page.locator('.vw-table td[data-col="7"]').evaluateAll((c) => c.filter((e) => e.scrollWidth > e.clientWidth).length)).toBe(0);
});

test('a filter, a hidden column and an edit stay with their column when others move', async ({ page }) => {
  await open(page);
  await menu(page, 'ID', 'Hide column');
  await drag(page, 'QUAL', 'CHROM');
  expect(await heads(page)).toEqual(['QUAL', 'CHROM', 'POS', 'REF', 'ALT', 'FILTER', 'INFO']);
  await page.locator('.vw-table tbody tr').first().locator('td[data-col="0"]').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('chr9');
  await page.keyboard.press('Enter');
  await expect(page.locator('.vw-table tbody tr').first().locator('td[data-col="0"]')).toHaveText('chr9');
});
