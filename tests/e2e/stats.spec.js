// @ts-check
const { test, expect } = require('@playwright/test');
const {
  openViewer,
  loadFixture,
  switchView,
} = require('./helpers');

test.describe('Statistics view tests', () => {

  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('stats view shows stat cards for CSV data', async ({ page }) => {
    await loadFixture(page, 'sample.csv');

    // Switch to stats view
    await switchView(page, 'stats');

    // Wait for stats cards to render
    await page.waitForSelector('.vw-stat-card', { timeout: 5000 });

    // Should have multiple stat cards
    const cards = page.locator('.vw-stat-card');
    const cardCount = await cards.count();
    expect(cardCount).toBeGreaterThan(0);

    // Stats should contain labels and values
    const labels = page.locator('.vw-stat-label');
    const labelCount = await labels.count();
    expect(labelCount).toBeGreaterThan(0);

    const values = page.locator('.vw-stat-value');
    const valueCount = await values.count();
    expect(valueCount).toBeGreaterThan(0);
  });

  test('stats view shows numeric statistics for numeric columns', async ({ page }) => {
    await loadFixture(page, 'sample.csv');
    await switchView(page, 'stats');

    await page.waitForSelector('.vw-stat-card', { timeout: 5000 });

    // Get all stat content
    const statsText = await page.locator('#vw-content').textContent();

    // Should contain common stat terms for the numeric columns (expression, pvalue, etc.)
    // The stats view typically shows count, min, max, mean, etc.
    const hasNumericStats = statsText.toLowerCase().includes('mean') ||
                            statsText.toLowerCase().includes('min') ||
                            statsText.toLowerCase().includes('max') ||
                            statsText.toLowerCase().includes('records') ||
                            statsText.toLowerCase().includes('rows');
    expect(hasNumericStats).toBeTruthy();
  });

  test('can switch back to table from stats', async ({ page }) => {
    await loadFixture(page, 'sample.csv');

    // Go to stats
    await switchView(page, 'stats');
    await page.waitForSelector('.vw-stat-card', { timeout: 5000 });

    // Go back to table
    await switchView(page, 'table');
    await page.waitForSelector('.vw-table', { timeout: 5000 });

    // Table should be visible again
    const table = page.locator('.vw-table');
    await expect(table).toBeVisible();
  });

  test('stats view for VCF shows format-specific stats', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await switchView(page, 'stats');

    await page.waitForSelector('.vw-stat-card', { timeout: 5000 });

    const cards = page.locator('.vw-stat-card');
    const cardCount = await cards.count();
    expect(cardCount).toBeGreaterThan(0);
  });

  test('a file that loads whole gets exact column stats', async ({ page }) => {
    await loadFixture(page, 'sample.csv');
    await switchView(page, 'stats');
    const card = page.locator('.vw-column-stats');
    await expect(card).toContainText('Column stats — 5 total rows');
    await expect(card).toContainText('Worked out from every row of the file');
    await expect(card).toContainText('population SD');
    // expression: 8.5, 12.3, 3.2, 6.7, 25.1 → min 3.2, max 25.1, median 8.5
    const row = card.locator('tr', { hasText: 'expression' });
    await expect(row.locator('td')).toHaveText(['expression', 'num', '5', '5', '3.200', '25.1', '11.2', '8.500', '7.562']);
    await expect(card).not.toContainText('~');
    // No streaming button for a file that is already whole
    await expect(page.getByRole('button', { name: 'Compute Full-File Stats' })).toHaveCount(0);
  });

  test('VCF that loads whole gets column stats too', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await switchView(page, 'stats');
    await expect(page.locator('.vw-column-stats')).toContainText('Column stats — 5 total rows');
  });

  test('stats view with key 2 shortcut', async ({ page }) => {
    await loadFixture(page, 'sample.csv');

    // Press 2 for stats
    await page.keyboard.press('2');
    await page.waitForTimeout(400);

    // Stats view should be active
    const statsBtn = page.locator('#vw-view-stats');
    await expect(statsBtn).toHaveClass(/active/);

    await page.waitForSelector('.vw-stat-card', { timeout: 5000 });

    // Press 1 to go back
    await page.keyboard.press('1');
    await page.waitForTimeout(400);

    const tableBtn = page.locator('#vw-view-table');
    await expect(tableBtn).toHaveClass(/active/);
  });

});

// A file over the streaming threshold (10 MB) opens as a preview. Loading
// all of it removes the partial-load warning, but the per-column table
// lives only in that card, so the card must stay, worded for a full load.
test.describe('Full-file stats after loading every record', () => {
  const ROWS = 30000;
  function bigCsv() {
    const lines = ['id,gene,score,note'];
    for (let i = 0; i < ROWS; i++) lines.push(`${i},G${i % 500},${(i % 1000) / 10},${'x'.repeat(380)}`);
    return { name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') };
  }
  async function openBig(page) {
    await openViewer(page);
    await page.locator('#vw-file-input').setInputFiles(bigCsv());
    await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
    await page.locator('#vw-view-stats').click();
    await expect(page.getByText(/^Partial Load \(first 5\.0 MB of/)).toBeVisible({ timeout: 30000 });
  }
  async function loadAll(page) {
    await page.getByRole('button', { name: 'Load All Records' }).click();
    await expect(page.getByText(/^Loaded in full \(/)).toBeVisible({ timeout: 60000 });
    await expect(page.getByText(/Partial Load/)).toHaveCount(0);
    await expect(page.getByText(`${ROWS.toLocaleString('en-US')} records loaded — stats above cover the whole file.`)).toBeVisible();
  }

  test('a table computed before loading stays', async ({ page }) => {
    await openBig(page);
    await page.getByRole('button', { name: 'Compute Full-File Stats' }).click();
    const header = page.getByText(`Full-File Stats — ${ROWS.toLocaleString('en-US')} total rows`);
    await expect(header).toBeVisible({ timeout: 60000 });
    await loadAll(page);
    await expect(header).toBeVisible();
  });

  test('histograms sample the whole file, not just its first rows', async ({ page }) => {
    await openBig(page);
    await loadAll(page);
    await expect(page.getByText('id Distribution (10,000 rows sampled evenly)')).toBeVisible();
    // ids run 0..29,999; the top of the axis must be near the end, not ~9,999.
    const labels = await page.locator('svg text').allTextContents();
    const top = Math.max(...labels.map((t) => Number(t.replace(/,/g, ''))).filter((n) => Number.isFinite(n)));
    expect(top).toBeGreaterThan(25000);
  });

  test('the table can still be computed after loading', async ({ page }) => {
    await openBig(page);
    await loadAll(page);
    await page.getByRole('button', { name: 'Compute Full-File Stats' }).click();
    await expect(page.getByText(`Full-File Stats — ${ROWS.toLocaleString('en-US')} total rows`)).toBeVisible({ timeout: 60000 });
  });
});
