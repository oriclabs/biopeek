// The command palette (Ctrl+K): every action shown, by name; what is typed
// searches the table first.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, lowContrastText, setTheme } = require('./helpers');

const box = (page) => page.getByRole('combobox', { name: 'Search the table, or type a command' });
const options = (page) => page.getByRole('listbox', { name: 'Commands' }).getByRole('option');

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('typed words search the table first, or narrow the commands', async ({ page }) => {
  await loadFixture(page, 'sample.vcf');
  await page.keyboard.press('Control+k');
  await expect(box(page)).toBeFocused();
  await expect(options(page).first()).toHaveText(/^Search the table/);
  await box(page).fill('rs');
  await expect(options(page).first()).toContainText('Search the table for “rs”');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#vw-search')).toHaveValue('rs');
  await page.keyboard.press('Control+k');
  await box(page).fill('stats');
  await expect(options(page).nth(1)).toHaveText(/^Show Stats/);
  await page.keyboard.press('ArrowDown');
  await expect(options(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.locator('#vw-view-stats')).toHaveClass(/active/);
});

test('it offers only what is shown, and Escape closes it where it was', async ({ page }) => {
  await loadFixture(page, 'sample.csv');
  await page.locator('#vw-view-raw').focus();
  await page.keyboard.press('Control+k');
  const names = await options(page).locator('.vw-palette-name').allTextContents();
  expect(names).toEqual(expect.arrayContaining(['Show Table', 'Show Stats', 'Export as CSV', 'Switch theme', 'Open files…']));
  expect(names).not.toContain('Show 3D');
  expect(names).not.toContain('Export as VCF');
  await box(page).fill('zzzz nothing');
  await expect(options(page)).toHaveCount(1); // only the search
  await expect(options(page).first()).toHaveText(/^Search the table for/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#vw-view-raw')).toBeFocused();
});

test('with no file open it still opens files and the guide', async ({ page }) => {
  await page.keyboard.press('Control+k');
  const names = await options(page).locator('.vw-palette-name').allTextContents();
  expect(names[0]).toBe('Open files…');
  expect(names.some((n) => n.startsWith('Search the table'))).toBe(false);
  await box(page).fill('zzzz');
  await expect(page.getByText('No command has those words')).toBeVisible();
});

for (const theme of ['dark', 'light']) {
  test(`the palette is readable on ${theme}`, async ({ page }) => {
    await setTheme(page, theme);
    await loadFixture(page, 'sample.csv');
    await page.keyboard.press('Control+k');
    await expect(box(page)).toBeFocused();
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  });
}
