// @ts-check
// The installed web app: its manifest, its icons, and files the operating
// system opens with it (file_handlers, delivered through window.launchQueue).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const core = require('../../src/viewer-core.js');
const { openViewer } = require('./helpers');

const WEB = path.join(__dirname, '..', '..', 'src', 'web');
const FIX = path.join(__dirname, '..', 'fixtures');
const manifest = () => JSON.parse(fs.readFileSync(path.join(WEB, 'manifest.webmanifest'), 'utf8'));

// Width and height from a PNG's IHDR chunk
function pngSize(file) {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

test.describe('manifest', () => {
  test('parses, and every icon exists at the size it states', () => {
    const m = manifest();
    expect(m.name).toBe('BioPeek');
    expect(m.icons.length).toBeGreaterThanOrEqual(4);
    for (const icon of m.icons) {
      const file = path.join(WEB, icon.src);
      expect(fs.existsSync(file), icon.src).toBe(true);
      if (icon.type === 'image/png') expect(pngSize(file), icon.src).toBe(icon.sizes);
      else expect(icon.sizes).toBe('any');
    }
    const purposes = m.icons.map((i) => `${i.sizes} ${i.purpose}`);
    expect(purposes).toEqual(expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']));
  });

  test('every file_handlers extension is one BioPeek opens', () => {
    const exts = m_exts();
    expect(exts).toEqual(expect.arrayContaining(['.gz', '.bgz']));
    for (const ext of exts) {
      const name = 'file' + ext;
      let format;
      if (ext === '.gz' || ext === '.bgz') format = core.detectFormatFromName('calls.vcf' + ext); // a container: the name inside decides
      else if (ext === '.bam' || ext === '.bai') format = 'bam'; // binary: read by BamReader, a .bai opens with its BAM
      else if (ext === '.txt') format = core.detectFormat(name, 'plain text\n'); // shown as text
      else format = core.detectFormatFromName(name) || core.detectFormat(name, '');
      expect(format, ext).toBeTruthy();
      if (ext !== '.txt') expect(format, ext).not.toBe('txt');
      expect(core.FORMAT_MAP[format] || format === 'bam', ext).toBeTruthy();
    }
  });

  function m_exts() {
    return Object.values(manifest().file_handlers[0].accept).flat();
  }
});

// A stand-in for the browser's launchQueue: the page's consumer is kept,
// then called with file handles, as Chrome does for a file opened from the
// operating system.
async function launch(page, files) {
  await page.addInitScript(() => {
    // Chromium has its own read-only launchQueue: replaced, not assigned
    Object.defineProperty(window, 'launchQueue', {
      configurable: true,
      // @ts-ignore
      value: { setConsumer(fn) { window.__launch = fn; } },
    });
  });
  await openViewer(page);
  await page.evaluate(async (list) => {
    const handles = list.map((f) => {
      const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], f.name);
      return { getFile: () => Promise.resolve(file) };
    });
    // @ts-ignore
    window.__launch({ files: handles });
  }, files.map((f) => ({ name: f.name, b64: f.bytes.toString('base64') })));
}

test.describe('files opened from the operating system', () => {
  test('a .vcf.gz goes through the same streaming path as a dropped one', async ({ page }) => {
    const header = '##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n';
    let body = '';
    for (let i = 0; i < 300000; i++) body += `chr1\t${1000 + i}\trs${i}\tA\tG\t50\tPASS\tDP=${i % 90}\n`;
    await launch(page, [{ name: 'calls.vcf.gz', bytes: zlib.gzipSync(header + body, { level: 1 }) }]);
    await page.waitForSelector('.vw-table tbody tr', { timeout: 15000 });
    await expect(page.locator('#vw-format-chip')).toContainText(/VCF/i);
    // More than the preview: shown in part, the rest counted
    await expect(page.locator('#vw-count-chip')).toContainText('of 300,000 records', { timeout: 30000 });
  });

  test('a .bgz opens as the format its name holds', async ({ page }) => {
    await launch(page, [{ name: 'calls.vcf.bgz', bytes: zlib.gzipSync(fs.readFileSync(path.join(FIX, 'sample.vcf'))) }]);
    await page.waitForSelector('.vw-table tbody tr', { timeout: 15000 });
    await expect(page.locator('#vw-format-chip')).toContainText(/VCF/i);
  });

  test('a BAM opened with its .bai is paired, as when both are dropped', async ({ page }) => {
    const bam = (n) => fs.readFileSync(path.join(FIX, 'bam', n));
    await launch(page, [{ name: 'many.bam.bai', bytes: bam('many.bam.bai') }, { name: 'many.bam', bytes: bam('many.bam') }]);
    await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 15000 });
    await page.locator('#vw-coord-input').fill('chr2:20000-20050');
    await page.keyboard.press('Enter');
    await expect(page.locator('.vw-bam-bar')).toContainText('8 reads overlap');
  });
});
