// Small molecules (SDF, MOL2): a row per molecule, and the 3D view one
// molecule at a time, with distances and angles. The figures are checked in
// tests/unit/molecules.test.js and against RDKit and PubChem in
// scripts/check-molecules.mjs.
const { test, expect } = require('@playwright/test');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const MOL = (name, atoms, bonds) => `${name}\n  hand\n\n${String(atoms.length).padStart(3)}${String(bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000\n` +
  atoms.map(([e, x, y, z]) => `${x.toFixed(4).padStart(10)}${y.toFixed(4).padStart(10)}${z.toFixed(4).padStart(10)} ${e.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`).join('\n') + '\n' +
  bonds.map(([a, b, o]) => `${String(a).padStart(3)}${String(b).padStart(3)}${String(o).padStart(3)}  0`).join('\n') + '\nM  END\n$$$$\n';
// Water at its real shape (0.9572 Å, 104.52°), then ethanol
const FILE = MOL('water', [['O', 0, 0, 0], ['H', 0.9572, 0, 0], ['H', -0.2400, 0.9266, 0]], [[1, 2, 1], [1, 3, 1]]) +
  MOL('ethanol', [['C', 0, 0, 0], ['C', 1.52, 0, 0.3], ['O', 2.03, 1.42, 0]], [[1, 2, 1], [2, 3, 1]]);

test('an SDF opens as a row per molecule, and draws each in 3D with distances and angles', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles([{ name: 'small.sdf', mimeType: 'chemical/x-mdl-sdfile', buffer: Buffer.from(FILE) }]);
  await expect(page.locator('#vw-format-chip')).toHaveText('SDF');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
  await expect(page.locator('.vw-table tbody')).toContainText('C2H6O');
  await page.locator('#vw-view-structure').click();
  await expect(page.locator('.vw-3d-stage')).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
  await expect(page.locator('.vw-tk-detail')).toContainText('water: H2O, 18.015 g/mol');
  await page.getByRole('button', { name: 'Measure' }).click();
  await expect(page.getByRole('button', { name: 'Measure' })).toHaveAttribute('aria-pressed', 'true');
  // Click atoms where 3Dmol draws them: H, O, then the other H
  const at = (k) => page.evaluate((k) => {
    const v = document.querySelector('.vw-3d').biopeekView.viewer, a = v.getModel().selectedAtoms({})[k];
    const s = v.modelToScreen({ x: a.x, y: a.y, z: a.z }), r = document.querySelector('.vw-3d-canvas canvas').getBoundingClientRect();
    return { x: s.x - r.left + window.scrollX, y: s.y - r.top + window.scrollY };
  }, k);
  const canvas = page.locator('.vw-3d-canvas canvas').first();
  await canvas.click({ position: await at(1) });
  await canvas.click({ position: await at(0) });
  await expect(page.locator('.vw-tk-detail')).toContainText('0.96 Å');
  await canvas.click({ position: await at(2) });
  await expect(page.locator('.vw-tk-detail')).toContainText('104.5°');
  await page.getByRole('button', { name: 'Next molecule' }).click();
  await expect(page.getByLabel('Molecule number')).toHaveValue('2');
  await expect(page.locator('.vw-tk-detail')).toContainText('ethanol: C2H6O, 46.069 g/mol');
  await page.getByRole('button', { name: 'Show in table' }).click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
});
