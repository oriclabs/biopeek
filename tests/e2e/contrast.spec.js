// @ts-check
// Every piece of text on BioPeek's pages must reach WCAG AA contrast against
// the background it is drawn on: 4.5:1, or 3:1 for large text. Measured on
// the rendered page, in both themes, with a file loaded.
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { openViewer, loadFixture, lowContrastText, setTheme } = require('./helpers');

const page_url = (name) =>
  'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome', name).replace(/\\/g, '/');

test.describe('Text contrast (WCAG AA)', () => {
  for (const dark of [true, false]) {
    const theme = dark ? 'dark' : 'light';

    test(`viewer before a file is opened, ${theme} theme`, async ({ page }) => {
      await openViewer(page);
      await setTheme(page, dark);
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });

    for (const fixture of ['sample.vcf', 'sample.fasta', 'sample.fastq', 'sample.bed', 'sample.gff', 'sample.csv']) {
      test(`viewer with ${fixture}, ${theme} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, fixture);
        await setTheme(page, dark);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }
  }

  // The other views, and a file large enough to open as a preview: its
  // banner and the Stats card are amber or cyan text on a tinted background.
  for (const dark of [true, false]) {
    const theme = dark ? 'dark' : 'light';

    for (const view of ['stats', 'raw', 'console']) {
      test(`${view} view with sample.vcf, ${theme} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, 'sample.vcf');
        await setTheme(page, dark);
        await page.locator(`#vw-view-${view}`).click();
        await page.waitForTimeout(500);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }

    test(`a large file's banner and Stats card, ${theme} theme`, async ({ page }) => {
      const lines = ['id,gene,score,note'];
      for (let i = 0; i < 30000; i++) lines.push(`${i},G${i % 500},${(i % 1000) / 10},${'x'.repeat(380)}`);
      await openViewer(page);
      await setTheme(page, dark);
      await page.locator('#vw-file-input').setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') });
      await expect(page.getByRole('button', { name: 'Load All Records' })).toBeVisible({ timeout: 30000 });
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.locator('#vw-view-stats').click();
      await expect(page.getByText(/^Partial Load/)).toBeVisible();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.getByRole('button', { name: 'Load All Records' }).click();
      await expect(page.getByText(/^Loaded in full/)).toBeVisible({ timeout: 60000 });
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }

  for (const dark of [true, false]) {
    // Menus and dialogs, one at a time, with a file open.
    const popups = {
      'Display menu': async (page) => { await page.locator('#vw-view-menu-btn').click(); await expect(page.locator('#vw-view-menu')).toBeVisible(); },
      'Export menu': async (page) => { await page.locator('#vw-export-btn').click(); await page.waitForTimeout(300); },
      'Help menu': async (page) => { await page.locator('#vw-help-btn').click(); await expect(page.getByRole('menu', { name: 'Help' })).toBeVisible(); },
      'About dialog': async (page) => {
        await page.locator('#vw-help-btn').click();
        await page.getByRole('menuitem', { name: 'About BioPeek' }).click();
        await page.waitForTimeout(300);
      },
      'NCBI dialog': async (page) => { await page.locator('#vw-ncbi-toolbar-btn').click(); await expect(page.locator('#vw-ncbi-modal-fetch')).toBeVisible(); },
    };
    for (const [name, open] of Object.entries(popups)) {
      test(`${name}, ${dark ? 'dark' : 'light'} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, 'sample.vcf');
        await setTheme(page, dark);
        await open(page);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }
  }

  // The popup follows the theme chosen in BioPeek: light unless dark was chosen
  test('popup.html, in both themes', async ({ page }) => {
    await page.goto(page_url('popup.html'));
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(255, 255, 255)');
    expect(await page.evaluate(lowContrastText)).toEqual([]);
    await page.evaluate(() => localStorage.setItem('theme', 'dark'));
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(15, 23, 42)');
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  });

  // The guide follows the theme chosen in BioPeek, has its own switch, and
  // shows pictures of the theme it is in. Every section is opened.
  test('help.html, in both themes', async ({ page }) => {
    await page.goto(page_url('help.html'));
    const html = page.locator('html');
    const picture = page.locator('img[alt="BioPeek landing page"]');
    const check = async () => {
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      // Every picture of this theme is there.
      expect(await page.evaluate(() => Promise.all([...document.images].map((img) => {
        img.loading = 'eager';
        return img.decode().then(() => null, () => img.getAttribute('src'));
      })).then((all) => all.filter(Boolean)))).toEqual([]);
    };
    // Light unless dark was chosen
    await expect(html).not.toHaveClass('dark');
    await expect(picture).toHaveAttribute('src', 'screenshots/landing-light.webp');
    await check();

    await page.getByRole('button', { name: 'Dark theme' }).click();
    await expect(html).toHaveClass('dark');
    await expect(picture).toHaveAttribute('src', 'screenshots/landing.webp');
    await check();
    // The choice is BioPeek's too, and is kept.
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
    await page.reload();
    await expect(html).toHaveClass('dark');
    await expect(page.getByRole('button', { name: 'Light theme' })).toBeVisible();
  });
});
