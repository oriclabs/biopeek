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
