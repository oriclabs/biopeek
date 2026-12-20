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

// What an entry without its contents says, and how it opens
const putEntry = (page, entry, withHandle) => page.evaluate(async ([e, h]) => {
  if (h) {
    const dir = await navigator.storage.getDirectory(), fh = await dir.getFileHandle(e.name, { create: true }), w = await fh.createWritable();
    await w.write(h); await w.close();
    e.handle = fh;
  }
  await new Promise((resolve) => {
    const r = indexedDB.open('BioPeekHistory');
    r.onsuccess = () => { const tx = r.result.transaction('files', 'readwrite'); tx.objectStore('files').put(e); tx.oncomplete = () => { r.result.close(); resolve(); }; };
  });
}, [entry, withHandle]);

test('a large file not kept is marked, says why, and asks for the file', async ({ page }) => {
  await start(page);
  await open(page, file('small.bed', 'chr1\t1\t5\n'), 1);
  await putEntry(page, { id: 'big.vcf_1', name: 'big.vcf', format: 'vcf', size: 2.5e9, rowCount: 100000, date: 1, stats: {}, content: null });
  await start(page);
  await expect(page.locator('.vw-recent-note')).toContainText('The last 50 files');
  const big = page.locator('.vw-recent-item', { hasText: 'big.vcf' });
  await expect(big.locator('.vw-recent-large')).toHaveText('Large, choose again');
  await expect(page.locator('.vw-recent-item', { hasText: 'small.bed' }).locator('.vw-recent-cached')).toHaveCount(1);
  const chooser = page.waitForEvent('filechooser');
  await big.click();
  await chooser;
  await expect(page.getByText(/is over the 5 MB BioPeek keeps in this browser\. Choose big\.vcf again to open it\./)).toBeVisible();
});

// A file handle needs a page from http(s) or localhost, so this one is served:
// the browser's private file system gives a real handle, as a drop does.
test('a large file whose place on disk is known opens from there', async ({ page }) => {
  const http = require('node:http'), fs = require('node:fs');
  const web = path.resolve(__dirname, '..', '..', 'dist', 'web');
  const server = http.createServer((req, res) => {
    const p = path.join(web, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    if (!p.startsWith(web) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  const go = async () => { await page.goto(url); await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /); };
  try {
    await go();
    await open(page, file('small.bed', 'chr1\t1\t5\n'), 1);
    await putEntry(page, { id: 'disk.bed_1', name: 'disk.bed', format: 'bed', size: 6e6, rowCount: 2, date: 2, stats: {}, content: null }, 'chr1\t1\t5\nchr2\t1\t9\n');
    await go();
    const item = page.locator('.vw-recent-item', { hasText: 'disk.bed' });
    await expect(item.locator('.vw-recent-large')).toHaveText('Large, from disk');
    await item.click();
    await expect(page.locator('.vw-tab')).toHaveCount(1);
    await expect(page.locator('#vw-count-chip')).toContainText('2');
  } finally {
    server.close();
  }
});
