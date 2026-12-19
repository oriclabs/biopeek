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
