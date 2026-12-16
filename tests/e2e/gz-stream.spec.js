// @ts-check
// A large .vcf.gz opens as a stream: the first records show within a few
// seconds, memory stays far below the decompressed size, the rest of the
// file is counted exactly in the background, and counting can be stopped.
// The files are made here, in a temporary folder, and removed afterwards.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { openViewer } = require('./helpers');

// The page gets a 128 MB old-generation heap (about 250 MB in all), less
// than the 280 MB of decompressed text, so if that were kept the page would
// run out of memory. The peak measured below is shown, not judged, as it
// depends on when the garbage collector runs.
test.use({ launchOptions: { args: ['--js-flags=--max-old-space-size=128'] } });

const HEADER = '##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n';
const line = (i) => `chr${1 + (i % 22)}\t${1000 + i}\trs${i}\tA\tG\t${i % 100}\tPASS\tDP=${i % 500};AF=0.${i % 10}\n`;

// Writes `records` VCF lines through gzip, in pieces, so this test's own
// memory stays small too. Returns the decompressed size in bytes.
async function writeGzVcf(file, records) {
  const gz = zlib.createGzip({ level: 1 });
  const out = fs.createWriteStream(file);
  gz.pipe(out);
  let bytes = Buffer.byteLength(HEADER);
  gz.write(HEADER);
  const batch = 20000;
  for (let i = 0; i < records; i += batch) {
    let s = '';
    for (let j = i; j < Math.min(records, i + batch); j++) s += line(j);
    bytes += Buffer.byteLength(s);
    if (!gz.write(s)) await new Promise((r) => gz.once('drain', r));
  }
  gz.end();
  await new Promise((r) => out.on('finish', r));
  return bytes;
}

// BGZF, as bgzip writes it: gzip blocks of at most 64 KiB, each with the
// BC extra field giving its size, and an empty block at the end.
function bgzfBlock(data) {
  const body = zlib.deflateRawSync(data, { level: 1 });
  const h = Buffer.from([31, 139, 8, 4, 0, 0, 0, 0, 0, 255, 6, 0, 66, 67, 2, 0, 0, 0]);
  h.writeUInt16LE(h.length + body.length + 8 - 1, 16);
  const t = Buffer.alloc(8);
  t.writeUInt32LE(zlib.crc32 ? zlib.crc32(data) : crc32(data), 0);
  t.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, body, t]);
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function writeBgzfVcf(file, records) {
  const fd = fs.openSync(file, 'w');
  let pending = Buffer.from(HEADER);
  const flush = (all) => {
    while (pending.length >= 65280 || (all && pending.length)) {
      const part = pending.subarray(0, 65280);
      fs.writeSync(fd, bgzfBlock(part));
      pending = pending.subarray(part.length);
    }
  };
  for (let i = 0; i < records; i += 5000) {
    let s = '';
    for (let j = i; j < Math.min(records, i + 5000); j++) s += line(j);
    pending = Buffer.concat([pending, Buffer.from(s)]);
    flush(false);
  }
  flush(true);
  fs.writeSync(fd, bgzfBlock(Buffer.alloc(0)));
  fs.closeSync(fd);
}

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-gz-'));
const BIG = path.join(DIR, 'big.vcf.gz');
const BGZ = path.join(DIR, 'blocks.vcf.bgz');
const BIG_RECORDS = 6000000;
const BGZ_RECORDS = 400000;
let bigBytes = 0;

test.describe('compressed files open as a stream', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => {
    test.setTimeout(240000);
    bigBytes = await writeGzVcf(BIG, BIG_RECORDS);
    writeBgzfVcf(BGZ, BGZ_RECORDS);
  });
  test.afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

  test('a large .vcf.gz shows its first records quickly, in bounded memory, and counts the rest', async ({ page }) => {
    test.setTimeout(300000);
    expect(bigBytes).toBeGreaterThan(250 * 1024 * 1024);
    await openViewer(page);
    // @ts-ignore
    const limit = await page.evaluate(() => performance.memory ? performance.memory.jsHeapSizeLimit : 0);
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThan(bigBytes);
    const t0 = Date.now();
    await page.locator('#vw-file-input').setInputFiles(BIG);
    await page.waitForSelector('.vw-table tbody tr', { timeout: 30000 });
    const firstRows = Date.now() - t0;
    console.log(`first rows after ${firstRows} ms (${Math.round(bigBytes / 1048576)} MB decompressed)`);
    expect(firstRows).toBeLessThan(5000);
    await expect(page.locator('.vw-table tbody tr').first()).toContainText('chr1');

    // While the rest is counted, the page stays within its small heap
    let peak = 0;
    for (;;) {
      const s = await page.evaluate(() => ({
        // @ts-ignore
        heap: performance.memory ? performance.memory.usedJSHeapSize : 0,
        status: (document.getElementById('vw-scan-status') || {}).textContent || '',
      }));
      peak = Math.max(peak, s.heap);
      if (!/Counting the rest/.test(s.status)) break;
      await page.waitForTimeout(500);
    }
    console.log(`peak JS heap while counting: ${Math.round(peak / 1048576)} MB`);
    await expect(page.locator('#vw-count-chip')).toContainText(BIG_RECORDS.toLocaleString('en-US'), { timeout: 10000 });
  });

  test('counting can be stopped, and says how far it got', async ({ page }) => {
    test.setTimeout(120000);
    await openViewer(page);
    // Counting 280 MB takes only a second or two here, so the stop is pressed
    // the moment the button appears, as a person would on a slower machine
    await page.evaluate(() => {
      new MutationObserver((_, obs) => {
        const b = document.getElementById('vw-scan-stop');
        if (b) { obs.disconnect(); b.click(); }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('#vw-file-input').setInputFiles(BIG);
    await expect(page.locator('#vw-scan-status')).toContainText(/Counting stopped at \d+% of the file: at least [\d,]+ records/);
    await expect(page.locator('#vw-scan-stop')).toHaveCount(0);
  });

  test('a BGZF file (many gzip blocks) is read block by block and counted exactly', async ({ page }) => {
    test.setTimeout(120000);
    await openViewer(page);
    await page.locator('#vw-file-input').setInputFiles(BGZ);
    await page.waitForSelector('.vw-table tbody tr', { timeout: 30000 });
    await expect(page.locator('#vw-format-chip')).toContainText(/VCF/i);
    await expect(page.locator('#vw-count-chip')).toContainText(BGZ_RECORDS.toLocaleString('en-US'), { timeout: 60000 });
  });
});
