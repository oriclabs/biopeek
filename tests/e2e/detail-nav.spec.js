// The row detail panel steps through records in the order the table shows them.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, openDisplayMenu } = require('./helpers');

async function openDetails(page) {
  await openDisplayMenu(page);
  await page.locator('#vw-detail-toggle').click();
  await page.mouse.click(5, 5);
}

test('Prev and Next step through the records shown', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await openDetails(page);
  await page.locator('.vw-table tbody tr').first().click();

  const panel = page.locator('.vw-detail-panel');
  await expect(panel).toContainText('Record #1');
  await expect(panel).toContainText('1 of 5 shown');
  await expect(panel.getByRole('button', { name: 'Previous record' })).toBeDisabled();

  await panel.getByRole('button', { name: 'Next record' }).click();
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #2');
  await expect(page.locator('.vw-detail-panel')).toContainText('rs002');
  await expect(page.locator('tr.vw-row-current')).toHaveCount(1);

  await page.locator('.vw-detail-panel').getByRole('button', { name: 'Previous record' }).click();
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #1');
});

test('with a filter, Next goes to the next matching record, not the next in the file', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await openDetails(page);
  await page.locator('#vw-search').fill('chr2');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
  await page.locator('.vw-table tbody tr').first().click();
  const panel = page.locator('.vw-detail-panel');
  await expect(panel).toContainText('Record #3');
  await expect(panel).toContainText('1 of 2 shown');
  await panel.getByRole('button', { name: 'Next record' }).click();
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #4');
  await expect(page.locator('.vw-detail-panel').getByRole('button', { name: 'Next record' })).toBeDisabled();
});

test('with the panel open, moving down the table with the keyboard shows the next record', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await openDetails(page);
  await page.locator('.vw-table tbody tr').first().click();
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #1');
  await page.locator('.vw-table-wrap, [tabindex="0"]').filter({ has: page.locator('.vw-table') }).first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #2');
});
