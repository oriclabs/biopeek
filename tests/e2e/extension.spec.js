// @ts-check
// The Chrome build as an installed extension (Edge's is the same build): its
// viewer at chrome-extension://, under the extension's own content security
// policy, with BioLang's WebAssembly readers in their worker, the 3D view,
// the popup and the background worker. The other specs open viewer.html from
// file://, where none of that applies; this one stops a release whose
// extension would not work once installed.
const { test, expect, chromium } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXTENSION = path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome');
const FIXTURES = path.resolve(__dirname, '..', 'fixtures');
const { version } = require('../../package.json');

test.describe.configure({ mode: 'serial' });

/** @type {import('@playwright/test').BrowserContext} */ let context;
/** @type {string} */ let id;

test.beforeAll(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-extension-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', // the headless mode that loads extensions
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  id = new URL(worker.url()).host;
});
test.afterAll(async () => { await context?.close(); });

async function viewer() {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`chrome-extension://${id}/viewer.html`);
  await expect(page.locator('#vw-drop-zone')).toBeVisible();
  return { page, errors };
}

test('the background worker runs and the popup opens', async () => {
  expect(id).toMatch(/^[a-p]{32}$/);
  const popup = await context.newPage();
  const errors = [];
  popup.on('pageerror', (e) => errors.push(String(e)));
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.getByText(`v${version}`)).toBeVisible();
  expect(errors).toEqual([]);
  await popup.close();
});

test('the viewer opens text and binary formats, and BioLang\'s readers run in their worker', async () => {
  const { page, errors } = await viewer();
  const files = ['sample.vcf', 'sample.fastq', 'bam/many.bam', 'readers/edge.bcf', 'readers/embedded.cram', 'readers/tiny.h5ad', 'readers/frame.rds', 'readers/objects.RData'];
  for (const name of files) {
    const before = await page.locator('.vw-tab').count();
    await page.locator('#vw-file-input').setInputFiles(path.join(FIXTURES, name));
    await expect(page.locator('.vw-tab'), name).not.toHaveCount(before, { timeout: 30000 });
    await expect(page.locator('#vw-content tbody tr').first(), name).toBeVisible({ timeout: 30000 });
  }
  expect(errors).toEqual([]);
  await page.close();
});

test('a structure draws in 3D', async () => {
  const { page, errors } = await viewer();
  await page.locator('#vw-file-input').setInputFiles(path.join(FIXTURES, 'structures', '1CRN.pdb'));
  await page.locator('#vw-view-structure').click();
  await expect(page.locator('.vw-3d-stage')).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
  await expect(page.locator('.vw-3d-stage > .vw-3d-message')).toBeHidden({ timeout: 30000 });
  const colours = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => {
    const from = document.querySelector('.vw-3d-canvas canvas'), c = document.createElement('canvas');
    c.width = 300; c.height = 200;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(/** @type {HTMLCanvasElement} */ (from), 0, 0, 300, 200);
    done(new Set(new Uint32Array(g.getImageData(0, 0, 300, 200).data.buffer)).size);
  })));
  expect(colours).toBeGreaterThan(50);
  expect(errors).toEqual([]);
  await page.close();
});
