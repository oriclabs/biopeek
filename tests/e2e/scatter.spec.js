// The scatter plot of a table's x and y columns. Its arithmetic is checked
// in tests/unit/scatter.test.js; here, the plot, the table and the keyboard.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { openViewer, loadFixture, lowContrastText, setTheme } = require('./helpers');

// Three groups in their own corners: A near (0,0), B near (10,0), C near (0,10)
const CORNERS = { A: [0, 0], B: [10, 0], C: [0, 10] };
function cells(per = 60) {
  const lines = ['cell,UMAP_1,UMAP_2,cluster,score'];
  let i = 0;
  for (let k = 0; k < per; k++) for (const [name, [x, y]] of Object.entries(CORNERS)) {
    lines.push(`c${i},${(x + Math.sin(i * 7.3)).toFixed(4)},${(y + Math.cos(i * 3.1)).toFixed(4)},${name},${(i % 10) / 10}`);
    i++;
  }
  return lines.join('\n') + '\n';
}
const csv = (body, name = 'cells.csv') => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body) });
const plot = (page) => page.locator('.vw-sc-plot');
const status = (page) => page.locator('.vw-tk-detail');
const PAD = { left: 56, right: 12, top: 10, bottom: 34 };

async function open(page, body = cells()) {
  await page.locator('#vw-file-input').setInputFiles(csv(body));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await page.locator('#vw-view-scatter').click();
  await expect(status(page)).toContainText('points');
}
/** Drags from one share of the plot's points area to the next. */
async function drag(page, ...shares) {
  const box = await plot(page).boundingBox();
  const w = box.width - PAD.left - PAD.right, h = box.height - PAD.top - PAD.bottom;
  const at = ([x, y]) => [box.x + PAD.left + w * x, box.y + PAD.top + h * y];
  await page.mouse.move(...at(shares[0]));
  await page.mouse.down();
  for (const s of shares.slice(1)) await page.mouse.move(...at(s), { steps: 4 });
  await page.mouse.up();
}
for (const painter of ['WebGL', 'canvas']) {
  test.describe(painter, () => {
    test.beforeEach(async ({ page }) => {
      if (painter === 'canvas') await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); };
      });
      await openViewer(page);
    });

    test('draws the UMAP columns, and a box filters the table', async ({ page }) => {
      await open(page);
      await expect(plot(page)).toHaveAttribute('data-painter', painter);
      await expect(page.getByLabel('X', { exact: true }).locator('option:checked')).toHaveText('UMAP_1');
      await expect(page.getByLabel('Colour by').locator('option:checked')).toHaveText('cluster');
      await expect(page.locator('.vw-sc-item')).toHaveText(['A60', 'B60', 'C60']);
      await page.getByRole('button', { name: 'Box', exact: true }).click();
      await drag(page, [0.55, 0.5], [0.99, 0.99]); // the lower right corner: all of B
      await expect(status(page)).toContainText('60 rows selected. The table shows only them.');
      await expect(page.locator('#vw-footer-rows')).toContainText('60 rows');
      await page.getByRole('button', { name: 'Show in table' }).click();
      await expect(page.locator('.vw-picked-bar')).toContainText('Showing the 60 rows selected in the scatter plot');
      const groups = await page.locator('.vw-table tbody tr').evaluateAll((rows) => [...new Set(rows.map((r) => r.textContent.match(/[ABC](?=[\d.]*$)/)?.[0]).filter(Boolean))]);
      expect(groups).toEqual(['B']);
      await page.getByRole('button', { name: 'Show every row' }).click();
      await expect(page.locator('#vw-footer-rows')).toContainText('180 rows');
    });

    test('a lasso takes what is inside it, and the picture is saved', async ({ page }) => {
      await open(page);
      await page.getByRole('button', { name: 'Lasso', exact: true }).click();
      // Around C, the upper left
      await drag(page, [0.01, 0.01], [0.5, 0.01], [0.4, 0.45], [0.01, 0.45]);
      await expect(status(page)).toContainText('60 rows selected');
      await page.getByRole('button', { name: 'Save ▾' }).click();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'PNG', exact: true }).click()]);
      expect(download.suggestedFilename()).toBe('cells_scatter.png');
      const bytes = fs.readFileSync(await download.path());
      // The saved picture has the legend's three colours in it
      const found = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer), seen = new Map();
        // left of the legend, so that the points themselves are looked for
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width - 400; x++) { const v = d[y * c.width + x]; seen.set(v, (seen.get(v) || 0) + 1); }
        const at = (hex) => seen.get((255 << 24 | parseInt(hex.slice(5, 7), 16) << 16 | parseInt(hex.slice(3, 5), 16) << 8 | parseInt(hex.slice(1, 3), 16)) >>> 0) || 0;
        return window.BioPeekScatter.PALETTE.slice(0, 3).map(at);
      }, bytes.toString('base64'));
      expect(found[2]).toBeGreaterThan(500); // C, selected, in full colour
      expect(found[0] + found[1]).toBeLessThan(50); // A and B faded
    });
  });
}

test.describe('the view', () => {
  test.beforeEach(async ({ page }) => { await openViewer(page); });

  test('categories hide, numbers get a scale, and a point leads to its row', async ({ page }) => {
    await open(page);
    const b = page.locator('.vw-sc-item').nth(1);
    await b.click();
    await expect(b).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: 'Select what is in view' }).click();
    await expect(status(page)).toContainText('120 rows selected'); // hidden points are not selected
    await page.getByRole('button', { name: 'Clear selection' }).click();
    await expect(status(page)).toContainText('180 points');
    await page.getByLabel('Colour by').selectOption({ label: 'score' });
    await expect(page.locator('.vw-sc-ends')).toHaveText('00.450.9');
    await page.getByLabel('Colour by').selectOption({ label: 'Nothing' });
    await expect(page.locator('.vw-sc-legend')).toBeHidden();
  });

  test('a click names the point and opens its row', async ({ page }) => {
    await open(page, 'cell,x,y,kind\nleft,0,0,a\nmiddle,5,5,b\nright,10,10,a\nodd,,3,a\n');
    await expect(status(page)).toContainText('3 points; 1 row has no number in x or y');
    const box = await plot(page).boundingBox();
    await page.mouse.click(box.x + PAD.left + (box.width - PAD.left - PAD.right) / 2, box.y + PAD.top + (box.height - PAD.top - PAD.bottom) / 2);
    await expect(status(page)).toContainText('Row 2, cell: middle, kind: b (5, 5)');
    await status(page).getByRole('button', { name: 'Show in table' }).click();
    await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
    await expect(page.locator('#vw-footer-rows')).toContainText('4 rows');
  });

  test('works from the keyboard', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles(csv(cells()));
    await expect(page.locator('.vw-tab')).toHaveCount(1);
    await page.keyboard.press('7');
    await plot(page).focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('+');
    await page.waitForTimeout(100);
    await page.getByRole('button', { name: 'Select what is in view' }).press('Enter');
    // Zoomed on the empty middle
    await expect(status(page)).toContainText(/No points there|[1-9]\d? rows selected/);
    await plot(page).focus();
    await page.keyboard.press('0');
    await page.getByRole('button', { name: 'Select what is in view' }).press('Enter');
    await expect(status(page)).toContainText('180 rows selected');
    await plot(page).focus();
    await page.keyboard.press('Escape');
    await expect(status(page)).toContainText('180 points');
  });

  test("only rows that pass the table's filters are drawn", async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles(csv(cells()));
    await expect(page.locator('.vw-tab')).toHaveCount(1);
    await page.locator('#vw-search').fill('c1');
    await page.waitForTimeout(400);
    const rows = Number((await page.locator('#vw-footer-rows').textContent()).match(/^[\d,]+/)[0]);
    expect(rows).toBeLessThan(180);
    await page.locator('#vw-view-scatter').click();
    await expect(status(page)).toContainText(`${rows} points. Only rows that pass the table's filters are drawn`);
  });

  test('is offered only where there are two columns of numbers', async ({ page }) => {
    await loadFixture(page, 'sample.bed');
    await expect(page.locator('#vw-view-scatter')).toBeHidden();
    await page.locator('#vw-file-input').setInputFiles(csv('gene,count\na,5\nb,9\n', 'one.csv'));
    await expect(page.locator('.vw-tab')).toHaveCount(2);
    await expect(page.locator('#vw-view-scatter')).toBeHidden();
  });

  for (const dark of [true, false]) {
    test(`its text is readable on ${dark ? 'dark' : 'light'}`, async ({ page }) => {
      await open(page);
      await setTheme(page, dark);
      await page.locator('.vw-sc-item').first().click();
      await page.getByRole('button', { name: 'Select what is in view' }).click();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.getByRole('button', { name: 'Show in table' }).click();
      await expect(page.locator('.vw-picked-bar')).toBeVisible();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }
});
