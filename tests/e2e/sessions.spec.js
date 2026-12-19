// Each tab keeps its filters and search while another is shown; the open
// tabs can be saved as a session and opened again, each as it was.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');

const rows = (page) => page.locator('.vw-table tbody tr');
const tab = (page, name) => page.locator('.vw-tab').filter({ hasText: name });

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a tab keeps its search when another tab is shown', async ({ page }) => {
  await loadFixture(page, 'sample.vcf');
  await page.locator('#vw-search').fill('chr1');
  await expect(rows(page)).toHaveCount(2);
  await loadFixture(page, 'sample.bed');
  await expect(page.locator('#vw-search')).toHaveValue('');
  await tab(page, 'sample.vcf').click();
  await expect(page.locator('#vw-search')).toHaveValue('chr1');
  await expect(rows(page)).toHaveCount(2);
  await tab(page, 'sample.bed').click();
  await expect(page.locator('#vw-search')).toHaveValue('');
});

test('a saved session opens its files again, each with its view and search', async ({ page }) => {
  await loadFixture(page, 'sample.vcf');
  await page.locator('#vw-search').fill('chr1');
  await expect(rows(page)).toHaveCount(2);
  await loadFixture(page, 'sample.gff');
  await page.locator('#vw-view-stats').click();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('save session');
  await page.getByRole('option', { name: /Save this session/ }).click();
  const ask = page.getByRole('dialog', { name: 'Save this session' });
  await ask.getByLabel('Name').fill('two files');
  await ask.getByLabel('Name').press('Enter');
  await expect(page.getByText('Session saved: two files')).toBeVisible();
  // close both, then open the session from the start screen
  while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click();
  const panel = page.locator('#vw-sessions-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('2 files');
  await panel.getByRole('button', { name: 'two files', exact: true }).click();
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  // the tab shown when it was saved is shown again, in its view
  await expect(page.locator('#vw-view-stats')).toHaveClass(/\bactive\b/);
  await expect(page.locator('.vw-tab.active, .vw-tab[aria-selected=true]').first()).toContainText('sample.gff');
  await tab(page, 'sample.vcf').click();
  await expect(page.locator('#vw-search')).toHaveValue('chr1');
  await expect(rows(page)).toHaveCount(2);
  // and it can be deleted
  while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click();
  await panel.getByRole('button', { name: 'Delete the session two files' }).click();
  await expect(panel).toBeHidden();
});

test('after a reload, the last session can be opened again', async ({ page }) => {
  await loadFixture(page, 'sample.vcf');
  await page.locator('#vw-search').fill('chr2');
  await expect(rows(page)).toHaveCount(2);
  await loadFixture(page, 'sample.bed');
  await page.waitForTimeout(1200); // the session is noted a moment after a change
  await page.reload();
  const notice = page.locator('#vw-restore-notice');
  await expect(notice).toContainText('Open your last session again? 2 files');
  await notice.getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await tab(page, 'sample.vcf').click();
  await expect(page.locator('#vw-search')).toHaveValue('chr2');
  await expect(rows(page)).toHaveCount(2);
});
