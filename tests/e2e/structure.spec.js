// 3D structures: the table in both builds, the 3D view in the web app, and
// the extension's way to it. The reading itself is checked against gemmi in
// tests/unit/structure.test.js.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { openViewer, lowContrastText, setTheme } = require('./helpers');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const FILE = (name) => path.join(__dirname, '..', 'fixtures', 'structures', name);
const detail = (page) => page.locator('.vw-tk-detail');

async function openWeb(page, files) {
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  await page.locator('#vw-file-input').setInputFiles(files);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}
async function open3d(page) {
  await page.locator('#vw-view-structure').click();
  await expect(page.locator('.vw-3d-stage')).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
}
/** How many different colours the drawing has: 1 is an empty view. */
const colours = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => {
  const from = document.querySelector('.vw-3d-canvas canvas'), c = document.createElement('canvas');
  c.width = 300; c.height = 200;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(from, 0, 0, 300, 200);
  done(new Set(new Uint32Array(g.getImageData(0, 0, 300, 200).data.buffer)).size);
})));
/** 1CRN twice, as two models, the second moved. */
function twoModels() {
  const atoms = fs.readFileSync(FILE('1CRN.pdb'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('ATOM'));
  const moved = atoms.map((l) => l.slice(0, 30) + (Number(l.slice(30, 38)) + 5).toFixed(3).padStart(8) + l.slice(38));
  return { name: 'two.pdb', mimeType: 'text/plain', buffer: Buffer.from(['MODEL        1', ...atoms, 'ENDMDL', 'MODEL        2', ...moved, 'ENDMDL', 'END', ''].join('\n')) };
}

for (const name of ['1CRN.pdb', '1CRN.cif']) {
  test(`${name} opens as a table of residues and in 3D, without asking any server`, async ({ page }) => {
    const asked = [];
    page.on('request', (r) => { if (/^(https?|wss?):/.test(r.url())) asked.push(r.url()); });
    await openWeb(page, FILE(name));
    await expect(page.locator('#vw-count-chip')).toContainText('46');
    await expect(page.locator('.vw-table tbody tr').first()).toContainText('THR');
    await expect(page.locator('.vw-validation, .vw-error-panel')).toHaveCount(0);
    expect(await page.locator('script[src*="3dmol"]').count()).toBe(0); // not before it is needed
    await open3d(page);
    expect(await colours(page)).toBeGreaterThan(50);
    await expect(page.locator('.vw-3d-legend')).toContainText('Chain A');
    expect(asked).toEqual([]);
  });
}

test('a residue is found by name or by a click, and shown in the table', async ({ page }) => {
  await openWeb(page, FILE('1CRN.pdb'));
  await open3d(page);
  const find = page.getByLabel('Go to a residue');
  await find.fill('A:999');
  await find.press('Enter');
  await expect(detail(page)).toContainText('No residue A:999');
  await find.fill('A:10');
  await find.press('Enter');
  await expect(detail(page)).toContainText('ARG 10, chain A, protein, helix');
  await page.waitForTimeout(600); // it moves there
  // The residue is in the middle now; a click near it names one
  await page.getByLabel('Show as').selectOption('sphere');
  const box = await page.locator('.vw-3d-stage').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(detail(page)).toContainText(/^[A-Z]{3} \d+, chain A/);
  const number = (await detail(page).textContent()).match(/^[A-Z]{3} (\d+)/)[1];
  await page.getByRole('button', { name: 'Show in table' }).click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await expect(page.locator('.vw-table tbody')).toContainText(new RegExp(`\\b${number}\\b`));
});

test('every drawing and colouring shows something, also after another file', async ({ page }) => {
  await openWeb(page, FILE('1CRN.pdb'));
  await open3d(page);
  for (const colour of ['residue', 'bfactor', 'plddt', 'chain']) {
    await page.getByLabel('Colour by').selectOption(colour);
    expect(await colours(page), colour).toBeGreaterThan(50);
  }
  for (const shape of ['surface', 'sphere', 'stick']) {
    await page.getByLabel('Show as').selectOption(shape);
    await expect(page.locator('.vw-3d-stage > .vw-3d-message')).toBeHidden({ timeout: 30000 });
    expect(await colours(page), shape).toBeGreaterThan(50);
  }
  // 3Dmol's viewers share one WebGL context: what Sticks left switched on
  // once made the next view empty
  await page.locator('#vw-file-input').setInputFiles(twoModels());
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await open3d(page);
  expect(await colours(page)).toBeGreaterThan(50);
  await page.getByLabel('Model').selectOption('2');
  expect(await colours(page)).toBeGreaterThan(50);
});

test('3D also works where the browser cannot draw off the page', async ({ page }) => {
  await page.addInitScript(() => { const get = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function(kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); }; });
  await openWeb(page, FILE('1CRN.pdb'));
  for (let i = 0; i < 2; i++) {
    await open3d(page);
    expect(await colours(page)).toBeGreaterThan(50);
    await page.locator('#vw-view-table').click();
  }
  expect(await page.evaluate(() => typeof OffscreenCanvas)).toBe('function');
});

test('the picture is saved as a PNG', async ({ page }) => {
  await openWeb(page, FILE('1CRN.cif'));
  await open3d(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save PNG' }).click()]);
  expect(download.suggestedFilename()).toBe('1CRN.png');
  const png = fs.readFileSync(await download.path());
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  expect(png.length).toBeGreaterThan(10000);
});

test('the keyboard opens the view and turns it', async ({ page }) => {
  await openWeb(page, { name: '1crn.pdb.gz', mimeType: 'application/gzip', buffer: zlib.gzipSync(fs.readFileSync(FILE('1CRN.pdb'))) });
  await page.keyboard.press('6');
  const stage = page.locator('.vw-3d-stage');
  await expect(stage).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
  await stage.focus();
  const shot = () => page.evaluate(() => new Promise((d) => setTimeout(() => d(document.querySelector('.vw-3d-canvas canvas').toDataURL()), 200)));
  const before = await shot();
  await page.keyboard.press('ArrowLeft');
  expect(await shot()).not.toBe(before);
});

for (const dark of [true, false]) {
  test(`the 3D view's text is readable on ${dark ? 'dark' : 'light'}`, async ({ page }) => {
    await openWeb(page, FILE('1CRN.pdb'));
    await open3d(page);
    await setTheme(page, dark);
    await page.getByLabel('Colour by').selectOption('plddt');
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  });
}

test('in the extension, the structure draws in 3D as in the web app', async ({ page }) => {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(FILE('1CRN.pdb'));
  await expect(page.locator('#vw-count-chip')).toContainText('46');
  await open3d(page);
  await expect(page.locator('.vw-3d-stage > .vw-3d-message')).toBeHidden({ timeout: 30000 });
  await expect(page.getByText('The 3D view is in the BioPeek web app')).toHaveCount(0);
  expect(await colours(page)).toBeGreaterThan(50);
  // the extension's own copy, with 3Dmol.js's eval taken out
  const src = await page.locator('script[src*="3dmol"]').getAttribute('src');
  expect(src).toBe('3dmol.js');
  expect(fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'extension', 'chrome', '3dmol.js'), 'utf8')).not.toContain('eval(');
});

test('an atom list missing a value per row: a warning and a plain 3D message, no script error', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const lines = fs.readFileSync(FILE('1CRN.cif'), 'utf8').split(/\r?\n/);
  // Drop the alternate-location value ('.') from every atom row: 1CRN's rows then miss one value each.
  const broken = lines.map((l) => (/^(ATOM|HETATM) /.test(l) ? l.replace(/^(\S+\s+\S+\s+\S+\s+\S+\s+)\.\s+/, '$1') : l)).join('\n');
  await openWeb(page, { name: 'broken.cif', mimeType: 'text/plain', buffer: Buffer.from(broken) });
  await expect(page.locator('#vw-file-warning')).toContainText('do not fill whole rows');
  await page.locator('#vw-view-structure').click();
  await expect(page.locator('.vw-3d-message')).toContainText('its atom list does not line up');
  expect(errors).toEqual([]);
});

/** 1CRN as chain A, a moved copy as chain B, and a ligand by THR 21 of A. */
function twoChainsAndLigand() {
  const atoms = fs.readFileSync(FILE('1CRN.pdb'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('ATOM'));
  const moved = atoms.map((l) => l.slice(0, 21) + 'B' + l.slice(22, 30) + (Number(l.slice(30, 38)) + 40).toFixed(3).padStart(8) + l.slice(38));
  const ca = atoms.find((l) => l.slice(12, 16) === ' CA ' && Number(l.slice(22, 26)) === 21);
  const [x, y, z] = [30, 38, 46].map((s) => Number(ca.slice(s, s + 8)));
  const lig = (n, dx) => 'HETATM' + String(700 + n).padStart(5) + '  C' + n + '  LIG A 101    ' + [x + dx, y, z].map((v) => v.toFixed(3).padStart(8)).join('') + '  1.00 10.00           C';
  return { name: 'pair.pdb', mimeType: 'text/plain', buffer: Buffer.from([...atoms, 'TER', ...moved, 'TER', lig(1, 3), lig(2, 4.4), 'END', ''].join('\n')) };
}

test('the sequence strip follows the view, and the keyboard walks it', async ({ page }) => {
  await openWeb(page, FILE('1CRN.pdb'));
  await open3d(page);
  const strip = page.locator('.vw-3d-seq');
  await expect(strip.locator('.vw-3d-seq-res')).toHaveCount(46);
  await expect(strip).toContainText('TTCCPSIVARSNFNVCRLPGTPEAICATYTGCIIIPGATCPGDYAN');
  await strip.locator('.vw-3d-seq-res').nth(20).click();
  await expect(detail(page)).toContainText('THR 21');
  await expect(strip.locator('.vw-3d-seq-on')).toHaveText('T');
  await strip.press('ArrowRight');
  await expect(detail(page)).toContainText('PRO 22');
  await page.locator('.vw-3d-find').fill('A:5');
  await page.locator('.vw-3d-find').press('Enter');
  await expect(strip.locator('.vw-3d-seq-on')).toHaveAttribute('title', /PRO 5/);
});

test('a pocket names the residues near a ligand; chains and ligands can be hidden', async ({ page }) => {
  await openWeb(page, [twoChainsAndLigand()]);
  await open3d(page);
  await expect(page.locator('.vw-3d-seq-lig')).toHaveText('LIG');
  await page.getByLabel('Pocket').selectOption({ label: 'LIG 101 A' });
  await expect(detail(page)).toContainText(/residues? within 5 Å of LIG 101 \(chain A\):.*THR 21/);
  await expect(detail(page)).not.toContainText(' B,');
  await page.locator('.vw-3d-chains summary').click();
  await page.locator('.vw-3d-chainlist').getByLabel('B').uncheck();
  await page.getByLabel('Ligands').uncheck();
  await page.waitForTimeout(700); // it moves to the pocket
  expect(await colours(page)).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'Show ligand in table' }).click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await expect(page.locator('.vw-table tbody')).toContainText('LIG');
});

test('Measure gives the length of a bond and an angle', async ({ page }) => {
  // THR 21 of 1CRN alone, so no other atom is in front
  const thr = fs.readFileSync(FILE('1CRN.pdb'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('ATOM') && Number(l.slice(22, 26)) === 21);
  await openWeb(page, [{ name: 'thr.pdb', mimeType: 'text/plain', buffer: Buffer.from(thr.concat(['END', '']).join('\n')) }]);
  await open3d(page);
  await page.getByLabel('Show as').selectOption('stick');
  await page.getByRole('button', { name: 'Measure' }).click();
  await expect(page.getByRole('button', { name: 'Measure' })).toHaveAttribute('aria-pressed', 'true');
  const at = (name) => page.evaluate((name) => {
    const v = document.querySelector('.vw-3d').biopeekView.viewer, a = v.getModel().selectedAtoms({ resi: 21, atom: name })[0];
    const s = v.modelToScreen({ x: a.x, y: a.y, z: a.z }), r = document.querySelector('.vw-3d-canvas canvas').getBoundingClientRect();
    return { x: s.x - r.left + window.scrollX, y: s.y - r.top + window.scrollY };
  }, name);
  const canvas = page.locator('.vw-3d-canvas canvas').first();
  await canvas.click({ position: await at('N') });
  await canvas.click({ position: await at('CA') });
  await expect(detail(page)).toContainText(/Distance from THR 21 A N to THR 21 A CA: 1\.[45]\d Å/);
  await canvas.click({ position: await at('C') });
  await expect(detail(page)).toContainText(/1[01]\d\.\d°/);
});

test('Stats has a Ramachandran plot and a contact map; a point opens its row', async ({ page }) => {
  await openWeb(page, FILE('1CRN.pdb'));
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText('Ramachandran plot: φ and ψ of 44 amino acids')).toBeVisible();
  await expect(page.getByText('Contact map: 203 pairs within 8 Å')).toBeVisible();
  await page.locator('svg[aria-label^="Ramachandran"] circle[data-row="20"]').click();
  await expect(page.locator('.vw-table')).toBeVisible();
  await expect(page.locator('.vw-table tbody tr').filter({ hasText: 'THR' }).filter({ hasText: '21' }).first()).toBeVisible();
});
