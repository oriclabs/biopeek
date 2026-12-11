// @ts-check
// Found while opening real files and pressing every menu item: each tab
// keeps its own view, the share dialog opens once and closes on Escape,
// the last column can't be hidden, and the HTML export follows the
// reader's light or dark setting.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { openViewer, loadFixture, switchView } = require('./helpers');

test.describe('tabs, share and columns', () => {
  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('a new file opens on Table; each tab keeps its own view', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await switchView(page, 'stats');
    await loadFixture(page, 'sample.gff');
    await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
    await expect(page.locator('#vw-view-stats')).not.toHaveClass(/active/);
    await expect(page.locator('.vw-table')).toBeVisible();
    // Back to the VCF: still on Stats
    await page.locator('.vw-tab', { hasText: 'sample.vcf' }).click();
    await expect(page.locator('#vw-view-stats')).toHaveClass(/active/);
    await expect(page.locator('.vw-stat-card').first()).toBeVisible();
    // And the GFF is still on Table
    await page.locator('.vw-tab', { hasText: 'sample.gff' }).click();
    await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
    // Closing the active tab shows the next one in its own view
    await page.locator('.vw-tab', { hasText: 'sample.gff' }).locator('.vw-tab-close').click();
    await expect(page.locator('#vw-view-stats')).toHaveClass(/active/);
  });

  test('the share dialog opens once, shows the link and closes on Escape', async ({ page }) => {
    await loadFixture(page, 'sample.csv');
    await page.locator('#vw-share-btn').click();
    await page.evaluate(() => document.getElementById('vw-share-btn').click());
    await expect(page.locator('.vw-share-overlay')).toHaveCount(1);
    await expect(page.locator('#vw-share-url')).toHaveValue(/[?&]data=/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.vw-share-overlay')).toHaveCount(0);
    await expect(page.locator('.vw-share-backdrop')).toHaveCount(0);
  });

  test('the last column can\'t be hidden', async ({ page }) => {
    await loadFixture(page, 'sample.csv');
    const headers = page.locator('.vw-table thead th .col-filter-icon:visible');
    const n = await headers.count();
    for (let i = 0; i < n - 1; i++) {
      await headers.first().click();
      await page.locator('#vw-col-filter button', { hasText: 'Hide column' }).click();
    }
    await expect(headers).toHaveCount(1);
    await headers.first().click();
    await expect(page.locator('#vw-col-filter button', { hasText: 'Hide column' })).toBeDisabled();
    await expect(page.locator('#vw-col-filter button', { hasText: /Show all \d+ hidden cols/ })).toBeVisible();
  });

  test('the HTML export is light, or dark when the reader prefers dark', async ({ page, browser }) => {
    await loadFixture(page, 'sample.fasta');
    await page.locator('#vw-export-btn').click();
    const download = page.waitForEvent('download');
    await page.locator('#vw-export-menu div', { hasText: /^Export as HTML$/ }).click();
    const html = fs.readFileSync(await (await download).path(), 'utf8');
    expect(html).not.toContain('#565f89');
    for (const [scheme, bg] of [['light', 'rgb(255, 255, 255)'], ['dark', 'rgb(26, 27, 38)']]) {
      const ctx = await browser.newContext({ colorScheme: scheme });
      const p = await ctx.newPage();
      await p.setContent(html);
      expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(bg);
      await ctx.close();
    }
  });
});
