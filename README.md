# MarkDesk — a practical Markdown workspace

MarkDesk turns rough source material into clean, editable Markdown. Paste notes or copied web content, import common document formats, and work with a live preview. Keep a searchable library on this device, organize it into collections, and export whenever you need to move your work elsewhere.

**Local by default.** Documents and collections stay in this browser and do not sync between devices. If you choose **Share**, MarkDesk uploads a read-only snapshot so anyone with the link can view it. Share links expire after one year. No account is required to use MarkDesk or open a shared preview.

## Run locally

Requires Node.js 22 or newer. From this folder, run:

```sh
npm start
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173). The local library works without an account or external service. Creating server-backed share links requires a connected Vercel Blob store and its server-side read-write token.

The development server listens on all interfaces for container previews. To keep it loopback-only, run `HOST=127.0.0.1 npm start`. It serves only app entry points and files under `assets/`; repository metadata and tests are not exposed.

## Deploy to Vercel

The frontend is a static browser app with a serverless share API. `vercel.json` builds the isolated `dist/` output and rewrites `/s/{id}` links to the app. To enable cross-device sharing, connect a Vercel Blob store to the project and make `BLOB_READ_WRITE_TOKEN` available to the server-side function. Never expose that token in client-side code.

The store holds only the snapshots people explicitly choose to share. Those snapshots are readable by anyone who has the link and are automatically deleted after 365 days. They are not live-synced documents; later edits to the original do not update a shared snapshot.

## Workflows

- Paste notes, rich text, copied web content, or tables; MarkDesk converts supported input to Markdown.
- Import `.md`, `.markdown`, `.txt`, `.html`, `.htm`, `.csv`, `.tsv`, `.json`, `.docx`, `.xlsx`, and `.rtf` files. Multiple files can be combined into one document or appended to an open document.
- Edit Markdown beside a live preview. The panes scroll together and changes autosave locally.
- Find and replace, clean up formatting, check common structure issues, build a table of contents, extract links, and convert CSV or tab-separated data.
- Search, duplicate, organize, combine, and export documents. Collections group related work; bulk actions can combine, move, delete, or export selected documents as a ZIP.
- Share a read-only snapshot with a short link. Recipients need no account. Anyone with the link can read the snapshot; it expires after one year. Use sharing only for content you are comfortable making available to link holders.
- Export Markdown, plain text, HTML, JSON, CSV tables, or PDF. PDF export is generated locally and capped at 30 pages.
- Export the local library as JSON and restore it on this or another device. Backups are user-managed and are not uploaded by MarkDesk.

## Tests

```sh
npm test
npm run build
```

The regression suite covers document workflows, concurrent-save protection, bounded imports, CSV safety, sharing compatibility, deployment routing, and the development server's file allowlist. See [RESILIENCE.md](RESILIENCE.md) for the failure-mode review, operational limits, and scenarios that still need real-device verification.

## Current limits

Legacy `.doc` and `.xls` extraction is not implemented. URL imports require a public direct-download link whose host permits browser access (CORS), and are limited to 20 MB. Local imports accept up to 50 files (20 MB each, 50 MB total); CSV conversion is capped at 100,000 rows or 250,000 cells, and XLSX conversion at 100,000 rows per sheet, 1,000 columns, and 250,000 workbook cells. Converted text is limited to 20 MB per file and 40 MB per import batch. Backup restore is limited to 50 MB. DOCX import reads text, headings, lists, and tables; XLSX import reads workbook sheets. Advanced page layout and embedded media may not carry over. The Markdown renderer supports common structures but is not a complete CommonMark/GFM implementation. External image content is not loaded into the preview; image links remain available in the source/export.
