// Each tab keeps its filters and search while another is shown; the open
// tabs can be saved as a session and opened again, each as it was.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');
const zlib = require('node:zlib');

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
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('save session');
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

async function saveSession(page, name) {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('save session');
  await page.getByRole('option', { name: /Save this session/ }).click();
  const ask = page.getByRole('dialog', { name: 'Save this session' });
  await ask.getByLabel('Name').fill(name);
  await ask.getByLabel('Name').press('Enter');
  await expect(page.getByText('Session saved: ' + name)).toBeVisible();
}
const closeAll = async (page) => { while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click(); };
const give = (page, name, text) => page.locator('#vw-file-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

test('a session does not open another file that has its name and size', async ({ page }) => {
  await give(page, 'reads.csv', 'id,value\n1,first\n');
  await expect(rows(page)).toHaveCount(1);
  await saveSession(page, 'the first');
  await closeAll(page);
  // Same name, same size, other contents: it takes the first one's place
  // in the recent files
  await give(page, 'reads.csv', 'id,value\n2,other\n');
  await expect(rows(page).first()).toContainText('other');
  await closeAll(page);
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'the first', exact: true }).click();
  await expect(page.getByText(/its contents differ.*reads\.csv/)).toBeVisible();
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

test('a session knows a file changed in the middle, its start and end the same', async ({ page }) => {
  const rowsOf = (middle) => { const r = ['id,value']; for (let i = 0; i < 20000; i++) r.push(i + ',' + (i === 10000 ? middle : 'same')); return r.join('\n') + '\n'; };
  await give(page, 'table.csv', rowsOf('aaaa'));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await saveSession(page, 'before the change');
  await closeAll(page);
  await give(page, 'table.csv', rowsOf('bbbb'));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await closeAll(page);
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'before the change', exact: true }).click();
  await expect(page.getByText(/its contents differ.*table\.csv/)).toBeVisible();
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

test('a large file shown in part is kept in a session, or named when it cannot be', async ({ page }) => {
  const lines = ['##fileformat=VCFv4.2', '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO'];
  for (let i = 1; i <= 400000; i++) lines.push('chr1\t' + i * 10 + '\trs' + i + '\tA\tG\t50\tPASS\tDP=' + (i % 90));
  await page.locator('#vw-file-input').setInputFiles({ name: 'big.vcf.gz', mimeType: 'application/gzip', buffer: zlib.gzipSync(lines.join('\n') + '\n') });
  await expect(page.locator('#vw-format-chip')).toContainText('VCF', { timeout: 30000 });
  await expect(page.getByText(/total records \(preview mode\)/)).toBeVisible(); // only a part of it is loaded
  await loadFixture(page, 'sample.bed');
  await saveSession(page, 'with a large one');
  await closeAll(page);
  const panel = page.locator('#vw-sessions-panel');
  await expect(panel).toContainText('2 files');
  await panel.getByRole('button', { name: 'with a large one', exact: true }).click();
  // A file given this way has no way back to it on disk: it is named
  await expect(page.getByText(/choose it again: big\.vcf/)).toBeVisible();
  await expect(page.locator('.vw-tab')).toHaveCount(1);
});

test('a session the browser does not keep is not said to be saved', async ({ page }) => {
  await give(page, 'reads.csv', 'id,value\n1,first\n');
  await expect(rows(page)).toHaveCount(1);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) { if (k === 'vw-sessions') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); };
  });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('save session');
  await page.getByRole('option', { name: /Save this session/ }).click();
  const ask = page.getByRole('dialog', { name: 'Save this session' });
  await ask.getByLabel('Name').fill('no room');
  await ask.getByLabel('Name').press('Enter');
  await expect(page.getByText('The session was not saved')).toBeVisible();
  await expect(page.getByText('Session saved: no room')).toHaveCount(0);
});

test('a session may have any name, __proto__ and constructor too', async ({ page }) => {
  await give(page, 'reads.csv', 'id,value\n1,first\n');
  await expect(rows(page)).toHaveCount(1);
  await saveSession(page, '__proto__');
  await saveSession(page, 'constructor');
  await closeAll(page);
  const panel = page.locator('#vw-sessions-panel');
  await expect(panel.getByRole('button', { name: '__proto__', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'constructor', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '__proto__', exact: true }).click();
  await expect(page.locator('.vw-tab')).toHaveCount(1);
});
