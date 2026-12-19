// @ts-check
// BioPeek asks and tells in its own dialogs: the browser's alert and prompt
// boxes never open.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');

test.describe('BioPeek dialogs', () => {
  /** @type {string[]} */
  let browserBoxes;

  test.beforeEach(async ({ page }) => {
    browserBoxes = [];
    page.on('dialog', (d) => { browserBoxes.push(d.type() + ': ' + d.message()); d.dismiss().catch(() => {}); });
    await openViewer(page);
  });

  test.afterEach(() => {
    expect(browserBoxes).toEqual([]);
  });

  test('motif search asks in its own dialog, and a bad pattern is explained there', async ({ page }) => {
    await loadFixture(page, 'sample.fasta');
    await page.locator('#vw-motif-search-btn').click();
    const ask = page.getByRole('dialog', { name: 'Search for a motif' });
    await expect(ask).toBeVisible();
    const field = ask.getByLabel('Motif');
    await expect(field).toBeFocused();

    await field.fill('GA[T');
    await ask.getByRole('button', { name: 'Search' }).click();
    await expect(ask).toBeVisible();
    await expect(ask.getByRole('alert')).toContainText('not a pattern BioPeek can search for');

    await field.fill('gatc');
    await ask.getByRole('button', { name: 'Search' }).click();
    await expect(ask).toHaveCount(0);
    await expect(page.locator('#vw-motif-results')).toBeVisible();
    await expect(page.locator('#vw-motif-results')).toContainText('GATC');

    // Asked again, it offers the last motif.
    await page.locator('#vw-motif-close').click();
    await page.locator('#vw-motif-search-btn').click();
    await expect(page.getByRole('dialog', { name: 'Search for a motif' }).getByLabel('Motif')).toHaveValue('gatc');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Cancel closes the motif dialog without searching', async ({ page }) => {
    await loadFixture(page, 'sample.fasta');
    await page.locator('#vw-motif-search-btn').click();
    const ask = page.getByRole('dialog', { name: 'Search for a motif' });
    await ask.getByLabel('Motif').fill('GATC');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#vw-motif-results')).toHaveCount(0);
  });

  test('saving a view asks for its name in a dialog', async ({ page }) => {
    await loadFixture(page, 'sample.fasta');
    await page.locator('#vw-views-btn').click();
    await page.locator('#vw-views-menu').getByText('+ Save current view').click();
    const ask = page.getByRole('dialog', { name: 'Save this view' });
    await expect(ask).toBeVisible();
    await expect(page.locator('#vw-views-menu')).toHaveCount(0);
    await ask.getByRole('button', { name: 'Save' }).click();
    await expect(ask.getByRole('alert')).toContainText('Type something first');
    await ask.getByLabel('Name').fill('first look');
    await ask.getByLabel('Name').press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('#vw-views-btn').click();
    await expect(page.locator('#vw-views-menu')).toContainText('first look');
  });
});
