// Table charts in Stats: box and violin plots by group, the correlation
// matrix and the clustered heatmap. Their numbers are checked in
// tests/unit/tablecharts.test.js and against matplotlib, SciPy, pandas and
// seaborn in scripts/check-tablecharts.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer, lowContrastText, setTheme } = require('./helpers');

// Three groups of 12, two columns that rise together and one that falls
function table() {
  const lines = ['sample,group,a,b,c'];
  ['red', 'green', 'blue'].forEach((g, gi) => {
    for (let i = 0; i < 12; i++) {
      const a = gi * 10 + i + (i % 3) * 0.5;
      lines.push(`${g}_${i},${g},${a},${2 * a + (i % 2)},${100 - a}`);
    }
  });
  lines[5] = lines[5].replace(/,[\d.]+,([\d.]+),([\d.]+)$/, ',90,$1,$2'); // an outlier in red
  return { name: 'groups.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
}

test.beforeEach(async ({ page }) => {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles([table()]);
  await expect(page.locator('#vw-count-chip')).toContainText('36');
  await page.locator('#vw-view-stats').click();
});

test('box plots by group, as violins too, and a group opens its rows', async ({ page }) => {
  const card = page.locator('[data-chart="groups"]');
  await expect(card).toContainText('Box plot of a by group');
  await expect(card.locator('[data-label]')).toHaveCount(3);
  await expect(card.locator('circle')).toHaveCount(1); // the outlier
  await card.getByLabel('Show as').selectOption('violin');
  await expect(page.locator('[data-chart="groups"]')).toContainText('Violin plot of a by group');
  await expect(page.locator('[data-chart="groups"] path')).toHaveCount(3);
  await expect(page.locator('[data-chart="groups"]').getByLabel('Show as')).toBeFocused();
  await page.locator('[data-chart="groups"]').getByLabel('Values').selectOption({ label: 'c' });
  await expect(page.locator('[data-chart="groups"]')).toContainText('Violin plot of c by group');
  await page.locator('[data-chart="groups"] [data-label="green"]').click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(12);
  await expect(page.locator('.vw-table tbody')).toContainText('green_0');
});

const titles = (page, key) => page.evaluate((key) => Array.from(document.querySelectorAll(`[data-chart="${key}"] title`), (t) => t.textContent), key);

test('the correlation matrix, by Pearson or by ranks', async ({ page }) => {
  const card = page.locator('[data-chart="corr"]');
  await expect(card).toContainText('Pearson correlation of 3 numeric columns');
  expect(await titles(page, 'corr')).toEqual(expect.arrayContaining(['c and c: 1.000 (36 rows)', 'a and b: 0.388 (36 rows)', 'b and c: -1.000 (36 rows)']));
  await card.getByLabel('Method').selectOption('spearman');
  await expect(page.locator('[data-chart="corr"]')).toContainText('Spearman correlation');
  // ranks: the outlier no longer pulls a away from b
  expect((await titles(page, 'corr')).find((t) => t.startsWith('a and b:'))).toMatch(/^a and b: 0\.[6-9]/);
});

test('the clustered heatmap: rows and columns in dendrogram order; a row opens', async ({ page }) => {
  const card = page.locator('[data-chart="heatmap"]');
  await expect(card).toContainText('Clustered heatmap of 3 columns and 36 rows');
  await expect(card.locator('path')).toHaveCount(2); // the two dendrograms
  await expect(card.getByLabel('Scale')).toHaveValue('column');
  await expect(card.getByLabel('Values')).toHaveValue('raw');
  await card.getByLabel('Linkage').selectOption('average');
  await expect(page.locator('[data-chart="heatmap"]').getByLabel('Linkage')).toHaveValue('average');
  await page.locator('[data-chart="heatmap"] rect[data-row]').first().click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
});

for (const theme of ['dark', 'light']) {
  test(`table charts are readable on ${theme}`, async ({ page }) => {
    await setTheme(page, theme);
    await expect(page.locator('[data-chart="heatmap"]')).toBeVisible();
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  });
}
