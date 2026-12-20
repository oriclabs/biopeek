# BioPeek

BioPeek is a private, local-first viewer for common bioinformatics files. It opens FASTA, FASTQ, VCF, BED, GFF/GTF, SAM and BAM, PDB and mmCIF, CSV, and TSV data in a browser, with table, raw, and summary views, genome tracks for files with positions, and scatter plots of embeddings. It also draws structures in 3D. BioLang WebAssembly powers optional analysis without uploading local files.

This repository is the source of truth for the BioPeek web app and its Chrome, Edge, and Firefox extensions. Generated browser packages and release ZIPs are intentionally excluded from Git.

## Install as an app

The web app at <https://peek.biolang.dev> can be installed, so it opens in its own window, works offline, and is offered when you open a data file from your file manager.

- **Edge or Chrome on a desktop:** open the web app and choose the install button at the right of the address bar, or the browser menu's *Apps* > *Install this site as an app* (Edge) or *Cast, save and share* > *Install page as app* (Chrome). Afterwards, files such as `.vcf`, `.bam`, `.fasta` or `.gz` can be opened with BioPeek from the file manager's *Open with* menu. A BAM opened together with its `.bai` is paired, as when both are dropped in.
- **Android (Chrome or Edge):** open the web app, then the browser menu's *Add to Home screen* (or *Install app*).
- **Firefox on a desktop** cannot install web apps. Use the web app in a tab, or the BioPeek extension for Firefox.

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

To check the Stats view against figures computed independently (Biopython, pandas and the format specifications), run `node scripts/check-stats.mjs FILE_OR_FOLDER...` after a build; it needs Python with Biopython and pandas, and prints each figure that differs. The test fixtures' reference figures are in `tests/reference/fixtures.json`; make them again with `--write-reference` after a fixture changes.

Two more sources of figures can stand in for the Python one, with `--reference FILE`:

- `python3 scripts/tool-stats.py FILE... > tools.json` runs seqkit, bcftools and samtools on your files (on PATH, or in the folder `BIOTOOLS` names).
- `python -I scripts/published-stats.py --cache DIR > published.json` downloads real files whose figures their source published: NCBI RefSeq genomes with NCBI's sequence reports, the SAM and VCF cases of samtools' and bcftools' test suites with the outputs those tests expect, ENA runs with ENA's read and base counts, and ENCODE BAM files with ENCODE's samtools flagstat reports (md5 checked). Then `node scripts/check-stats.mjs DIR --reference published.json`.

Where a tool defines a figure differently (seqkit's GC counts N, bcftools puts AT>G under "others"), the difference is listed under "also" and not compared.

### Branches

```
your branch --pull request--> next (staging) --pull request--> main (published)
```

- Start new work from `next` and open the pull request against `next`.
- `next` is the staging branch: each push keeps the extension zips (Actions → CI → Artifacts) and previews the web app at https://next.biolang-peek.pages.dev.
- `main` only takes pull requests from `next`, and nothing is pushed to it directly. Merging into `main` publishes the web app, and a new version there releases the extensions (`.github/workflows/release.yml`). Use a merge commit, not squash, so `next` and `main` keep the same history.

The web app's PNG icons (192 and 512 px, and a maskable 512 px one) are drawn from `src/web/assets/favicon.svg` by `node scripts/make-icons.mjs`, with the same Playwright Chromium. Run it again after changing the SVG.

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
