# MarkDesk resilience notes

This is a practical failure-mode review, not a guarantee that every browser, device, file, or network condition has been tested. The automated suite exercises the guards listed below; production browser/device testing is still valuable before a major release.

## Hardened scenarios

| Failure mode | Current behavior |
| --- | --- |
| Another tab saves or removes a document while this tab has edits | Editor writes compare the stored revision inside an IndexedDB read/write transaction. A stale write is rejected rather than silently replacing the newer version. The editor stays blocked from saving over it and offers a persistent **Save my edits as a copy** recovery action. Common document rename/move and bulk collection flows use guarded or read-latest transactions; less common metadata/undo operations may still need a refresh if they race another tab. |
| A malformed Markdown/HTML link tries to run a script | Link protocols are checked after trimming whitespace and rejecting control characters and backslashes. Existing HTML sanitization continues to remove executable elements and unsafe attributes. |
| Very large or hostile imports exhaust memory or freeze conversion | Local import is limited to 50 files, 20 MB per file, and 50 MB total source size; converted text is capped at 20 MB per file and 40 MB per batch. DOCX/XLSX ZIP entries have decompression bounds and archive structure checks. CSV and XLSX conversions have row/cell/column limits, and the preview pauses for unusually large documents instead of attempting to build an unbounded DOM. Imports are tied to the document that was open when the import began, so switching documents cannot redirect an append. |
| A backup is malformed, too large, or contains conflicting IDs | Restore checks the version and structure, caps the file and item counts, bounds total document text, normalizes imported fields, remaps duplicate IDs, and uses a single IndexedDB transaction so a failed restore does not partially apply. Export refuses a backup that exceeds the restore limit. |
| A share request or remote preview stalls | Share and remote-preview requests time out; malformed share-create responses are rejected instead of producing broken links. The server-side create-rate-limit map is bounded. |
| The user exports a long PDF on a memory-constrained device | Pages are encoded and released one at a time. Export remains capped at 30 pages and reports a recoverable failure. |
| Browser storage is blocked, full, or closed during an operation | Storage failures are caught and surfaced with action-specific guidance. Sidebar preference access is guarded against disabled `localStorage`; saved widths are clamped. |
| Repeated Markdown headings generate duplicate anchors | Heading IDs and generated TOC anchors receive stable unique suffixes. |

## Known limits and operational dependencies

- Documents are stored only in this browser profile. Browser cleanup, private-session exit, device loss, or storage eviction can remove them; users should export backups and store them somewhere safe. There is no cross-device sync.
- IndexedDB quota varies by browser/device. Large manually pasted documents and very large libraries may still be slow or hit quota; the product reports storage errors but does not promise a fixed library capacity.
- URL imports need a public URL whose host allows browser CORS access. DNS, authentication walls, signed-link expiry, redirects, and third-party downtime remain outside MarkDesk's control.
- Legacy `.doc`, `.xls`, and PDF text extraction are not implemented. DOCX/XLSX conversion preserves common text/table content, not full office layout or embedded media.
- Markdown rendering intentionally covers common syntax rather than all CommonMark/GFM extensions. External images are not fetched into the preview.
- Cross-tab conflicts are detected when a guarded write occurs, not as live collaboration. Metadata-only actions in an already stale tab may require a refresh if another tab changes the same item at the same time.
- Cloud sharing requires the deployed Vercel Blob store/token to be configured and healthy. Local development without that service can still use the local library and exports.
- The test suite is not a full browser automation matrix. Verify supported browsers, assistive technologies, low-memory mobile devices, private browsing, and real Vercel/Blob deployment separately.

Run `npm test` and `npm run build` to check the automated regression suite and static production output.
