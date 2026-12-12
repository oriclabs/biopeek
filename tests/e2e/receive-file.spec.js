// A file sent by BioLang Studio from the window that opened BioPeek. The
// sites are stood in for here: nothing reaches the network.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.resolve(__dirname, '..', '..', 'dist', 'web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const PEEK = 'https://peek.biolang.dev', STUDIO = 'https://studio.biolang.dev';
const TYPE = 'biopeek-open/1';

let context, sent;
test.beforeEach(async ({ browser }) => {
  sent = [];
  context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== PEEK) {
      // Any other site is an empty page, but for BioPeek's own look at biolang.dev
      if (route.request().isNavigationRequest() && !route.request().frame().parentFrame()) return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>opener</title>' });
      return route.abort();
    }
    if (route.request().method() !== 'GET' || (url.search && url.search !== '?open=message' && !/^\?v=[0-9a-f]{10}$/.test(url.search))) sent.push(route.request().url());
    const file = path.join(WEB, url.pathname.slice(1) || 'index.html');
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
});
test.afterEach(async () => { await context.close(); });

/** Opens BioPeek from a page of `origin`, which notes what it is told. */
async function openFrom(origin) {
  const opener = await context.newPage();
  await opener.goto(origin + '/');
  await opener.evaluate(() => { window.told = []; addEventListener('message', (e) => told.push({ origin: e.origin, data: e.data })); });
  const [peek] = await Promise.all([context.waitForEvent('page'), opener.evaluate((url) => { window.peek = window.open(url); }, PEEK + '/?open=message')]);
  await expect.poll(() => opener.evaluate(() => told.length), { timeout: 20000 }).toBe(1);
  expect(await opener.evaluate(() => told[0])).toEqual({ origin: PEEK, data: { type: TYPE, part: 'ready' } });
  return { opener, peek };
}
const send = (opener, message) => opener.evaluate(([m, to]) => window.peek.postMessage(m, to), [message, PEEK]);
const last = (opener, n) => expect.poll(() => opener.evaluate(() => told.slice(1).map((t) => t.data)), { timeout: 15000 }).toEqual(n);

test('a text from Studio opens as a dropped file would, once', async () => {
  const { opener, peek } = await openFrom(STUDIO);
  await send(opener, { type: 'something-else', part: 'file', name: 'no.csv', text: 'a,b\n1,2\n' }); // not ours: left alone
  await send(opener, { type: TYPE, part: 'file', name: 'result.vcf', text: '##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\nchr1\t100\trs1\tA\tG\t50\tPASS\t.\n' });
  await last(opener, [{ type: TYPE, part: 'opened' }]);
  await expect(peek.locator('.vw-tab')).toHaveText(/result\.vcf/);
  await expect(peek.locator('#vw-format-chip')).toHaveText('VCF');
  expect(new URL(peek.url()).search).toBe(''); // a reload does not wait for another
  // A second file is not taken
  await send(opener, { type: TYPE, part: 'file', name: 'second.csv', text: 'a,b\n1,2\n' });
  await peek.waitForTimeout(500);
  await expect(peek.locator('.vw-tab')).toHaveCount(1);
  await last(opener, [{ type: TYPE, part: 'opened' }]);
  expect(sent).toEqual([]);
});

test('a buffer opens too, compressed or not', async () => {
  const { opener, peek } = await openFrom(STUDIO);
  const bytes = [...fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.csv.gz'))];
  await opener.evaluate(([list, type, to]) => { const b = new Uint8Array(list).buffer; window.peek.postMessage({ type, part: 'file', name: 'sample.csv.gz', buffer: b }, to, [b]); }, [bytes, TYPE, PEEK]);
  await last(opener, [{ type: TYPE, part: 'opened' }]);
  await expect(peek.locator('#vw-format-chip')).toHaveText('CSV');
});

test('another site that opens BioPeek is ignored, and not answered', async () => {
  const { opener, peek } = await openFrom('https://evil.example');
  await send(opener, { type: TYPE, part: 'file', name: 'a.csv', text: 'a,b\n1,2\n' });
  await peek.waitForTimeout(1000);
  await expect(peek.locator('.vw-tab')).toHaveCount(0);
  await last(opener, []);
});

test("Studio's address in a window that did not open this page is ignored", async () => {
  const { opener, peek } = await openFrom(STUDIO);
  // A frame of Studio's inside the page: right address, wrong window
  await context.route(STUDIO + '/frame', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: `<script>parent.postMessage({ type: '${TYPE}', part: 'file', name: 'a.csv', text: 'a,b\\n1,2\\n' }, '*')</script>` }));
  await peek.evaluate((src) => new Promise((done) => { const f = document.createElement('iframe'); f.onload = done; f.src = src; document.body.appendChild(f); }), STUDIO + '/frame');
  await peek.waitForTimeout(500);
  await expect(peek.locator('.vw-tab')).toHaveCount(0);
  // and the real window is still heard
  await send(opener, { type: TYPE, part: 'file', name: 'a.csv', text: 'a,b\n1,2\n' });
  await last(opener, [{ type: TYPE, part: 'opened' }]);
});

test('a wrong message or a file that cannot be read gets an error with the reason', async () => {
  for (const [file, why] of [[{ name: 'a.csv' }, /either text or buffer/], [{ name: 'a.csv', text: 5 }, /not text/], [{ name: 'a.bai', text: 'x' }, /index/], [{ name: 'photo.csv', buffer: 'png' }, /./]]) {
    const { opener, peek } = await openFrom(STUDIO);
    if (file.buffer === 'png') await opener.evaluate(([type, to]) => window.peek.postMessage({ type, part: 'file', name: 'photo.csv', buffer: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]).buffer }, to), [TYPE, PEEK]);
    else await send(opener, { type: TYPE, part: 'file', ...file });
    await expect.poll(() => opener.evaluate(() => told.length)).toBe(2);
    const answer = await opener.evaluate(() => told[1].data);
    expect(answer).toEqual({ type: TYPE, part: 'error', message: expect.stringMatching(why) });
    await expect(peek.locator('.vw-tab')).toHaveCount(0);
    await peek.close();
    await opener.close();
  }
});

test('a name or content with markup in it stays text', async () => {
  const { opener, peek } = await openFrom(STUDIO);
  const evil = '<img src=x onerror="window.hit=1">';
  await send(opener, { type: TYPE, part: 'file', name: evil + '.csv', text: `name,n\n${evil},1\n"<script>window.hit=1</script>",2\n` });
  await last(opener, [{ type: TYPE, part: 'opened' }]);
  await peek.waitForTimeout(300);
  expect(await peek.evaluate(() => window.hit)).toBeUndefined();
  await expect(peek.locator('.vw-tab')).toContainText('<img src=x');
});

test('opened without a sender, BioPeek says so and works as usual', async () => {
  const peek = await context.newPage();
  await peek.goto(PEEK + '/?open=message');
  await expect(peek.getByText('No file came with this page')).toBeVisible();
  await peek.locator('#vw-file-input').setInputFiles({ name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
  await expect(peek.locator('.vw-tab')).toHaveCount(1);
});

test('without ?open=message there is no listener', async () => {
  const opener = await context.newPage();
  await opener.goto(STUDIO + '/');
  await opener.evaluate(() => { window.told = []; addEventListener('message', (e) => told.push(e.data)); });
  const [peek] = await Promise.all([context.waitForEvent('page'), opener.evaluate((url) => { window.peek = window.open(url); }, PEEK + '/')]);
  await expect(peek.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /, { timeout: 20000 });
  await send(opener, { type: TYPE, part: 'file', name: 'a.csv', text: 'a,b\n1,2\n' });
  await peek.waitForTimeout(500);
  await expect(peek.locator('.vw-tab')).toHaveCount(0);
  expect(await opener.evaluate(() => told)).toEqual([]);
});
