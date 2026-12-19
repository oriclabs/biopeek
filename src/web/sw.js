// BioPeek on the web: works offline once opened.
//
// Network first for everything, so a new release is picked up on the next
// visit, with the saved copy as the fallback offline. The build replaces
// __BIOPEEK_VERSION__, so each release starts a fresh cache and drops the old.
const CACHE_NAME = "biopeek-web-__BIOPEEK_VERSION__-__BIOPEEK_BUILD__";

const SHELL = [
  "./",
  "index.html",
  "move-from-biolang-dev.js?v=__BIOPEEK_BUILD__",
  "zoom-controls.js?v=__BIOPEEK_BUILD__",
  "viewer-core.js?v=__BIOPEEK_BUILD__",
  "bam.js?v=__BIOPEEK_BUILD__",
  "tracks.js?v=__BIOPEEK_BUILD__",
  "structure.js?v=__BIOPEEK_BUILD__",
  "scatter.js?v=__BIOPEEK_BUILD__",
  "metrics.js?v=__BIOPEEK_BUILD__",
  "plots.js?v=__BIOPEEK_BUILD__",
  "abif.js?v=__BIOPEEK_BUILD__",
  "trace.js?v=__BIOPEEK_BUILD__",
  "msa.js?v=__BIOPEEK_BUILD__",
  "tree.js?v=__BIOPEEK_BUILD__",
  "hits.js?v=__BIOPEEK_BUILD__",
  "xlsx.js?v=__BIOPEEK_BUILD__",
  "zstd.js?v=__BIOPEEK_BUILD__",
  "parquet.js?v=__BIOPEEK_BUILD__",
  "molecules.js?v=__BIOPEEK_BUILD__",
  "mtx.js?v=__BIOPEEK_BUILD__",
  "tablecharts.js?v=__BIOPEEK_BUILD__",
  "readers.js?v=__BIOPEEK_BUILD__",
  "tabix.js?v=__BIOPEEK_BUILD__",
  "compare.js?v=__BIOPEEK_BUILD__",
  "intersect.js?v=__BIOPEEK_BUILD__",
  "bbi.js?v=__BIOPEEK_BUILD__",
  "receive-file.js?v=__BIOPEEK_BUILD__",
  "3dmol.js",
  "viewer.js?v=__BIOPEEK_BUILD__",
  "views.css?v=__BIOPEEK_BUILD__",
  "manifest.webmanifest",
  "assets/styles.css?v=__BIOPEEK_BUILD__",
  "assets/favicon.svg",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "assets/icon-maskable-512.png"
];

// The interpreter (about 8 MB; it also reads BCF, CRAM, h5ad and R files, in
// readers-worker.js) is fetched only when an expression or such a file needs
// it. The viewer asks for it with a "cache-tools" message, so it is kept for
// offline use without making every first visit download it.
const TOOLS = ["wasm/bl_wasm.js", "wasm/bl_wasm_bg.wasm", "readers-worker.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (!e.data || e.data.type !== "cache-tools") return;
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(TOOLS.map((url) => cache.match(url).then((hit) => hit || cache.add(url))))
    )
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // The interpreter's script and module must come from the same build, so
  // both are checked with the server rather than taken from the HTTP cache.
  const paired = url.pathname.includes("/wasm/");
  e.respondWith(
    (paired ? fetch(e.request, { cache: "no-cache" }) : fetch(e.request))
      .then((res) => {
        if (res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request, { ignoreSearch: e.request.mode === "navigate" })
          .then((hit) => hit || (e.request.mode === "navigate" ? caches.match("index.html") : undefined))
          .then((hit) => hit || new Response("BioPeek is offline and this file was not saved.", {
            status: 503, headers: { "Content-Type": "text/plain" }
          }))
      )
  );
});
