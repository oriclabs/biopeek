// Load and Fetch NCBI: what is entered is checked first, and only a file or
// a sequence is opened. All answers are made up here; nothing leaves the test.
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const RECORDS = { NM_000546: '>NM_000546.6 TP53 mRNA\nCTCAAAAG\n', NP_000537: '>NP_000537.3 p53\nMEEPQSDP\n' };

let asked;
test.beforeEach(async ({ page }) => {
  asked = [];
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    const answer = (status, body) => route.fulfill({ status, body, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' } });
    asked.push(url.hostname + ' ' + (url.searchParams.get('db') || '') + ' ' + (url.searchParams.get('id') || url.pathname));
    if (url.hostname === 'eutils.ncbi.nlm.nih.gov') {
      const id = url.searchParams.get('id');
      if (id === 'NM_500500') return answer(502, 'Bad gateway');
      return RECORDS[id] ? answer(200, RECORDS[id]) : answer(400, 'Error: F a i l e d');
    }
    if (url.hostname === 'rest.uniprot.org') return url.pathname.endsWith('/P04637.fasta') ? answer(200, '>sp|P04637|P53_HUMAN\nMEEPQSDP\n') : answer(404, '<html><body>a > b</body></html>');
    if (url.pathname === '/page.vcf') return answer(200, '<!doctype html><title>Sign in</title>');
    if (url.pathname === '/a.bed') return answer(200, 'chr1\t10\t20\tone\n');
    return route.abort();
  });
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  asked = [];
});

test('a wrong entry is explained under its box, and nothing is sent', async ({ page }) => {
  const box = page.locator('#vw-ncbi-input'), note = page.locator('#vw-ncbi-input-problem');
  await page.locator('#vw-ncbi-fetch-btn').click();
  await expect(note).toContainText('Enter an accession');
  await box.fill('BRCA1');
  await expect(note).toBeHidden();
  await box.press('Enter');
  await expect(note).toContainText('BRCA1 is not an accession');
  await expect(box).toHaveValue('BRCA1');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(box).toBeFocused();
  const link = page.locator('#vw-url-input');
  await link.fill('ftp://ftp.example.org/a.gz');
  await page.locator('#vw-url-load').click();
  await expect(page.locator('#vw-url-input-problem')).toContainText('ftp');
  // The note is below the whole row, not squeezed into it
  const row = await page.locator('#vw-url-load').boundingBox(), under = await page.locator('#vw-url-input-problem').boundingBox();
  expect(under.y).toBeGreaterThanOrEqual(row.y + row.height - 1);
  expect(asked).toEqual([]);
});

test('each accession goes to its own database, and those not found are named', async ({ page }) => {
  await page.locator('#vw-ncbi-input').fill('nm_000546, NP_000537 P04637 NM_999999');
  await page.locator('#vw-ncbi-fetch-btn').click();
  await expect(page.locator('.vw-tab.active')).toContainText('batch_3_sequences.fasta', { timeout: 15000 });
  await expect(page.locator('#vw-count-chip')).toContainText('3');
  await expect(page.getByRole('alert').filter({ hasText: 'NM_999999' })).toContainText('Loaded 3 of 4');
  expect(asked).toEqual(['eutils.ncbi.nlm.nih.gov nucleotide NM_000546', 'eutils.ncbi.nlm.nih.gov protein NP_000537',
    'rest.uniprot.org  /uniprotkb/P04637.fasta', 'eutils.ncbi.nlm.nih.gov nucleotide NM_999999']);
});

test('on a phone the message fits the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#vw-ncbi-input').fill('NM_000546 NM_999999');
  await page.locator('#vw-ncbi-fetch-btn').click();
  const box = await page.getByRole('alert').filter({ hasText: 'NM_999999' }).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.width).toBeGreaterThan(300);
});

test('an error page is not opened as a sequence', async ({ page }) => {
  await page.locator('#vw-ncbi-input').fill('Q99999');
  await page.locator('#vw-ncbi-fetch-btn').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Q99999' })).toContainText('No sequence has the accession');
  await expect(page.locator('.vw-tab')).toHaveCount(0);
});

test('when NCBI is down, the rest is not tried and is named', async ({ page }) => {
  await page.locator('#vw-ncbi-input').fill('NM_500500 NM_000546');
  await page.locator('#vw-ncbi-fetch-btn').click();
  await expect(page.getByRole('alert').filter({ hasText: 'HTTP 502' })).toContainText('Not fetched: NM_500500, NM_000546');
  expect(asked).toHaveLength(1);
});

test('the toolbar window stays open with the reason, and closes when the entry is good', async ({ page }) => {
  await page.locator('#vw-ncbi-input').fill('NM_000546');
  await page.locator('#vw-ncbi-fetch-btn').click();
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await page.locator('#vw-ncbi-toolbar-btn').click();
  const box = page.locator('#vw-ncbi-modal-input');
  await box.fill('rs121434568');
  await page.locator('#vw-ncbi-modal-fetch').click();
  await expect(page.locator('#vw-ncbi-modal-input-problem')).toContainText('dbSNP');
  await expect(box).toHaveValue('rs121434568');
  await box.fill('P04637');
  await box.press('Enter');
  await expect(page.locator('#vw-ncbi-modal')).toHaveCount(0);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
});

test('a link to a web page is refused, and one to a file opens', async ({ page }) => {
  const box = page.locator('#vw-url-input');
  await box.fill('data.example.org/page.vcf');
  await box.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'page.vcf' })).toContainText('leads to a web page');
  await expect(page.locator('.vw-tab')).toHaveCount(0);
  await box.fill('data.example.org/a.bed');
  await box.press('Enter');
  await expect(page.locator('.vw-tab.active')).toContainText('a.bed');
});

test('a link in the address is checked too', async ({ page }) => {
  await page.goto(WEB_URL + '?url=' + encodeURIComponent('https://user:secret@data.example.org/a.bed'));
  await expect(page.getByRole('alert').filter({ hasText: 'cannot be loaded' })).toContainText('password');
  await page.goto(WEB_URL + '?url=' + encodeURIComponent('https://data.example.org/a.bed'));
  await expect(page.locator('.vw-tab.active')).toContainText('a.bed');
});
