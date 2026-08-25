const { defineConfig } = require("@playwright/test");
const path = require("node:path");

const viewerURL = "file:///" + path.resolve(__dirname, "dist", "web", "index.html").replace(/\\/g, "/");

module.exports = defineConfig({
  timeout: 30000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: viewerURL, screenshot: "only-on-failure", trace: "retain-on-failure", headless: true },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }]
});

