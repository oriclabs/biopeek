# BioPeek

BioPeek is a private, local-first viewer for common bioinformatics files. It opens FASTA, FASTQ, VCF, BED, GFF/GTF, SAM and BAM, PDB and mmCIF, CSV, and TSV data in a browser, with table, raw, and summary views, genome tracks for files with positions, and scatter plots of embeddings. The web app also draws structures in 3D. BioLang WebAssembly powers optional analysis without uploading local files.

This repository is the source of truth for the BioPeek web app and its Chrome, Edge, and Firefox extensions. Generated browser packages and release ZIPs are intentionally excluded from Git.

## Develop

Requirements: Node.js 20 or newer.

```sh
npm install
npm test
npm run build
```

The build writes these unpacked targets:

- `dist/web`
- `dist/extension/chrome`
- `dist/extension/firefox`
- `dist/extension/edge`

Load a browser directory as an unpacked extension, or serve `dist/web` with any static HTTP server. Run `npm run test:e2e` after installing Playwright's Chromium browser.

## Source layout

- `src/viewer-core.js` — parsing, format detection and sequence statistics, with no page, storage or network access; the viewer loads it first and the unit tests require it
- `src/viewer.js` — the viewer's interface, shared by web and extensions
- `src/web` — web/PWA shell
- `src/extension/common` — shared extension UI, WASM, icons, and help
- `src/extension/platform` — browser-specific manifests and background scripts
- `tests` — unit, browser, fixture, and repository-shape tests

## Files from links

A file opened from a link is fetched by the browser, straight from its server. Some servers do not let web pages read their files. BioPeek then says so and suggests downloading the file and dropping it in. It also offers to load the file through AllOrigins, a public proxy, but only when you choose that. AllOrigins receives the full link, and BioPeek warns when the link has a query string, which in signed or private links can hold an access token.

## BioGist hand-off

The BioGist extension can send BioPeek the link to a data file it found on a page. BioPeek handles `runtime.onMessageExternal` messages of the form `{ type: "open-url", url }` from BioGist's store ids only (listed in the platform `background.js`, and in `externally_connectable` for Chromium) and opens the URL in its viewer. To try it with unpacked builds, add the unpacked BioGist id to both lists in a local copy.

BioPeek is MIT licensed. BioLang WebAssembly remains covered by its own MIT license and is bundled for offline operation.


## History

This repository starts at the extraction. BioPeek was developed inside the
BioLang monorepo under `website/extension/biopeek`, and that history is
preserved there: it is reachable in
[oriclabs/biolang](https://github.com/oriclabs/biolang) up to commit
`00a624e`, the commit that removed the sources once this repository existed.
