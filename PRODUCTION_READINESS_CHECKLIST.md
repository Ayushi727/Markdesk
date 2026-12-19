# MarkDesk production-readiness checklist

Use this as a release gate, not as a claim that production is already ready. Check an item only after the named evidence has been reviewed on the production domain or in the target release environment.

**Release:** __________  **Owner:** __________  **Target date:** __________  **Production URL:** __________

- `[x] In repo` — implementation or automated coverage exists; still verify it in production.
- `[ ] Verify` — needs a deliberate check or sign-off.
- `[ ] Decide/build` — no implementation was found in this repo, or a product/legal decision is needed.

## Launch blockers (P0)

- [ ] Name a release owner and support contact; confirm escalation path for a data-loss, privacy, or share-service incident.
- [ ] Approve the production domain, canonical URL, supported browser/device matrix, launch audience, and rollback owner.
- [ ] Publish a privacy notice that matches actual local storage, sharing, analytics, retention, and third-party services.
- [ ] Verify shared-document previews render useful social cards in real link unfurlers; implement server-rendered per-link metadata if needed (see Sharability).
- [ ] Decide whether web and product analytics are in scope. If enabled, approve the event schema, consent/opt-out, retention, and privacy disclosures before collecting data.
- [ ] Test the production Vercel Blob configuration, create/read/expiry behavior, and failure handling with a real production deployment.
- [ ] Complete the production smoke test and record its evidence before announcing launch.

## 1. Searchability and SEO

### Present in the repo; validate, do not assume

- [x] Basic document title, description, canonical link, robots directive, Open Graph, and Twitter card metadata are present in `index.html`.
- [x] JSON-LD describes MarkDesk as a `WebApplication` and lists capabilities and the local-first/share data policy.
- [x] Favicon, app icons, and a web manifest are present.

### Release checks

- [ ] Set and verify one stable production canonical origin. The current metadata script derives the origin from the URL being viewed; explicitly decide how Vercel preview URLs and alternate hostnames should be indexed.
- [ ] Confirm production `<title>`, description, canonical, `og:url`, `og:image`, and Twitter image resolve to absolute, publicly fetchable URLs with no preview or localhost hostnames.
- [ ] Check title/description uniqueness, accuracy, length, and spelling; align the product promise across page copy, metadata, schema, README, and app-store listing if applicable.
- [ ] Validate JSON-LD with a structured-data validator; remove or correct any unsupported, stale, or unverifiable claims (including pricing, supported browsers, and feature lists).
- [ ] Add and validate `robots.txt` and an XML sitemap if the public marketing surface should be indexed. Neither file is currently present in the repository.
- [ ] Decide which routes should be indexable. Exclude preview/staging hosts; ensure private-by-link document previews are not accidentally exposed to search indexes.
- [ ] Register the production property in Google Search Console and Bing Webmaster Tools; submit the sitemap and check indexing/crawl errors.
- [ ] Test the rendered production page with JavaScript disabled and with crawler rendering; confirm essential product identity and links are discoverable without relying solely on client-side execution.
- [ ] Add monitoring for broken canonical URLs, missing images, 404s, and unintended `noindex`/indexing changes.

## 2. Discoverability: AEO, GEO, and public product facts

- [ ] Publish a concise, crawlable product/about page that states what MarkDesk does, who it is for, how it differs, and what is stored locally versus uploaded.
- [ ] Publish a factual FAQ covering imports, supported formats, local storage, backups, sharing, link expiry, privacy, browser support, and known limitations.
- [ ] Keep structured data and FAQ answers consistent with the visible page; do not add fabricated reviews, ratings, customer counts, or claims of AI features.
- [ ] Provide stable, readable public URLs for documentation, privacy, terms, and support; avoid making the only authoritative information live inside the app shell.
- [ ] Ensure brand name, product description, ownership/contact details, and privacy statements are consistent across the website and any public profiles.
- [ ] Consider an `llms.txt` or machine-readable product facts page only as a supplementary aid; do not treat it as a substitute for crawlable, accurate HTML.
- [ ] Re-check AEO/GEO answers after product, sharing, retention, or pricing changes so AI systems are not given stale promises.

## 3. Sharability and shared-document previews

### Present in the repo; validate, do not assume

- [x] Documents can be shared as read-only snapshots; the API uses random 128-bit IDs, caps payloads at 2 MB, rate-limits creates in-process, and stores snapshots with a 365-day TTL.
- [x] The app explains that anyone with a share link can read the snapshot and that it expires after one year.
- [x] `/s/:id` is rewritten to the app entry point by Vercel; shared content is loaded client-side.

### Release checks

- [ ] Verify unfurl behavior in Slack, Discord, WhatsApp, iMessage, LinkedIn, X, and email clients. The current `/s/:id` rewrite serves the generic app HTML; it does not currently generate per-document server-side Open Graph/Twitter metadata, so link cards may show the generic MarkDesk card or no card.
- [ ] If rich unfurls are required, add a server-rendered/share-edge metadata response for crawlers. Use a safe title and generic description/image; do not put document body text, sensitive excerpts, or user filenames into crawler-visible metadata without an explicit product decision.
- [ ] Test read-only preview rendering, malformed/expired IDs, missing blobs, oversized content, Unicode/emoji titles, HTML/script-like titles, and service outages on the deployed domain.
- [ ] Verify a recipient can open the preview without an account and that it remains a snapshot—not a live view of later edits.
- [ ] Decide whether users need a way to revoke/delete a shared snapshot before expiry. No user-facing revocation flow was found; link possession currently grants access until TTL expiry.
- [ ] Confirm social crawlers and search engines cannot unintentionally index private-by-link previews; test the chosen `noindex`, robots, and crawler-card strategy together.
- [ ] Confirm the Blob token is server-only, production storage has the intended access/region/retention settings, and storage costs/quotas have alerts.
- [ ] Review create-rate-limit behavior under serverless scaling. The current in-memory limit is per process/instance; use a shared limiter if that is not sufficient for abuse control.
- [ ] Test clipboard fallback, native share, copy confirmation, and the final URL on desktop and mobile.

## 4. Accessibility and reduced motion

### Present in the repo; validate, do not assume

- [x] The workspace ink effect checks `prefers-reduced-motion`, draws a still state for reduced-motion users, and pauses when the page is hidden or workspace is offscreen.
- [x] Automated tests cover reduced-motion behavior and major keyboard/focus cases.

### Release checks

- [ ] Test with OS/browser reduced motion both enabled and disabled; confirm every non-essential animation—not just the canvas—stops or settles, including companion video, modal/view transitions, dirty indicators, and hover motion.
- [ ] Run keyboard-only journeys for capture, import, editor, search, collections, sharing, dialogs, and recovery actions; verify logical focus order and visible focus.
- [ ] Test screen-reader names, roles, live status/error messages, headings/landmarks, labels, table semantics, and read-only share state with at least NVDA/Firefox and VoiceOver/Safari.
- [ ] Check WCAG 2.2 AA text, control, focus, and non-text contrast in both themes and all background states; test at 200%/400% zoom and narrow viewports.
- [ ] Check touch target sizes, pointer alternatives, drag alternatives, text reflow, and that the background never captures input or obscures content.
- [ ] Ensure the decorative canvas/video remains hidden from assistive technology and does not cause typing, scrolling, or focus stutter on low-end devices.
- [ ] Resolve automated accessibility-tool findings, then manually review anything automated tools cannot assess.

## 5. Web analytics and privacy-respecting measurement

### Current state

- [ ] No web analytics provider or tracking integration was found in the repository. Decide explicitly whether to launch without analytics or add a privacy-first solution.

### If analytics are approved

- [ ] Choose a vendor/first-party setup and document the purpose, data fields, processors, data locations, retention period, deletion path, and access roles.
- [ ] Decide whether consent is required for each target jurisdiction and implement consent/opt-out before non-essential tracking; honor applicable browser privacy signals such as GPC/DNT where supported.
- [ ] Define a minimal web event set: page view, referrer/campaign source, landing-page conversion, and error/latency measurement. Avoid fingerprinting and unnecessary cookies.
- [ ] Exclude document contents, document titles, filenames, share IDs, imported URLs, raw IPs, and clipboard data from analytics payloads and logs.
- [ ] Verify analytics are absent before consent when required, disabled after opt-out, and do not block page rendering or increase interaction latency.
- [ ] Add a privacy notice, cookie/consent notice if applicable, data-processing agreements, and a retention/deletion policy before enabling the vendor.

## 6. Product analytics and product-health signals

### Current state

- [ ] No product analytics event pipeline was found. Decide whether product analytics is needed and keep it separate from web traffic analytics.

### If product analytics are approved

- [ ] Define a small, versioned event taxonomy tied to decisions/metrics (for example: `sample_opened`, `import_completed`, `document_created`, `export_completed`, `share_created`, and user-visible error categories).
- [ ] Record only coarse properties needed for product decisions (format, size bucket, device class, success/failure); never send document text, titles, filenames, URLs, clipboard contents, or share tokens.
- [ ] Set consent/opt-out, pseudonymous identity rules, retention/deletion, sampling, and a documented owner for each metric before release.
- [ ] Add a quality review that checks for accidental content/PII in events, errors, session replays, and console logs. Disable session replay on all editor/import/share fields unless a safe masking design is proven.
- [ ] Define activation and reliability metrics before launch (for example, successful first capture/export, import conversion success, share-open success, save-conflict rate, and client error rate).
- [ ] Build dashboards and alerts with thresholds, owners, and response actions; avoid collecting metrics that nobody will review.

## 7. Privacy, data lifecycle, and legal

- [ ] Publish a privacy policy and terms of use; describe local IndexedDB storage, browser cleanup/eviction risk, user-managed backups, explicit cloud sharing, Blob provider, one-year TTL, and analytics (if any).
- [ ] Confirm the policy's statements match code and actual Vercel/Blob configuration; name a privacy/support contact and process for data/privacy requests.
- [ ] Decide and document how a user can revoke a shared link or request deletion before the 365-day TTL; test the process end to end.
- [ ] Review applicable privacy, consumer, copyright, and data-transfer obligations for intended launch regions; obtain legal review where needed.
- [ ] Confirm no document content, imports, backups, or local library data are uploaded except when the user explicitly creates a share snapshot.
- [ ] Add clear user-facing warnings before public-by-link sharing and before destructive clear/restore actions; verify backup/export instructions are understandable.
- [ ] If analytics are disabled, document that decision too; if enabled, update privacy copy before deployment.

## 8. Security and abuse prevention

- [ ] Review production HTTP security headers: Content-Security-Policy, HSTS, frame restrictions, Referrer-Policy, Permissions-Policy, and `X-Content-Type-Options`; verify they do not break required assets or share routes.
- [ ] Run dependency and secret scans (`npm audit` plus the chosen CI scanner); review lockfile changes and remove unused packages/assets.
- [ ] Confirm no Blob token, signing key, debug endpoint, local file, source map, or repository helper is exposed in the deployed static output.
- [ ] Test XSS/sanitization paths for imported HTML, Markdown links, document titles, share previews, and error messages; use safe DOM insertion for untrusted text.
- [ ] Test API methods, content types, body limits, malformed JSON, oversized payloads, rate-limit behavior, cache headers, and 4xx/5xx responses.
- [ ] Review serverless rate limiting, storage quotas, bot abuse, denial-of-service risk, and cost ceilings; alert on abnormal share-create/read volume.
- [ ] Verify shared links are unguessable, expiration is enforced by storage (not only UI copy), and sensitive fields are absent from server logs.
- [ ] Define a process to rotate/revoke the Blob token and respond to a leaked public share link or storage incident.

## 9. Performance, reliability, and browser support

- [ ] Measure Core Web Vitals on representative mobile and desktop devices; set budgets for LCP, INP, CLS, JS transfer, and total page weight.
- [ ] Profile first load, large-document editing, import conversion, autosave, preview rendering, PDF export, and the background effect on low-end phones and under CPU throttling.
- [ ] Confirm the ink animation is bounded, pauses when hidden/offscreen/reduced-motion, and never degrades typing or scrolling; consider disabling it automatically on constrained devices if profiling warrants it.
- [ ] Test current Chrome, Firefox, Safari, Edge, iOS Safari, and Android Chrome, including private browsing, blocked storage, offline use, and low-storage conditions.
- [ ] Exercise local storage quota errors, IndexedDB upgrades/blocked tabs, concurrent edits, share API/Blob outages, slow networks, and recovery from reload/crash.
- [ ] Verify import/export limits and error messages on real sample files; test legacy/unsupported file formats and malformed archives explicitly.
- [ ] Decide whether offline/PWA behavior is a launch promise. A web manifest exists, but no service worker/offline-cache implementation was found; do not advertise offline support beyond what is actually verified.
- [ ] Add client/server error monitoring with privacy-safe scrubbing; define alert thresholds and test that alerts reach an on-call owner.

## 10. Release, deployment, and operations

### Present in the repo; validate, do not assume

- [x] `npm test` and `npm run build` scripts exist; the regression suite covers key storage, import, sharing, routing, and server behaviors.
- [x] Vercel static build and the share-route rewrite are configured.

### Release checks

- [ ] Run tests/build in CI for every release; add browser-level smoke tests for the real production routes and critical capture/share flows.
- [ ] Verify production environment variables, Blob integration, domain/DNS/TLS, redirects, caching, build output, and rollback before release.
- [ ] Confirm preview and production deployments use the intended API/storage settings and that preview metadata is not indexable.
- [ ] Smoke-test `/`, assets/fonts/icons, `/api/share` create/read/invalid/expired cases, and `/s/:id` on the actual production domain.
- [ ] Test shared-link cards with real social preview debuggers after deployment; cache invalidation may be needed after metadata fixes.
- [ ] Record release version/commit, deployment URL, smoke-test results, active incidents, and rollback instructions.
- [ ] Monitor errors, Web Vitals, share API failures, Blob capacity/cost, and conversion success for the first 24–72 hours; assign an owner to review each signal.
- [ ] Schedule a post-launch review and a recurring review of privacy copy, share retention, browser support, dependencies, and analytics data.

## Go / no-go sign-off

- [ ] All P0 launch blockers are closed or explicitly accepted by the release owner.
- [ ] Privacy/security/accessibility owners sign off on their sections.
- [ ] Production smoke tests pass and evidence is linked here or in the release ticket.
- [ ] Rollback and support plans are ready.
- [ ] Final decision: **GO / NO-GO** — Owner: __________  Date: __________
