// Makes the web app's PNG icons from src/web/assets/favicon.svg, drawn by
// the Chromium that Playwright installs, so anyone gets the same files:
//   icon-192.png, icon-512.png   the helix on a transparent background
//   icon-maskable-512.png        on the app's background colour, the helix
//                                inside the central safe zone (a circle of
//                                80% of the width), as Android crops it
// Run: node scripts/make-icons.mjs
import { chromium } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assets = path.join(root, "src", "web", "assets");
const svg = await readFile(path.join(assets, "favicon.svg"), "utf8");
const manifest = JSON.parse(await readFile(path.join(root, "src", "web", "manifest.webmanifest"), "utf8"));

const ICONS = [
  { file: "icon-192.png", size: 192, inset: 0.06, background: null },
  { file: "icon-512.png", size: 512, inset: 0.06, background: null },
  // The helix's own box is 48 units wide with the drawing in about 40 of
  // them; drawn at 70% of the tile it stays inside the 80% safe circle.
  { file: "icon-maskable-512.png", size: 512, inset: 0.15, background: manifest.background_color },
];

const browser = await chromium.launch();
try {
  for (const icon of ICONS) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, deviceScaleFactor: 1 });
    const pad = Math.round(icon.size * icon.inset);
    await page.setContent(
      `<!doctype html><html><body style="margin:0;width:${icon.size}px;height:${icon.size}px;` +
      `background:${icon.background || "transparent"};display:flex;align-items:center;justify-content:center">` +
      `<div style="width:${icon.size - 2 * pad}px;height:${icon.size - 2 * pad}px">` +
      svg.replace("<svg ", '<svg width="100%" height="100%" ') +
      "</div></body></html>",
    );
    await page.screenshot({ path: path.join(assets, icon.file), omitBackground: !icon.background });
    await page.close();
    console.log(`wrote src/web/assets/${icon.file} (${icon.size}x${icon.size})`);
  }
} finally {
  await browser.close();
}
