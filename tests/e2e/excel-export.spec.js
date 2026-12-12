// @ts-check
// The Excel report: a zip of XML parts with About, Stats and a sheet per
// tab. Gene names stay text (Excel would turn SEPT1 into a date from a
// CSV); numbers are numbers; markup in values is escaped.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const zlib = require('zlib');
const { openViewer, loadFixture } = require('./helpers');

function unzip(buf) {
  const files = {};
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    expect(data.length, name).toBe(usize);
    files[name] = data.toString('utf8');
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

async function exportXlsx(page) {
  await page.locator('#vw-export-btn').click();
  const download = page.waitForEvent('download');
  await page.locator('#vw-export-menu div', { hasText: /^Excel report/ }).click();
  const d = await download;
  return { name: d.suggestedFilename(), files: unzip(fs.readFileSync(await d.path())) };
}

test.describe('Excel report', () => {
  test.beforeEach(async ({ page }) => { await openViewer(page); });

  test('one file: About, Stats and its rows, with text kept as text', async ({ page }) => {
    await loadFixture(page, 'excel-genes.csv');
    const { name, files } = await exportXlsx(page);
    expect(name).toBe('excel-genes.xlsx');
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet3.xml']));
    expect(files['xl/workbook.xml']).toMatch(/<sheet name="About"[^>]*\/><sheet name="Stats"[^>]*\/><sheet name="excel-genes"/);
    const data = files['xl/worksheets/sheet3.xml'];
    // Gene names are text, numbers are numbers
    expect(data).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">SEPT1</t></is></c>');
    expect(data).toContain('<c r="C2"><v>30377000</v></c>');
    expect(data).toContain('<c r="D3"><v>12.5</v></c>');
    expect(data).toContain('ring finger, CH-type');
    expect(data).toContain('&lt;deleted &amp; renamed&gt;');
    // Header row frozen and filterable
    expect(data).toContain('state="frozen"');
    expect(data).toContain('<autoFilter ref="A1:E5"/>');
    expect(files['xl/workbook.xml']).toContain("'excel-genes'!$A$1:$E$5");
    // Stats: column stats for expression (mean of 4.25, 12.5, 0.75, 7)
    const stats = files['xl/worksheets/sheet2.xml'];
    expect(stats).toContain('>expression<');
    expect(stats).toMatch(/<v>6\.125<\/v>/);
    const about = files['xl/worksheets/sheet1.xml'];
    expect(about).toContain('>excel-genes.csv<');
  });

  test('several tabs: a sheet each; the open tab as filtered', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await loadFixture(page, 'excel-genes.csv');
    await page.locator('#vw-search').fill('SEPT1');
    await expect(page.locator('#vw-content tbody tr')).toHaveCount(1);
    const { name, files } = await exportXlsx(page);
    expect(name).toBe('biopeek-report.xlsx');
    expect(files['xl/workbook.xml']).toMatch(/name="sample".*name="excel-genes"/);
    expect(files['xl/worksheets/sheet3.xml'].match(/<row /g)).toHaveLength(6); // VCF: header + 5
    expect(files['xl/worksheets/sheet4.xml'].match(/<row /g)).toHaveLength(2); // filtered: header + 1
    expect(files['xl/worksheets/sheet1.xml']).toContain('filtered as shown');
  });
});
