// @ts-check
// The Stats view's figures for every test fixture, against figures computed
// independently with Biopython, pandas and the format specifications
// (tests/reference/fixtures.json, made by scripts/reference-stats.py; the
// tool versions and each file's sha256 are in it). To make it again after
// a fixture changes:
//   node scripts/check-stats.mjs tests/fixtures --write-reference tests/reference/fixtures.json
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { openViewer, loadFixture } = require('./helpers');
const { agree, readCards } = require('../../scripts/stats-compare.cjs');

const reference = require('../reference/fixtures.json');
const fixtures = path.resolve(__dirname, '..', 'fixtures');
const files = Object.keys(reference).filter((name) => !name.startsWith('_') && reference[name].figures);

test.describe('stats against an independent reference', () => {
  for (const name of files) {
    test(name, async ({ page }) => {
      const ref = reference[name];
      // CRLF read as LF, as the reference script sums it (Windows checkouts)
      let bytes = fs.readFileSync(path.join(fixtures, name));
      if (!name.endsWith('.gz')) bytes = Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
      expect(crypto.createHash('sha256').update(bytes).digest('hex'), 'the fixture changed: make the reference again').toBe(ref.sha256);
      await openViewer(page);
      await loadFixture(page, name);
      await page.keyboard.press('2');
      await page.waitForSelector('#vw-content .vw-stat-card');
      const cards = await page.evaluate(readCards);
      const shown = Object.fromEntries(cards);
      const checked = Object.keys(ref.figures).filter((label) => label in shown);
      expect(checked.length, 'figures in common').toBeGreaterThan(1);
      const differ = checked.filter((label) => !agree(shown[label], ref.figures[label]))
        .map((label) => `${label}: BioPeek ${shown[label]}, reference ${ref.figures[label]}`);
      expect(differ).toEqual([]);
    });
  }
});
