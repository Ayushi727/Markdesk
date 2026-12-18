# MarkDesk — Markdown Workbench

MarkDesk is a private, local-first Markdown workbench. It runs in a modern browser and stores documents and collections in IndexedDB on the current device. It does not send document content to a server.

## Run locally

Requires Node.js 18 or newer. From this folder, run:

```sh
npm start
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173). No account, install step, or external API is required. The server listens on all interfaces for container previews; to keep it loopback-only, run `HOST=127.0.0.1 npm start`.

The development server only serves the app entry points and files under `assets/`; it does not expose repository helper scripts or backups. Documents remain in the browser's IndexedDB, not on the server.

## Deploy to Vercel

This is a static browser app, not a persistent Node server. `vercel.json` runs `npm run build` and publishes the isolated `dist/` output, so Vercel does not try to run `server.mjs` as a web server or expose repository helper files. The same build can be checked locally with `npm run build`.

## Tests

Run the regression suite with:

```sh
npm test
```

The tests cover XLSX date conversion, merge options, CSV formula-injection protection, PDF page limits, deployment metadata, and the static server's file allowlist.

> Note: existing local libraries created by the earlier **Folio** build open without migration. The underlying IndexedDB database name is unchanged.

## Included workflows

- Paste Markdown or rich content in the workspace and editor; import `.md`, `.markdown`, `.txt`, `.html`, `.htm`, `.csv`, `.tsv`, `.json`, `.docx`, `.xlsx`, and `.rtf` files. Multiple selected files become one combined document; files can also be appended to an open document.
- Edit with the editor and preview side by side. The two panes **scroll in sync** — scrolling either pane scrolls the other to the same relative position. Changes autosave.
- **Find and replace** with match navigation: focus the find bar, type to jump, step through matches with the previous/next controls (Enter also advances), and replace all in one step.
- Navigate a document from the **heading outline**: outline chips (tabs) jump to the exact heading, so repeated heading text no longer sends you back to the first match.
- Use document actions for validation, link extraction, table of contents, CSV conversion, adding files, and merging saved documents.
- Create, search, duplicate, organize, combine, and export locally saved documents. Select visible documents or choose all, then combine, move, delete, or download selections as a ZIP archive. "Add to collection" files the open document under a named group.
- **Share a document** with the Share button. It uses the native Web Share API when available and always offers a copyable **read-only preview link** (`#doc=…`). The recipient opens that link on a device that has the document; MarkDesk loads it read-only in the preview pane so it can be viewed without editing. Because MarkDesk is private by design, to share the actual content across devices, export it as HTML or Markdown.
- Export Markdown, text, HTML, structured JSON, CSV tables, and PDF. PDF export is a local raster-based download capped at 30 pages to protect browser memory.
- Create and restore a full JSON library backup; restore merges items and preserves existing documents when IDs collide.

## Search and findability

MarkDesk's head copy, titles, and metadata are tuned for search and for answer engines: a descriptive page title, meta description, Open Graph / Twitter cards, and JSON-LD (`WebApplication` + `FAQPage`) that states what the tool does, which formats it supports, and that documents never leave the device.

## Current limits

Legacy `.doc` and `.xls` extraction are not implemented. Large documents over 30 pages should be exported as Markdown or HTML rather than PDF. XLSX import reads the workbook sheets and DOCX import reads its text, headings, lists, and tables; advanced page layout and embedded media may not carry over. Account sync, URL extraction, and advanced Markdown profiles are not included. The preview handles common Markdown structures locally; it is intentionally not a full CommonMark/GFM parser. External images are shown as safe references in preview to avoid loading remote content; image links remain in exported Markdown.
