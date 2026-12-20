// Files BioLang reads for BioPeek (readers.js, readers-worker.js and the
// "readers" WebAssembly build): BCF as VCF, CRAM as SAM, AnnData and 10x
// .h5 as cells and genes, R files as tables. The figures are checked against
// bcftools, samtools, R and scanpy in BioLang's tests and in the validation
// scripts; here, that each opens as it should in the page. A module worker
// does not start from file://, so this page is served over HTTP.
const { test, expect } = require('@playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome');
const FIX = path.resolve(__dirname, '..', 'fixtures', 'readers');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let server, base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port + '/viewer.html';
});
test.afterAll(() => server && server.close());

test.beforeEach(async ({ page }) => {
  await page.goto(base);
  await page.waitForSelector('#vw-drop-zone', { state: 'visible' });
});

const open = (page, ...names) => page.locator('#vw-file-input').setInputFiles(names.map((n) => path.join(FIX, n)));
const firstRow = (page) => page.locator('.vw-table tbody tr').first();

test('a BCF opens as the VCF bcftools view prints for it', async ({ page }) => {
  await open(page, 'edge.bcf');
  await expect(page.locator('#vw-format-chip')).toContainText('BCF', { timeout: 30000 });
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(9);
  // Record 1: 20 14370 rs6054257 G A 29 PASS
  await expect(firstRow(page)).toContainText('rs6054257');
  await expect(firstRow(page)).toContainText('14,370');
  // Raw shows the VCF text BioLang made
  const want = fs.readFileSync(path.join(FIX, 'edge.expected.vcf'), 'utf8').split('\n')[0];
  await page.locator('#vw-view-raw').click();
  await expect(page.locator('.vw-raw, pre').first()).toContainText(want.split('\t').slice(0, 5).join('\t'));
});

test('a CRAM with its reference and index opens as SAM, and a region can be read', async ({ page }) => {
  await open(page, 'v31.cram', 'v31.cram.crai', 'ref.fa', 'ref.fa.fai');
  await expect(page.locator('#vw-format-chip')).toContainText('CRAM', { timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(1); // the reference is not a tab of its own
  await expect(page.locator('.vw-table thead')).toContainText('QNAME');
  await expect(page.locator('.vw-table tbody tr')).not.toHaveCount(0);
  await expect(page.locator('.vw-table')).toContainText('MD:Z:'); // put back, as samtools does
});

test('a CRAM without the reference it needs says to open it with one', async ({ page }) => {
  await open(page, 'v31.cram');
  await expect(page.getByText('Could not read this CRAM file')).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/together with the FASTA it was written against/)).toBeVisible();
});

test('a CRAM that carries its bases opens alone, with MD and NM from them', async ({ page }) => {
  await open(page, 'embedded.cram');
  await expect(page.locator('#vw-format-chip')).toContainText('CRAM', { timeout: 30000 });
  await expect(page.locator('.vw-table tbody tr')).not.toHaveCount(0);
  await expect(page.locator('.vw-table')).toContainText('MD:Z:');
  await expect(page.locator('.vw-table')).toContainText('NM:i:');
});

test('a CRAM opened with its .crai reads one region on its own', async ({ page }) => {
  await open(page, 'v31.cram', 'v31.cram.crai', 'ref.fa', 'ref.fa.fai');
  await expect(page.locator('#vw-format-chip')).toContainText('CRAM', { timeout: 30000 });
  const all = await page.locator('.vw-table tbody tr').count();
  await page.locator('#vw-view-stats').click();
  await page.locator('.vw-shared-region').fill('chr1:1000-2000');
  await page.getByRole('button', { name: 'Read this region' }).click();
  await expect(page.getByText(/of chr1:1000-2000/)).toBeVisible({ timeout: 30000 });
  await page.locator('#vw-view-table').click();
  await expect(page.locator('.vw-table tbody tr').first()).toBeVisible();
  const some = await page.locator('.vw-table tbody tr').count();
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(all);
});

test('an AnnData file opens as its cells, with counts, obs and the UMAP, and its genes', async ({ page }) => {
  await open(page, 'tiny.h5ad');
  await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 30000 });
  await expect(page.locator('#vw-format-chip')).toContainText('AnnData');
  const head = page.locator('.vw-table thead');
  for (const c of ['barcode', 'total_counts', 'n_genes_by_counts', 'pct_counts_mt', 'cluster', 'umap_1', 'umap_2']) await expect(head).toContainText(c);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(40);
  // Cell 1, as scanpy gives it: 4,619 counts, 19.3332% mitochondrial
  await expect(firstRow(page)).toContainText('AAACCCAAGGAGAGTA-1');
  await expect(firstRow(page)).toContainText('4,619');
  await expect(firstRow(page)).toContainText('19.33');
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Cells (barcodes)' })).toContainText('40');
  await expect(page.locator('.vw-stat-card', { hasText: 'Matrix (X)' })).toContainText('Sparse');
  await expect(page.getByText('Genes with the most counts')).toBeVisible();
  // The genes tab: var and scanpy's per-gene counts
  await page.locator('.vw-tab').nth(1).click();
  await expect(page.locator('.vw-table thead')).toContainText('n_cells_by_counts');
  await expect(page.locator('.vw-table tbody tr')).not.toHaveCount(0);
});

test('a 10x .h5 opens as the .mtx view shows the same matrix', async ({ page }) => {
  await open(page, 'tiny_filtered_feature_bc_matrix.h5');
  await expect(page.locator('#vw-format-chip')).toContainText('10x matrix', { timeout: 30000 });
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(40);
  await expect(firstRow(page)).toContainText('4,619');
  await expect(page.locator('.vw-table thead')).toContainText('pct_counts_ribo');
});

test('R files open as their tables, and what is not a table says what it is', async ({ page }) => {
  await open(page, 'frame.rds');
  await expect(page.locator('#vw-format-chip')).toContainText('R', { timeout: 30000 });
  await expect(page.locator('.vw-table thead')).toContainText('gene');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(5);
  await expect(firstRow(page)).toContainText('TP53');
  await open(page, 'rownames.rds');
  await expect(page.locator('.vw-table thead')).toContainText('rownames');
  await open(page, 'objects.RData');
  await expect(page.locator('.vw-tab', { hasText: 'objects.RData b' })).toBeVisible();
  await expect(page.getByText(/1 other object in objects.RData: a/)).toBeVisible();
});

test('a CRAM in a session is the CRAM with its index and reference, not the SAM shown for it', async ({ page }) => {
  await open(page, 'v31.cram', 'v31.cram.crai', 'ref.fa', 'ref.fa.fai');
  await expect(page.locator('#vw-format-chip')).toContainText('CRAM', { timeout: 30000 });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('save session');
  await page.getByRole('option', { name: /Save this session/ }).click();
  const ask = page.getByRole('dialog', { name: 'Save this session' });
  await ask.getByLabel('Name').fill('a cram');
  await ask.getByLabel('Name').press('Enter');
  await expect(page.getByText('Session saved: a cram')).toBeVisible();
  await page.locator('.vw-tab-close').first().click();
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'a cram', exact: true }).click();
  // Given through a file input, there is no way back to the files on disk:
  // they are named, and no SAM tab stands in for the CRAM
  await expect(page.getByText(/choose it again: v31\.cram \(with v31\.cram\.crai, ref\.fa, ref\.fa\.fai\)/)).toBeVisible();
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

// A file dropped from disk, as Chrome gives it: with a handle to open it from
// again. The page's own private file system (OPFS) gives real handles.
const dropFromDisk = (page, name, bytes) => page.evaluate(async ({ name, data }) => {
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
  await w.close();
  const file = await handle.getFile();
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { files: [file], types: ['Files'], items: [{ kind: 'file', getAsFile: () => file, getAsFileSystemHandle: () => Promise.resolve(handle) }] } });
  document.dispatchEvent(e);
}, { name, data: Buffer.from(bytes).toString('base64') });

const saveAndClose = async (page, name) => {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('save session');
  await page.getByRole('option', { name: /Save this session/ }).click();
  const ask = page.getByRole('dialog', { name: 'Save this session' });
  await ask.getByLabel('Name').fill(name);
  await ask.getByLabel('Name').press('Enter');
  await expect(page.getByText('Session saved: ' + name)).toBeVisible();
  while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click();
};

test('an AnnData file in a session opens again with its genes tab, and not when it has changed', async ({ page }) => {
  const h5ad = fs.readFileSync(path.join(FIX, 'tiny.h5ad'));
  await dropFromDisk(page, 'tiny.h5ad', h5ad);
  await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 30000 });
  await page.locator('.vw-tab').filter({ hasText: 'genes' }).click();
  await page.locator('#vw-search').fill('RPL22');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(1);
  await saveAndClose(page, 'cells');
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'cells', exact: true }).click();
  await expect(page.getByText(/Session opened: 2 files/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await expect(page.locator('#vw-search')).toHaveValue('RPL22'); // the genes tab, as it was
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(1);
  // The same name, other contents: neither tab opens
  while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click();
  await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('tiny.h5ad');
    const w = await h.createWritable({ keepExistingData: true });
    await w.write({ type: 'write', position: 200, data: new Uint8Array([1, 2, 3, 4]) });
    await w.close();
  });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'cells', exact: true }).click();
  await expect(page.getByText(/its contents differ\): tiny\.h5ad/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

test('a CRAM opened without its .crai says regions need it', async ({ page }) => {
  await open(page, 'v31.cram', 'ref.fa', 'ref.fa.fai');
  await expect(page.locator('#vw-format-chip')).toContainText('CRAM', { timeout: 30000 });
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText(/No \.crai index was opened with this CRAM/)).toBeVisible();
});

test('a closed genes tab stays closed when the session opens again', async ({ page }) => {
  await dropFromDisk(page, 'tiny.h5ad', fs.readFileSync(path.join(FIX, 'tiny.h5ad')));
  await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 30000 });
  await page.locator('.vw-tab').filter({ hasText: 'genes' }).locator('.vw-tab-close').click();
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await saveAndClose(page, 'cells only');
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'cells only', exact: true }).click();
  await expect(page.getByText(/Session opened: 1 file/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await expect(page.locator('.vw-tab')).not.toContainText('genes');
});

test('a file of the session that cannot be read does not take another file opened meanwhile', async ({ page }) => {
  await dropFromDisk(page, 'tiny.h5ad', fs.readFileSync(path.join(FIX, 'tiny.h5ad')));
  await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 30000 });
  await saveAndClose(page, 'to break');
  // The file on disk is damaged after the session was saved
  await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('tiny.h5ad');
    const w = await h.createWritable({ keepExistingData: true });
    await w.write({ type: 'write', position: 8, data: new Uint8Array(4096) });
    await w.close();
  });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'to break', exact: true }).click();
  await page.locator('#vw-file-input').setInputFiles({ name: 'other.csv', mimeType: 'text/plain', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.getByText(/Could not be opened: tiny\.h5ad/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab').filter({ hasText: 'other.csv' })).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.locator('.vw-tab').filter({ hasText: 'other.csv' })).toHaveCount(1);
});

test('a file of the same name opened while a session opens is left alone', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv', Buffer.from(big.join('\n') + '\n')); // about 11 MB
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'long one');
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'long one', exact: true }).click();
  // the person opens another long.csv while the session's is still loading
  await page.locator('#vw-file-input').setInputFiles({ name: 'long.csv', mimeType: 'text/plain', buffer: Buffer.from('id,value\n1,one\n') });
  await expect(page.getByText(/Session opened: 1 file/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/contents differ/)).toHaveCount(0);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
});

test('another file failing while a session opens does not let a changed file through', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv', Buffer.from(big.join('\n') + '\n'));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'long, then changed');
  await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv');
    const w = await h.createWritable({ keepExistingData: true });
    await w.write({ type: 'write', position: 5000000, data: new TextEncoder().encode('9') });
    await w.close();
  });
  // a slow disk: reading the large file takes a moment (its pieces too)
  await page.evaluate(() => {
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function(...a) { const s = slice.apply(this, a); s.__big = this.size > 1e6 || this.__big; return s; };
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function(blob) {
      if (blob.__big || blob.size > 1e6) setTimeout(() => read.call(this, blob), 1500); else read.call(this, blob);
    };
  });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'long, then changed', exact: true }).click();
  await page.waitForTimeout(500);
  // a file BioPeek does not open, given while the session's is loading
  await expect(page.locator('.vw-tab').filter({ hasText: 'long.csv' })).toHaveCount(0);
  await page.locator('#vw-file-input').setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from('{"a": 1}') });
  await expect(page.getByText(/contents differ.*long\.csv/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab').filter({ hasText: 'long.csv' })).toHaveCount(0);
});

test('closing a tab while a session opens does not let a changed file through', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv', Buffer.from(big.join('\n') + '\n'));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'long to change');
  await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv');
    const w = await h.createWritable({ keepExistingData: true });
    await w.write({ type: 'write', position: 5000000, data: new TextEncoder().encode('9') });
    await w.close();
  });
  // a tab is open when the session starts to open
  await page.locator('#vw-file-input').setInputFiles({ name: 'other.csv', mimeType: 'text/plain', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  // a slow disk: reading the session's file takes a moment
  await page.evaluate(() => {
    const getFile = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = function() { return new Promise((r) => setTimeout(r, 1500)).then(() => getFile.call(this)); };
  });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('open session: long to change');
  await page.getByRole('option', { name: /Open session: long to change/ }).click();
  await page.waitForTimeout(500);
  // and is closed while that file loads
  await expect(page.locator('.vw-tab').filter({ hasText: 'long.csv' })).toHaveCount(0);
  await page.locator('.vw-tab').filter({ hasText: 'other.csv' }).locator('.vw-tab-close').click();
  await expect(page.getByText(/contents differ.*long\.csv/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab').filter({ hasText: 'long.csv' })).toHaveCount(0);
});

test('a large Zstandard file in a session opens again from disk', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv.zst', require('node:zlib').zstdCompressSync(Buffer.from(big.join('\n') + '\n')));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'zst');
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'zst', exact: true }).click();
  await expect(page.getByText(/Session opened: 1 file/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  // changed on disk since: named as the .zst it is there
  while (await page.locator('.vw-tab').count()) await page.locator('.vw-tab-close').first().click();
  big[300000] = '300000,changed';
  await page.evaluate(async (data) => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv.zst');
    const w = await h.createWritable();
    await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await w.close();
  }, require('node:zlib').zstdCompressSync(Buffer.from(big.join('\n') + '\n')).toString('base64'));
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'zst', exact: true }).click();
  await expect(page.getByText(/its contents differ\): long\.csv\.zst/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

test('a large Zstandard file that cannot be found asks for the .zst', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  // from a file input: no way back to it on disk
  await page.locator('#vw-file-input').setInputFiles({ name: 'long.csv.zst', mimeType: 'application/zstd', buffer: require('node:zlib').zstdCompressSync(Buffer.from(big.join('\n') + '\n')) });
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'zst gone');
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'zst gone', exact: true }).click();
  await expect(page.getByText(/choose it again: long\.csv\.zst/)).toBeVisible({ timeout: 30000 });
});

test('a file that opens after the session stopped waiting is checked and shown as saved', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv', Buffer.from(big.join('\n') + '\n'));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await page.locator('#vw-search').fill('row4242');
  await expect(page.locator('#vw-footer-filter')).toContainText(/filtered/);
  await saveAndClose(page, 'slow one');
  // a slow disk, and a session that stops waiting sooner than it would
  await page.evaluate(() => {
    window.__biopeekSessionWait = 300;
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function(...a) { const s = slice.apply(this, a); s.__big = this.size > 1e6 || this.__big; return s; };
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function(blob) {
      if (blob.__big || blob.size > 1e6) setTimeout(() => read.call(this, blob), 1500); else read.call(this, blob);
    };
  });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'slow one', exact: true }).click();
  await expect(page.getByText(/Still opening.*long\.csv/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/long\.csv has opened, as the session saved it/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#vw-search')).toHaveValue('row4242');
  // the search applied: only the rows holding row4242 (row4242, row42420...)
  await expect(page.locator('#vw-footer-filter')).toContainText(/filtered/);
  const values = await page.locator('.vw-table tbody tr td:nth-child(3)').allTextContents();
  expect(values.length).toBeGreaterThan(0);
  expect(values.every((v) => v.includes('row4242'))).toBe(true);
});

test('a file that opens late does not take the front from the session\'s own front tab', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await dropFromDisk(page, 'long.csv', Buffer.from(big.join('\n') + '\n'));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await page.locator('#vw-file-input').setInputFiles({ name: 'small.csv', mimeType: 'text/plain', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await expect(page.locator('.vw-tab.active')).toContainText('small.csv');
  await saveAndClose(page, 'front');
  await page.evaluate(() => {
    window.__biopeekSessionWait = 300;
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function(...a) { const s = slice.apply(this, a); s.__big = this.size > 1e6 || this.__big; return s; };
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function(blob) {
      if (blob.__big || blob.size > 1e6) setTimeout(() => read.call(this, blob), 1500); else read.call(this, blob);
    };
  });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'front', exact: true }).click();
  await expect(page.getByText(/long\.csv has opened, as the session saved it/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await expect(page.locator('.vw-tab.active')).toContainText('small.csv');
});

test('a .zst in a session is asked for by its own name after the recent files are cleared', async ({ page }) => {
  const big = ['id,value'];
  for (let i = 0; i < 600000; i++) big.push(i + ',row' + i);
  await page.locator('#vw-file-input').setInputFiles({ name: 'long.csv.zst', mimeType: 'application/zstd', buffer: require('node:zlib').zstdCompressSync(Buffer.from(big.join('\n') + '\n')) });
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'zst cleared');
  await page.locator('#vw-clear-history').click();
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'zst cleared', exact: true }).click();
  await expect(page.getByText(/choose it again: long\.csv\.zst/)).toBeVisible({ timeout: 30000 });
});

// Reading a large named file takes ms longer (a slow disk), its pieces too
const slowFiles = (page, delays) => page.evaluate((delays) => {
  const slice = Blob.prototype.slice;
  Blob.prototype.slice = function(...a) { const s = slice.apply(this, a); s.__name = this.name || this.__name; s.__big = this.size > 1e5 || this.__big; return s; };
  const read = FileReader.prototype.readAsArrayBuffer;
  FileReader.prototype.readAsArrayBuffer = function(blob) {
    const ms = (blob.__big || blob.size > 1e5) && delays[blob.name || blob.__name];
    if (ms) setTimeout(() => read.call(this, blob), ms); else read.call(this, blob);
  };
}, delays);
const bigCsv = (marker) => {
  const rows = ['id,value'];
  for (let i = 0; i < 600000; i++) rows.push(i + ',' + (i === 5 && marker ? marker : 'row' + i));
  return Buffer.from(rows.join('\n') + '\n');
};

test('a changed file is never drawn while it is checked', async ({ page }) => {
  await dropFromDisk(page, 'long.csv', bigCsv(null));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'unseen');
  await page.evaluate(async (data) => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv');
    const w = await h.createWritable();
    await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await w.close();
    window.__seen = false;
    new MutationObserver(() => { if (document.body.textContent.includes('CHANGEDMARK')) window.__seen = true; })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
  }, bigCsv('CHANGEDMARK').toString('base64'));
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'unseen', exact: true }).click();
  await expect(page.getByText(/its contents differ\): long\.csv/)).toBeVisible({ timeout: 30000 });
  expect(await page.evaluate(() => window.__seen)).toBe(false);
});

test('two files that open late, in either order, leave the session\'s own front tab in front', async ({ page }) => {
  await dropFromDisk(page, 'b.csv', bigCsv(null));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await dropFromDisk(page, 'a.csv', bigCsv(null));
  await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 30000 });
  await expect(page.locator('.vw-tab.active')).toContainText('a.csv');
  await saveAndClose(page, 'two late');
  await page.evaluate(() => { window.__biopeekSessionWait = 200; });
  // a.csv, the front tab, opens last
  await slowFiles(page, { 'a.csv': 3000, 'b.csv': 1200 });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'two late', exact: true }).click();
  await expect(page.getByText(/a\.csv has opened, as the session saved it/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await expect(page.locator('.vw-tab.active')).toContainText('a.csv');
});

test('another file of the same name failing does not let a changed session file through', async ({ page }) => {
  await dropFromDisk(page, 'long.csv.zst', require('node:zlib').zstdCompressSync(bigCsv(null)));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'same name');
  await page.evaluate(async (data) => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv.zst');
    const w = await h.createWritable();
    await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await w.close();
  }, require('node:zlib').zstdCompressSync(bigCsv('CHANGEDMARK')).toString('base64'));
  await slowFiles(page, { 'long.csv.zst': 1500 });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'same name', exact: true }).click();
  await page.waitForTimeout(300);
  // a damaged file of the same name, opened meanwhile, fails at once
  await page.locator('#vw-file-input').setInputFiles({ name: 'long.csv.zst', mimeType: 'application/zstd', buffer: Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0, 0, 0, 0]) });
  await expect(page.getByText(/opened late, but is not the file the session was saved with/)).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.vw-tab').filter({ hasText: 'long.csv' })).toHaveCount(0);
});

test('nothing can be exported from a tab while it is checked', async ({ page }) => {
  await dropFromDisk(page, 'long.csv', bigCsv(null));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'no export');
  await page.evaluate(async (data) => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('long.csv');
    const w = await h.createWritable();
    await w.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await w.close();
    // reading it through for its SHA-256 takes a while
    const ab = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function() { const big = this.size > 1e6; return (big ? new Promise((r) => setTimeout(r, 4000)) : Promise.resolve()).then(() => ab.call(this)); };
  }, bigCsv('CHANGEDMARK').toString('base64'));
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await page.locator('#vw-sessions-panel').getByRole('button', { name: 'no export', exact: true }).click();
  await expect(page.getByText(/Checking long\.csv is the file the session was saved with/)).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: /^Export/ }).click();
  await expect(page.getByText(/Wait until long\.csv is checked/)).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox', { name: 'Search the table, or type a command' })).toHaveCount(0);
  await page.keyboard.press('Control+c');
  await expect(page.getByText(/its contents differ\): long\.csv/)).toBeVisible({ timeout: 30000 });
  expect(downloads).toBe(0);
  expect(await page.evaluate(() => document.body.textContent.includes('CHANGEDMARK'))).toBe(false);
});

test('the Excel report of all tabs names a tab still being checked, with no sheet', async ({ page }) => {
  await dropFromDisk(page, 'long.csv', bigCsv(null));
  await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 30000 });
  await saveAndClose(page, 'pending');
  await page.locator('#vw-file-input').setInputFiles({ name: 'small.csv', mimeType: 'text/plain', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await page.evaluate(() => {
    const ab = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function() { const big = this.size > 1e6; return (big ? new Promise((r) => setTimeout(r, 6000)) : Promise.resolve()).then(() => ab.call(this)); };
  });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search the table, or type a command' }).fill('open session: pending');
  await page.getByRole('option', { name: /Open session: pending/ }).click();
  await expect(page.getByText(/Checking long\.csv is the file the session was saved with/)).toBeVisible({ timeout: 30000 });
  await page.locator('.vw-tab').filter({ hasText: 'small.csv' }).click();
  await page.locator('#vw-export-btn').click();
  const download = page.waitForEvent('download');
  await page.locator('#vw-export-menu div', { hasText: /^Excel report/ }).click();
  const buf = fs.readFileSync(await (await download).path());
  // the parts, as the Excel report test reads them
  const parts = {};
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + csize);
    parts[buf.toString('utf8', p + 46, p + 46 + nlen)] = (method === 8 ? require('node:zlib').inflateRawSync(raw) : raw).toString('utf8');
    p += 46 + nlen + xlen + clen;
  }
  expect(parts['xl/worksheets/sheet1.xml']).toContain('Verification pending');
  expect(parts['xl/worksheets/sheet1.xml']).toContain('>long.csv<');
  expect(parts['xl/workbook.xml']).toContain('name="small"');
  expect(parts['xl/workbook.xml']).not.toContain('name="long"');
  // the message counts only the file exported, and names the one still checked
  await expect(page.getByText('Exported 1 file as an Excel report; 1 file is still being checked, so it is listed but not exported')).toBeVisible();
});
