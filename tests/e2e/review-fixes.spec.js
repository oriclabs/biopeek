// @ts-check
// Fixes from the December 2026 file review: values from a file are shown as
// text (never as markup), an empty regex match does not freeze the page, and
// the reverse-complement export uses the sequence.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { openViewer, loadFixture } = require('./helpers');

test.describe('review fixes', () => {
  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('VCF values that look like markup are shown as text', async ({ page }) => {
    await loadFixture(page, 'markup-in-values.vcf');
    await expect(page.locator('#vw-content')).toContainText('<DEL>');
    await expect(page.locator('#vw-content')).toContainText('<img/src=x/onerror=window.__pwned=1>');
    await expect(page.locator('#vw-content img')).toHaveCount(0);
    await page.keyboard.press('4'); // the console lists the column names
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  });

  test('SAM quality and CIGAR that look like markup are shown as text', async ({ page }) => {
    await loadFixture(page, 'markup-in-values.sam');
    await expect(page.locator('#vw-content')).toContainText('<>I<>');
    await expect(page.locator('#vw-content')).toContainText('onerror=window.__pwned=2');
    await expect(page.locator('#vw-content img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  });

  test('a regex that matches nothing, such as (), does not freeze the page', async ({ page }) => {
    await loadFixture(page, 'sample.fasta');
    await page.locator('#vw-regex-toggle').click();
    await page.locator('#vw-search').fill('()');
    await page.waitForTimeout(600); // past the search's wait
    expect(await page.evaluate(() => 1 + 1)).toBe(2);
    await page.locator('#vw-search').fill('(.*)');
    await page.waitForTimeout(600);
    await expect(page.locator('#vw-capture-panel')).toBeVisible();
  });

  test('the reverse complement export uses the sequence and keeps the header', async ({ page }) => {
    await loadFixture(page, 'rc.fasta');
    await page.locator('#vw-export-btn').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#vw-export-menu').getByText('Reverse complement FASTA').click(),
    ]);
    const text = fs.readFileSync(await download.path(), 'utf8');
    // U pairs with A; R (A or G) becomes Y; the header is kept.
    expect(text).toBe('>contig_1 length=5 note reverse_complement\nNACGT\n>contig_2 rna reverse_complement\nNYCATGCATGCATT');
  });
});
