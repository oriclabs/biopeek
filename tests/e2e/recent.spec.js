// Recent files: one entry for each file, however often it is opened or edited.
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
const names = (page) => page.locator('.vw-recent-name');

async function start(page) {
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
}
async function open(page, one, tabs) {
  await page.locator('#vw-file-input').setInputFiles(one);
  await expect(page.locator('.vw-tab')).toHaveCount(tabs);
}
const stored = (page) => page.evaluate(() => new Promise((resolve) => {
  const r = indexedDB.open('BioPeekHistory');
  r.onsuccess = () => { const q = r.result.transaction('files').objectStore('files').getAll(); q.onsuccess = () => { r.result.close(); resolve(q.result.map((e) => e.name + ' ' + e.rowCount).sort()); }; };
}));

test('a file edited and opened again keeps one entry, with the new content', async ({ page }) => {
  await start(page);
  await open(page, file('a.bed', 'chr1\t1\t5\n'), 1);
  await open(page, file('a.bed.old.bed', 'chr1\t1\t5\n'), 2); // a name that begins the same
  await open(page, file('a.bed', 'chr1\t1\t5\nchr2\t1\t9\n'), 3);
  await expect.poll(() => stored(page)).toEqual(['a.bed 2', 'a.bed.old.bed 1']);
  await start(page);
  await expect(names(page)).toHaveText(['a.bed', 'a.bed.old.bed']);
  // Opening it from the list adds no copy either, and gives the new content
  await page.locator('.vw-recent-item').first().click();
  await expect(page.locator('#vw-count-chip')).toContainText('2');
  await start(page);
  await expect(names(page)).toHaveText(['a.bed', 'a.bed.old.bed']);
});

test('pasted texts stay apart unless they are the same', async ({ page }) => {
  await start(page);
  const paste = (text) => page.evaluate((t) => { const d = new DataTransfer(); d.setData('text', t); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, text);
  for (const [text, tabs] of [['>a\nACGT\n', 1], ['>b\nGGCC\n>c\nTT\n', 2], ['>a\nACGT\n', 3]]) {
    await paste(text);
    await expect(page.locator('.vw-tab')).toHaveCount(tabs);
  }
  await expect.poll(() => stored(page)).toEqual(['pasted.fasta 1', 'pasted.fasta 2']);
});

test('copies kept by earlier versions are cleared, the newest stays', async ({ page }) => {
  await start(page);
  await open(page, file('b.bed', 'chr1\t1\t5\n'), 1);
  await expect.poll(() => stored(page)).toEqual(['b.bed 1']);
  await page.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.open('BioPeekHistory');
    r.onsuccess = () => { const tx = r.result.transaction('files', 'readwrite'), s = tx.objectStore('files');
      for (let i = 1; i < 5; i++) s.put({ id: 'b.bed_' + i, name: 'b.bed', format: 'bed', size: 3, rowCount: 100 + i, date: i, stats: {}, content: 'old' });
      tx.oncomplete = () => { r.result.close(); resolve(); }; };
  }));
  await start(page);
  await expect(names(page)).toHaveText(['b.bed']);
  await expect.poll(() => stored(page)).toEqual(['b.bed 1']);
});
