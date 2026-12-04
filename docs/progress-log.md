# Progress Log — Digital Heroes Web-to-Print Platform

## Session 2026-12-03 — Phase 7 Step 7.1 (Backend Customer Dashboard Aggregation & One-Click Reorder API)

### PRD scope
- Sections: §03, §05, §09, §10, §13, §14, §16
- `artifact.md` step(s): Phase 7 — Step 7.1

### Repository state checked
- Existing implementation: `orders.service.ts` checkout/webhook/invoice pipeline, `xero-payload.ts`, `designs.service.ts` (`listSavedDesigns`), `proofs.service.ts` (`getOrderProofs`), `auth.service.ts` (`getMe`), and `pricing.service.ts` (`calculateProductPricing`).

### Completed
- [x] **Shared Order, Checkout & Xero Helpers (`src/modules/orders/orders.service.ts`, `src/modules/orders/xero-payload.ts`)**:
  - Added `buildMultiLineXeroSalesInvoicePayload` supporting single- and multi-line Xero ACCREC invoices cleanly without duplicating `buildXeroSalesInvoicePayload`.
  - Exported `generateOrderDocumentNumbers`, `assertCustomerOrderAccess`, and `createStripeCheckoutSession` for shared reuse between initial checkout and reorder.
- [x] **Customer DTOs, Schemas, Dashboard Aggregation & One-Click Reorder (`src/modules/customer/*`, `src/app.ts`)**:
  - Mounted `customerRouter` at `/api/v1/customer` (`GET /dashboard`, `GET /orders`, `GET /orders/:id`) and `customerOrderActionsRouter` at `/api/v1/orders` (`POST /:id/reorder`), both guarded by `requireAuth` + `requireRole("customer", "admin")` and scoped strictly to `user.id` / `user.organization_id`.
  - `GET /api/v1/customer/dashboard` aggregates all 6 PRD §10 modules (`account`, `active_proofs` with `<= 300s` signed preview URLs, `recent_orders`, `saved_designs`, `recent_invoices`, and `stats`) with zero `production_files` queries or fields.
  - `POST /api/v1/orders/:id/reorder` clones `order_items`, `configuration`, `saved_design_id`, `design_json`, and `uploaded_artwork_path` into a new `'quote'` / `'unpaid'` order linked via `reordered_from_order_id`, recomputing authoritative live server pricing, volume discounts (including optional single-item `quantity` override), and VAT.
- [x] **RBAC, Isolation & Reorder Suite (`tests/customer-isolation.test.ts`)**:
  - Verified `401` anonymous guards, `400` UUID validation, all 6 dashboard modules, strict `403 FORBIDDEN` Customer A vs Customer B isolation across dashboard/orders/proofs/invoices/designs/reorder, hard `production_files` exclusion even when rows exist in Postgres, fresh server repricing overriding stale historical order totals, and `100+` volume discount tier activation.

### Validation
- Commands run (`web-to-print-api` after final code edit):
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (`ESCAPE_HATCH_SCAN_CLEAN`)
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (exit `0`)
  - `npm run lint` (`eslint .`) -> PASS (exit `0`)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (exit `0`)
  - `npx vitest run --no-file-parallelism` (with `--no-network-family-autoselection --dns-result-order=ipv4first`) -> PASS (**12 test files, 74/74 tests passed**, including `tests/customer-isolation.test.ts` `6/6`)

### Decisions
- Approved / Documented: Decision 022 recorded in `docs/decisions.md`.

### Next exact task
- Phase 7 — Step 7.2: Frontend Customer Dashboard (All 6 Mandatory §10 Modules in `web-to-print-frontend`).

### Do not redo
- Completed Phases 0–6 and Step 7.1 (`src/modules/customer/*`, `tests/customer-isolation.test.ts`).

## Session 2026-12-03 — Phase 6 Step 6.3 (Frontend Proof Review, CSV Variable-Data Upload & Approval UX)

### PRD scope
- Sections: §03, §07, §08, §10, §12, §13, §16
- `artifact.md` step(s): Phase 6 — Step 6.3

### Repository state checked
- Existing implementation: Step 6.1–6.2 `/api/v1/orders/:orderId/proofs*` and `/api/v1/orders/:orderId/items/:itemId/csv` APIs, Step 5.2 `/checkout/success` (`Review v1 Proof` link) & `/orders/[id]/invoice`, Step 4.2 `DesignerWorkspace`, `RoleGuard`, `apiMultipartRequest`, and Boutique-Industrial UI primitives.

### Completed
- [x] **Proof Types, Validation Helpers & `proofsApi` Client (`web-to-print-frontend/src/types/proofs.ts`, `src/lib/proof-helpers.ts`, `src/lib/api/proofs.ts`, `src/lib/api-client.ts`)**:
  - Mirrored backend proof versioning, CSV row-validation error, sample fitted row preview, and audit-log schemas cleanly (zero `production_files` types or links).
  - Added Zod `validateChangeRequestComment`, `validateCsvUploadFile` (`.csv`, `<= 10 MB`), dynamic `buildSampleCsvContent`, `extractCsvPreviewRows`, `extractCsvValidationErrors`, and Bearer-authenticated `proofsApi` (`getOrderProofs`, `createRevision`, `requestChanges`, `approveProof`, `uploadItemCsv`).
- [x] **Proof Review, CSV Upload & Approval Workspace (`/orders/[id]/proofs`, `src/components/orders/proof-review-workspace.tsx`, `src/app/orders/[id]/proofs/page.tsx`)**:
  - Built role-guarded `ProofReviewWorkspace` with `v1, v2...` revision selector tabs, `next/image` signed proof preview, `SpecTable` print specs (`Dimensions`, `Bleed`, `Safe Margin`, `DPI`, `Material`, `Orientation`, `Finishing`, `Quantity`), conditional CSV Variable-Data Merge uploader + downloadable sample CSV template + rows 1–3 fitted solver preview + inline `422` row-number error reporting, mandatory-comment change-request form, confirmation checkbox approval gate (`disabled` until checked), and chronological `proof_approval_logs` timeline.
- [x] **Designer Round-Trip Enhancement (`src/components/designer/designer-workspace.tsx`)**:
  - Added `?orderId=...&itemId=...&productId=...` handling with `"Back to Order Proofs"` and `"Submit Revised Proof & Return"` CTA saving revised artwork and returning cleanly to `/orders/[id]/proofs`.
- [x] **Unit & Client API Tests (`web-to-print-frontend/tests/proof-review.test.ts`)**:
  - Verified comment/CSV validation, dynamic sample CSV generation, fitted preview & row error parsing, and `proofsApi` Bearer/multipart & `422`/`409` error normalization (`5/5` tests).

### Validation
- Commands run (`web-to-print-frontend` after final edit):
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (`0` matches)
  - `npm run typecheck` (`tsc --noEmit`) -> PASS (exit `0`)
  - `npm run lint` (`eslint .`) -> PASS (exit `0`)
  - `npm test` (`vitest run`) -> PASS (**6 test files, 33/33 tests passed**, including `tests/proof-review.test.ts` 5/5)
  - `npm run build` (`next build`) -> PASS (exit `0`, 15 routes including `/orders/[id]/proofs`)
- Live SSR & API E2E verification (`localhost:3000` + `localhost:4000`):
  - Verified SSR `200 OK` on `/orders/[id]/proofs`, customer login, `v1` pending proof + signed preview fetch, invalid CSV `422` Row 2 error, valid CSV `201` creating `v2` + sample rows 1–3, `request-changes` on `v2`, `PATCH /api/v1/designs/:id` creating pending `v3`, and `v3` approval unlocking `ready_for_production: true` while keeping `stage = 'proof'` (`E2E_LIVE_STEP63_HTTP_PASS` + `E2E_STEP63_CLEANUP_OK`).
  - Note: Chrome DevTools interactive check timed out (`list_pages` 60s timeout) awaiting local Chrome remote-debugging confirmation dialog; UI visual/mobile (`375px`) layout follows established responsive primitives verified in prior steps and should be visually inspected once Chrome debugging is allowed.

### Decisions
- Approved / Documented: Decision 021 recorded in `docs/decisions.md`.

### Next exact task
- Phase 7 — Step 7.1: Backend Customer Dashboard Aggregation & One-Click Reorder API (`src/modules/customer/customer.routes.ts`, `POST /api/v1/orders/:id/reorder`, `tests/customer-isolation.test.ts` in `web-to-print-api`).

### Do not redo
- Completed Phase 6 Steps 6.1–6.3 (`src/modules/proofs/*`, `src/modules/production/*`, `/orders/[id]/proofs`, `tests/proof-review.test.ts`).

## Session 2026-12-03 — Phase 6 Step 6.2 (Backend Server-Side Print-File Generator & CSV Variable-Data Merge Engine)

### PRD scope
- Sections: §04, §07, §08, §13, §16
- `artifact.md` step(s): Phase 6 — Step 6.2

### Repository state checked
- Existing implementation: Step 4.1 `fitPlaceholderText` solver (`fitting.service.ts`) & `designs.service.ts` SVG/PNG renderer, Step 6.1 `assertProofApproved` hard approval gate (`approval-gate.ts`) & `invalidateOrderItemProofOnEdit` (`proofs.service.ts`), and `divisions`/`production_files` schema (`0002`–`0005`).

### Completed
- [x] **Bundled TTF Fonts & Vercel Serverless Config (`assets/fonts/*.ttf`, `src/modules/production/font-loader.ts`, `vercel.json`)**:
  - Bundled `SpaceGrotesk.ttf`, `Inter.ttf`, and `JetBrainsMono.ttf` inside `assets/fonts/`, disabled system font loading (`loadSystemFonts: false`) in `@resvg/resvg-js`, registered `.ttf` fonts on `pdfkit`, and configured `vercel.json` (`maxDuration: 60`, `memory: 1024`, `includeFiles: "assets/fonts/**"`).
- [x] **Server-Side Print-File Engine (`src/modules/production/print-engine.service.ts`, `production.types.ts`, `src/types/svg-to-pdfkit.d.ts`)**:
  - Enforces `assertProofApproved` (`409 PROOF_NOT_APPROVED`) before generating high-res vector Print PDF (`pdfkit` + `svg-to-pdfkit`) and exact-DPI Print PNG (`@resvg/resvg-js`) matching division specs (`stamps`: 600 DPI / 0 mm bleed; `race_event_numbers`: 300 DPI / 3 mm bleed; crop marks; laser-cut trim outline).
  - Enforces `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` naming, SHA-256 checksums (`computeSha256Hex`), bounded concurrent uploads into admin-only `production-files` storage, and `production_files` persistence.
- [x] **CSV Variable-Data Merge & Proof Hook (`src/modules/production/csv-merge.service.ts`, `production.routes.ts`, `production.schemas.ts`, `src/app.ts`)**:
  - Added `POST /api/v1/orders/:orderId/items/:itemId/csv` (`orderCsvRouter`) using `csv-parse/sync`, formula-injection neutralization (`=`, `+`, `-`, `@`), row-level `fitPlaceholderText` checks reporting exact 1-based row numbers (`422 CSV_VALIDATION_FAILED`), sanitized CSV persistence in `artwork-uploads`, and automatic CSV-to-proof revision generation (`v2` pending proof with `csv_preview_rows` rows 1-3, re-locking `ready_for_production`).
  - Added `POST /api/v1/admin/orders/:orderId/generate-print-files` (`adminProductionRouter`) producing per-row `row0001_print.pdf`/`.png` files + `ZipArchive` `batch.zip` for CSV orders.
- [x] **Automated Integration Suite (`tests/print-csv-engine.test.ts`)**:
  - Verified formula sanitization, `403`/`409` guards, approved 600 DPI / 0 mm bleed Stamp PDF+PNG checksums & IHDR width, row-level CSV error reporting (rows 2 & 4), 10-row CSV-to-proof `v2` revision with Row 7 long-name shrink/tracking, and approved 21-file (`10 PDF + 10 PNG + 1 batch.zip`) generation & SHA-256 verification.

### Validation
- Commands run (`web-to-print-api` after final edit):
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (`0` matches)
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (exit `0`)
  - `npm run lint` (`eslint .`) -> PASS (exit `0`)
  - `npm test` (`vitest run`) -> PASS (**11 test files, 68/68 tests passed**, including `tests/print-csv-engine.test.ts` 4/4)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (exit `0`)

### Decisions
- Approved / Documented: Decision 020 recorded in `docs/decisions.md`.

### Next exact task
- Phase 6 — Step 6.3: Frontend Proof Review (`v1, v2...`), CSV Variable-Data Upload & Approval UX (`/orders/[id]/proofs` in `web-to-print-frontend`).

### Do not redo
- Completed Phases 0–5 and Steps 6.1–6.2 (`src/modules/production/*`, `src/modules/proofs/*`, `assets/fonts/*`, `vercel.json`).

## Session 2026-12-03 — Phase 6 Step 6.1 (Backend Proof Versioning, Audit Logs & Strict Approval Gate)

### PRD scope
- Sections: §03, §08, §11, §13, §16
- `artifact.md` step(s): Phase 6 — Step 6.1

### Repository state checked
- Existing implementation: `orders` / `order_items` / `proof_versions` / `proof_approval_logs` schema & RLS (`0003`–`0004`), Step 5.1 initial `v1` proof creation in `orders.service.ts`, `buildProofSvg`/`renderSvgToPngBuffer`/`updateSavedDesign` in `designs.service.ts`, and `EmailService` triggers (`sendProofReady`, `sendChangeRequested`, `sendProofApproved`).

### Completed
- [x] **Additive Audit Migration (`supabase/migrations/0005_proof_audit_actions.sql`)**:
  - Expanded `proof_approval_logs_action_check` to `('approved', 'changes_requested', 'generated', 'invalidated')` and added lookup indexes on `proof_approval_logs(proof_version_id)` and `order_items(saved_design_id)`. Applied cleanly via `npm run migrate` (`5/5` migrations applied).
- [x] **Hard Server-Side Approval Gate (`src/modules/production/approval-gate.ts`)**:
  - Implemented `getOrderApprovalGateStatus` & `assertProofApproved` checking `payment_status === 'paid'`, latest active `proof_versions` status (`=== 'approved'`) per line item, and matching `'approved'` `proof_approval_logs` record, throwing `409 PROOF_NOT_APPROVED` when unapproved or invalidated.
- [x] **Proof Versioning Service, Routes & Post-Approval Edit Invalidation (`src/modules/proofs/*`, `src/app.ts`, `src/modules/designer/designs.service.ts`)**:
  - Mounted `GET /api/v1/orders/:orderId/proofs`, `POST /api/v1/orders/:orderId/proofs`, `POST /api/v1/orders/:orderId/proofs/:proofId/request-changes`, and `POST /api/v1/orders/:orderId/proofs/:proofId/approve` with strict owner/org/admin isolation and `<= 300s` signed URLs on private `proofs` bucket (zero `production_files`).
  - Preserved immutable `v1, v2...` storage objects & snapshots, superseded prior versions cleanly, blocked stale/superseded or pending-revision approvals with `409`, kept `orders.stage = 'proof'` upon approval, triggered `sendProofReady`/`sendChangeRequested`/`sendProofApproved`, and automatically invalidated prior approvals (`PATCH /api/v1/designs/:id` hook + `invalidateOrderItemProofOnEdit`).
- [x] **Integration Tests (`tests/proof-gate.test.ts`, `tests/migrations-sql.test.ts`)**:
  - Verified `401`/`403` isolation, unapproved `409 PROOF_NOT_APPROVED` gate lock, mandatory change-request comment & log, `v2` superseding `v1` + stale `v1` rejection, `v2` approval audit metadata & gate unlock while preserving `stage = 'proof'`, and post-approval design/item edit invalidation re-locking the gate cleanly.

### Validation
- Commands run (`web-to-print-api` after final edit):
  - `npm run migrate` -> PASS (`0005_proof_audit_actions.sql` applied, 5 total migrations)
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (`0` matches)
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (exit `0`)
  - `npm run lint` (`eslint .`) -> PASS (exit `0`)
  - `npm test` (`vitest run`) -> PASS (**10 test files, 64/64 tests passed**, including `tests/proof-gate.test.ts` 5/5 & `tests/migrations-sql.test.ts` 6/6)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (exit `0`)

### Decisions
- Approved / Documented: Decision 019 recorded in `docs/decisions.md`.

### Next exact task
- Phase 6 — Step 6.2: Backend Server-Side Print-File Generator & CSV Variable-Data Merge Engine (`print-engine.service.ts`, `csv-merge.service.ts`, bundled font assets, `OrderID_ProductType_Date_Output` naming, `checksum_sha256`, `tests/print-csv-engine.test.ts`).

### Do not redo
- Completed Phases 0–5 and Step 6.1 proof versioning & hard approval gate (`src/modules/production/approval-gate.ts`, `src/modules/proofs/*`).

## Session 2026-12-03 — Phase 5 Step 5.2 (Frontend Checkout Flow, Order Confirmation & VAT Receipt)

### PRD scope
- Sections: §03, §05, §10, §12, §13, §16
- `artifact.md` step(s): Phase 5 — Step 5.2

### Repository state checked
- Existing implementation: Step 5.1 `/api/v1/orders/checkout` + `/api/v1/webhooks/stripe` + `/api/v1/orders/:id/invoice`, Step 4.2 `DesignerWorkspace` (`dh_pending_checkout`), `RoleGuard`, `pricingApi`, and `designerApi`.

### Completed
- [x] **Order Types, Safe Redirect Helpers & `ordersApi` (`web-to-print-frontend/src/types/orders.ts`, `src/lib/checkout-helpers.ts`, `src/lib/api/orders.ts`, `src/lib/api-client.ts`)**:
  - Added typed `ordersApi.checkout` & `ordersApi.getInvoice`, Zod `validateCheckoutForm`, `resolveCheckoutRedirect` (constraining redirects strictly to Stripe Checkout HTTPS or same-origin URLs), and `formatInvoiceDate`.
- [x] **Checkout Review & Stripe Redirect (`/checkout`, `src/components/orders/checkout-workspace.tsx`, `src/app/checkout/page.tsx`, `src/components/designer/designer-workspace.tsx`)**:
  - Updated `/designer` *"Save & Proceed to Checkout"* CTA to navigate directly to `/checkout?designId=...`.
  - Built `/checkout` showing configured dimensions/substrate/finishing/quantity specs, server-recomputed unit net, `-18%` volume discount savings, `20%` VAT, and **VAT-Inclusive Total** (`tabular-nums`), alongside pre-filled billing/delivery inputs and `"Pay & Place Order"`.
- [x] **Order Confirmation & Cancel Pages (`/checkout/success`, `/checkout/cancel`)**:
  - `/checkout/success?orderId=...` queries `GET /api/v1/orders/:id/invoice` directly to show honest backend `payment_status` (`UNPAID` until verified webhook -> `PAID` + `Stage: PROOF` with `"Review v1 Proof"` & `"View & Print VAT Invoice"` CTAs).
  - `/checkout/cancel?orderId=...` shows unpaid quote summary with `"Return to Checkout"` and `"Resume Designer"` links.
- [x] **Printable VAT Invoice & Receipt (`/orders/[id]/invoice`, `src/components/orders/invoice-document.tsx`, `src/app/orders/[id]/invoice/page.tsx`, `src/app/globals.css`)**:
  - Built formatted tax invoice with `INV-...`/`ORD-...` refs, billing org/VAT reg block, per-line specs + accounting codes, VAT totals, `"Print / Save as PDF"`, and `"Download JSON Receipt"` (zero `production_files`), plus `@media print` chrome hiding.
- [x] **Unit & Client API Tests (`tests/checkout-receipt.test.ts`)**:
  - Verified `validateCheckoutForm`, `resolveCheckoutRedirect`, `formatInvoiceDate`, `ordersApi.checkout` / `ordersApi.getInvoice`, and `403` error normalization.

### Validation
- Commands run (`web-to-print-frontend` after final edit):
  - `npm run typecheck` (`tsc --noEmit`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (5 test files, 28/28 tests passed: `tests/checkout-receipt.test.ts` 4/4, `tests/designer-studio.test.ts` 5/5, `tests/pricing-configurator.test.ts` 3/3, `tests/catalog-storefront.test.ts` 3/3, `tests/auth-shell.test.ts` 13/13)
  - `npm run build` (`next build`) -> PASS (exit 0, 14/14 routes)
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (0 matches)
- Live browser verification (`1440×900` desktop & `375×812` mobile in Chrome DevTools against `http://localhost:3000` + `http://localhost:4000`):
  - Executed full flow: signup -> `/products/tyvek-race-bib-numbers` (`100` qty `-18%`, `£101.35`) -> `/designer` *"Save & Proceed to Checkout"* -> `/checkout` (inline delivery error on blank address -> `"Pay & Place Order — £101.35"`) -> `/checkout/success` (`UNPAID`) -> `/checkout/cancel` -> `/orders/[id]/invoice` -> triggered real signed `checkout.session.completed` webhook (`200 OK`) -> clicked `"Refresh Status"` -> observed `PAYMENT VERIFIED · ORDER CONFIRMED` (`PAID`, `Stage: PROOF`) and `PAID` VAT invoice across both `1440×900` & `375×812` with zero horizontal overflow. Added `prefetch={false}` on `/orders/[id]/proofs` link cleanly afterward to silence Step 6.3 route prefetch `404`s and re-verified full `typecheck`, `lint`, `test`, and `next build`.

### Decisions
- Approved / Documented: Decision 018 recorded in `docs/decisions.md`.

## Session 2026-12-03 — Phase 5 Step 5.1 (Backend Transactional Order Creation, Stripe Checkout, Webhooks & Email Triggers)

### PRD scope
- Sections: §03, §05, §08, §13, §14, §16
- `artifact.md` step(s): Phase 5 — Step 5.1

### Repository state checked
- Existing implementation: `orders`, `order_items`, `proof_versions`, `payment_events`, `notification_logs` schema & RLS (`0003`–`0004`), raw-body Express middleware on `/api/v1/webhooks/stripe` (`src/app.ts`), `calculateProductPricing`, and proof SVG/PNG renderer (`designs.service.ts`).

### Completed
- [x] **Environment & EmailService Abstraction (`src/config/env.ts`, `src/modules/notifications/email.service.ts`)**:
  - Added validated Stripe/Resend env helpers (`isStripeConfigured`, `isStripeWebhookSecretConfigured`, `isResendConfigured`).
  - Implemented `EmailService` with `ResendEmailTransport` (HTTP API) and `ConsoleEmailTransport` (local/test), persisting every notification cleanly to `notification_logs` with duplicate suppression (`idempotency_key`) across all 6 lifecycle triggers (`order_confirmed`, `proof_ready`, `change_requested`, `proof_approved`, `status_changed`, `order_completed`).
- [x] **Orders, Checkout, Stripe Webhooks & Xero Payload (`src/modules/orders/orders.types.ts`, `orders.schemas.ts`, `xero-payload.ts`, `orders.service.ts`, `orders.routes.ts`, `webhooks.routes.ts`, `src/app.ts`)**:
  - `POST /api/v1/orders/checkout` (`requireAuth`): ignores/strips spoofed client prices/status fields, verifies ownership of `saved_design_id` / `uploaded_artwork_path`, recomputes authoritative pricing & VAT breakdown server-side, snapshots immutable financial columns & ACCREC `xero_payload` onto `orders`/`order_items`, and creates a `mode: 'payment'` Stripe Checkout Session with `idempotencyKey`.
  - `POST /api/v1/webhooks/stripe`: verifies raw-body HMAC signature (`stripe.webhooks.constructEvent`), records `payment_events.stripe_event_id` idempotently (`23505` safe duplicate no-op), transitions paid orders to `stage = 'proof'` while generating & storing `v1` `proof_versions` into private `proofs` bucket (`orders/{OrderID}/{OrderID}_{division}_{Date}_proof_v1.(png|svg)`), leaves `production_files` completely untouched/locked, handles `payment_failed`/`expired` & `charge.refunded`, and fires `sendOrderConfirmed` + `sendProofReady`.
  - `GET /api/v1/orders/:id/invoice` (`requireAuth`): returns owner/org/admin-isolated VAT-inclusive receipt & `xero_payload` with zero `production_files`.
- [x] **Automated Integration Suite (`tests/checkout-webhook.test.ts`)**:
  - Added 5 end-to-end integration tests verifying auth boundaries, Stripe SDK `mode: 'payment'` params, tampered price ignoring, missing/bad signature `400` rejection, signed webhook transition to `proof` + `v1` proof creation + `0` `production_files` + email logs, replay idempotency, cross-customer `403` isolation, and failed/refund webhook events with full `afterAll` cleanup.

### Validation
- Commands run (`web-to-print-api` after final edit):
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (9 test files, 59/59 tests passed, including `tests/checkout-webhook.test.ts` 5/5)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (exit 0)
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (0 matches)

### Decisions
- Approved / Documented: Decision 017 recorded in `docs/decisions.md`.

## Session 2026-12-03 — Phase 4 Step 4.2 (Frontend In-Browser Web-to-Print Designer & Proof Preview)

### PRD scope
- Sections: §03, §04, §06, §12, §13, §16
- `artifact.md` step(s): Phase 4 — Step 4.2

### Repository state checked
- Existing implementation: Step 4.1 `/api/v1/designs/*` routes, Step 3.2 `ProductConfigurator` (`buildDesignerHref`, `dh_pending_config`), `RoleGuard`, and `/designer` handoff shell.

### Completed
- [x] **Shared Designer Types, Fitting Solver, Bounds Validator & Helpers (`web-to-print-frontend/src/types/designer.ts`, `src/lib/designer-fitting.ts`, `src/lib/designer-bounds.ts`, `src/lib/designer-helpers.ts`, `src/lib/api/designer.ts`, `src/lib/api-client.ts`)**:
  - Ported pure `fitPlaceholderText`, `computeRotatedElementBounds`, `validateDesignerDocumentBounds`, and real-time `clampElementInsideSafeBounds` identically from `web-to-print-api`.
  - Added typed `designerApi` supporting `FormData` multipart upload (`apiMultipartRequest`) and Bearer JWT persistence across `/upload-artwork`, `/preview-proof`, and `/designs` CRUD.
- [x] **Interactive Canvas, Inspector, Artwork Uploader & Proof Modal (`src/components/designer/*`, `src/app/designer/page.tsx`)**:
  - Built `DesignerCanvas` with `mm`-scaled SVG Bleed, Trim, and Safe Margin overlays, pointer drag/resize (`touch-none`), 1 mm / 5 mm keyboard arrow nudging, and live shrink-to-fit / overflow status.
  - Built `DesignerInspector` for switching `product_templates`, adding text/logo layers, editing copy/fonts/clamped font sizes/colours/alignments, and numeric/nudge transform editing constrained inside safe margins.
  - Built `ArtworkUploaderPanel` accepting `.pdf`, `.svg`, `.ai`, and `.png` up to 50 MB with pre-validation, DPI advisory, signed preview thumbnail, and SVG sanitization indicator.
  - Built `ProofPreviewModal` displaying server-rendered `svg+png` proof previews, geometry specs, and fit metrics, plus `/designer?designId=...` save & reload persistence and checkout handoff state (`dh_pending_checkout`).
- [x] **Unit & Client API Tests (`tests/designer-studio.test.ts`)**:
  - Verified live fitting shrink/tracking parity, rotated safe-area clamping, proportional template hydration, 50 MB/extension pre-validation, and `designerApi` Bearer/FormData + error normalization.

### Validation
- Commands run (`web-to-print-frontend` after final edit):
  - `npm run typecheck` (`tsc --noEmit`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (4 test files, 24/24 tests passed: `tests/designer-studio.test.ts` 5/5, `tests/pricing-configurator.test.ts` 3/3, `tests/catalog-storefront.test.ts` 3/3, `tests/auth-shell.test.ts` 13/13)
  - `npm run build` (`next build`) -> PASS (exit 0)
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (0 matches)
- Live browser verification (`1440×900` desktop & `375×812` mobile in Chrome DevTools against `http://localhost:3000` + `http://localhost:4000`):
  - Verified configurator → `/designer?...` handoff, Bleed/Trim/Safe overlays, long name shrink-to-fit readout (`14.25pt` + `SHRINK-TO-FIT ACTIVE`), `X=0` clamped immediately back to `5mm`, server PNG Proof Preview modal (`SVG+PNG`, `300 DPI`), Save Design + `/designer?designId=...` reload hydration, `Upload Finished Artwork` dropzone + specs, `375×812` & `1440×900` layout with 0 horizontal overflow and 0 console/API errors. (Actual OS file-picker upload in Chrome DevTools was blocked by MCP workspace-root policy, while multipart `.pdf`/`.svg`/`.ai`/`.png` upload & SVG sanitization against Supabase Storage remain verified in backend `tests/designer.test.ts` + frontend `tests/designer-studio.test.ts`.)
  - **Note carried forward (non-Step 4.2):** Browser verifier noted pre-signup footer `<Link href="/dashboard">` prefetched a `307` redirect to `/login?next=%2Fdashboard` which Next.js client router cached across initial post-signup client navigation (`signup/page.tsx` from Step 1.4). Direct navigation to `/dashboard`, `/products/*`, and `/designer` worked cleanly.

### Decisions
- Approved / Documented: Decision 016 recorded in `docs/decisions.md`.

## Session 2026-12-03 — Phase 4 Step 4.1 (Shared Fitting Engine, Artwork Upload API & Saved Designs CRUD)

### PRD scope
- Sections: §03, §04, §06, §13, §14, §16
- `artifact.md` step(s): Phase 4 — Step 4.1

### Repository state checked
- Existing implementation: `saved_designs` schema (`0003`), customer/org & `artwork-uploads` storage RLS policies (`0004`), `src/contracts/domain.ts` (`PlaceholderRule`, `DesignerDocument`, `DesignerElement`), `requireAuth`, `calculateProductPricing`, and `catalog.mappers.ts`.

### Completed
- [x] **Shared Deterministic Placeholder Fitting Solver (`src/modules/designer/fitting.service.ts`)**:
  - Pure TypeScript solver implementing proportional glyph/monospace character advance metrics, word-wrap budgeting up to `max_lines`, binary-searched `resolved_font_size_pt` (`[min_font_size_pt, max_font_size_pt]`), tracking compression (`[tracking_min_em, tracking_max_em]`), `shrink_to_fit: false` strict mode, and explicit `overflow_reason` reporting.
- [x] **Designer Boundary Validator (`src/modules/designer/bounds-validator.ts`)**:
  - Pure TypeScript validator enforcing document dimensions against product configuration, division `safe_margin_mm`, rotated element AABB containment within `[safe_margin_mm, width_mm - safe_margin_mm]` x `[safe_margin_mm, height_mm - safe_margin_mm]`, required template placeholders, and fitted text overflow checks.
- [x] **Artwork Upload & Sanitization (`src/modules/designer/artwork-upload.service.ts`)**:
  - Enforces 50 MB max (`413 FILE_TOO_LARGE`), extension/MIME parity, executable/archive blocking, PNG IHDR dimension parsing, PDF/AI `%PDF-`/`%!PS-Adobe-` magic-byte checks, and strict server-side `sanitizeSvgContent()` stripping `<!DOCTYPE>`/`<!ENTITY>`, processing instructions, `<script>`, `<iframe>`/`<object>`/`<embed>`, `<foreignObject>`, `on*` event handlers, CSS `@import`/unsafe `url(...)`, and external `href`/`xlink:href` before uploading into private `artwork-uploads/{userId}/{uuid}.{ext}` storage with short-lived signed URLs.
- [x] **Saved Designs CRUD & Proof Preview (`src/modules/designer/designer.types.ts`, `designer.schemas.ts`, `designs.service.ts`, `designs.routes.ts`, `src/app.ts`)**:
  - Mounted `/api/v1/designs` behind `requireAuth` with `POST /upload-artwork`, `POST /preview-proof` (returning authoritative XML-escaped proof SVG + rasterized PNG data URL via lazy `@resvg/resvg-js` + fitted placeholder metrics), `POST /`, `GET /`, `GET /:id`, `PATCH /:id`, and `DELETE /:id` with strict customer/organization & storage-prefix isolation (`403 FORBIDDEN`).
- [x] **Comprehensive Tests (`tests/designer.test.ts`)**:
  - Added 11 unit and live integration tests covering fitting bounds/overflow, rotated safe-area checks, SVG sanitization, 50 MB rejection, valid `PNG`/`PDF`/`AI`/`SVG` storage upload verification, `.exe`/`.html`/spoofed binary rejection, `preview-proof`, full Saved Designs CRUD, and cross-customer `403` isolation with complete `afterAll` cleanup.

### Validation
- Commands run (`web-to-print-api` after final edit):
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (8 test files, 54/54 tests passed, including `tests/designer.test.ts` 11/11)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (exit 0)
  - Escape-hatch scan (`Select-String` across `src/`, `tests/`) -> PASS (0 matches)

### Decisions
- Approved / Documented: Decision 015 recorded in `docs/decisions.md`.

## Session 2026-12-03 — Phase 3 Step 3.2 (Frontend Product Configurator & Instant Live-Price Calculator)

### PRD scope
- Sections: §02, §03, §04, §05, §12, §13
- `artifact.md` step(s): Phase 3 — Step 3.2

### Repository state checked
- Existing implementation: Step 3.1 (`POST /api/v1/pricing/calculate`), Step 2.2 (`/divisions/[slug]`, `/products/[slug]` shell, `/calculator` teaser), `src/types/domain.ts` (`PricingRequest`, `PricingBreakdown`), and `AuthProvider` / `RoleGuard`.

### Completed
- [x] **Pricing Types, API Client & Configurator Helpers (`web-to-print-frontend/src/types/pricing.ts`, `src/lib/api/pricing.ts`, `src/lib/api-client.ts`, `src/lib/configurator-helpers.ts`)**:
  - Typed `pricingApi.calculate()`, `formatCurrency()`, bounded `buildSizePresets()`, `computeTierProgressPercent()`, `parsePricingFieldErrors()`, and `PendingConfiguratorState` URL + `sessionStorage` persistence helpers.
- [x] **Interactive Product Configurator Component (`src/components/pricing/product-configurator.tsx`)**:
  - Division & product selectors (`/calculator`), dynamic numeric Width/Height `mm` inputs + preset chips + orientation selector, substrate radio cards, multi-select finishing add-ons, quantity input + quick presets + live volume discount unlock progress bar, `150ms` debounced `AbortController` recalculation against `POST /api/v1/pricing/calculate`, inline server validation errors, expandable Net/VAT breakdown, auth-aware `Design Artwork in Browser` / `Upload Finished Artwork` CTAs, and fixed mobile sticky price bar (`< lg`).
- [x] **Configurator Routes & Designer Handoff Shell (`src/app/calculator/page.tsx`, `src/app/products/[slug]/page.tsx`, `src/app/designer/page.tsx`)**:
  - Upgraded `/calculator` (defaulting to first active division cleanly or `?division=`/`?product=` params) and `/products/[slug]` (live configurator + active `templates` & `design_placeholders` printable constraints below).
  - Added role-protected `/designer` placeholder shell verifying carried configuration state cleanly for Step 4.2 without implementing canvas editing or checkout prematurely.
- [x] **Unit Tests (`tests/pricing-configurator.test.ts`)**:
  - Verified `pricingApi.calculate()`, `parsePricingFieldErrors()`, `buildSizePresets()`, `computeTierProgressPercent()`, `formatCurrency()`, and `buildDesignerHref()`.

### Validation
- Commands run (`web-to-print-frontend` after final edit):
  - `npm run typecheck` (`tsc --noEmit`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (3 test files, 19/19 tests passed: `tests/pricing-configurator.test.ts` 3/3, `tests/catalog-storefront.test.ts` 3/3, `tests/auth-shell.test.ts` 13/13)
  - `npm run build` (`next build`) -> PASS (exit 0)
- Live browser verification (`1440x900` desktop & `375x812` mobile in Chrome DevTools against live `web-to-print-api` + `next start`):
  - Verified `/calculator` (`qty: 100` tier switch `-18%`, `£95.45` Labels total, material/finishing updates to `£117.10`, inline server `400` Width `5mm` error banner & field message with 0 console/network errors).
  - Verified `/products/custom-die-cut-vinyl-labels` at `375x812` (mobile sticky bar, 0 horizontal overflow) & `1440x900` (Net & VAT breakdown toggle, template placeholder constraints, and `"Design Artwork in Browser"` redirecting unauthenticated user to `/login?next=%2Fdesigner%3F...` preserving all query params). (Updated `/calculator` default selection from alphabetical to `divisions[0]` afterward and re-verified `typecheck`, `lint`, `test`, and `next build` cleanly.)

### Decisions
- Approved / Documented: Decision 014 recorded in `docs/decisions.md`.

### Known issues / risks
- None for Step 3.2.

### Next exact task
- Proceed to **Phase 4 — Step 4.1: Shared Fitting Engine, Artwork Upload API & Saved Designs CRUD** (`src/modules/designer/fitting.service.ts`, `src/modules/designer/bounds-validator.ts`, `src/modules/designer/designs.routes.ts` in `web-to-print-api`).

### Do not redo
- Phases 0–2, Step 3.1 backend pricing engine, and Step 3.2 interactive configurator (`/calculator`, `/products/[slug]`, `/designer` handoff shell).

## Session 2026-12-03 — Phase 3 Step 3.1 (Backend Authoritative Pricing Engine & Volume Discount Calculator)

### PRD scope
- Sections: §02, §03, §04, §05, §13, §16
- `artifact.md` step(s): Phase 3 — Step 3.1

### Repository state checked
- Existing implementation: Phase 0, Phase 1 (Steps 1.1–1.4), and Phase 2 (Steps 2.1–2.2) complete, including `src/contracts/domain.ts` (`PricingRequest`, `PricingBreakdown`, `AppliedDiscountTier`), `src/modules/catalog/*`, `src/scripts/seed-data.ts`, and `app_settings` (`vat_rate`, `currency_code`).

### Completed
- [x] **Strict Pricing Validation Schema (`src/modules/pricing/pricing.schemas.ts`)**:
  - `calculatePricingSchema` enforcing `.strict()` payload validation (rejecting client-supplied totals/discounts/VAT overrides), unique `finishing_keys`, whole integer `quantity` (`1..1,000,000`), and `product_id` or `product_slug`.
- [x] **Pure Deterministic Pricing Engine & DB Orchestrator (`src/modules/pricing/pricing.service.ts`)**:
  - Implemented `calculatePricingFromRules()` supporting all 4 formula models (`area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`), validating `width_mm`/`height_mm` bounds, `orientation`, `material_key`, and `finishing_keys` with field-level `400 PRICING_CONFIGURATION_INVALID` details.
  - Implemented automatic `pricing_tiers` threshold matching, `next_tier` unlock hints (`units_needed`), configurable `app_settings` `vat_rate`/`currency_code` lookup via `calculateProductPricing()`, and exact integer-penny rounding.
- [x] **Public Instant Calculator Endpoint (`src/modules/pricing/pricing.routes.ts`, `src/app.ts`)**:
  - Mounted `POST /api/v1/pricing/calculate` (public access for visitor instant calculator).
- [x] **Automated Unit & Live Boundary Tests (`tests/pricing.test.ts`)**:
  - 6 comprehensive unit + integration tests covering all 6 print divisions, quantity discount thresholds (`24 vs 25`, `99 vs 100`, `249 vs 250`, `999 vs 1000`), integer-penny arithmetic identities, configurable VAT scaling, tampered payload rejection (`400`), out-of-range bounds (`400`), and unknown product (`404`).

### Validation
- Commands run (`web-to-print-api`):
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (0 errors)
  - `npm run lint` (`eslint .`) -> PASS (0 errors)
  - `npm test` (`vitest run`) -> PASS (7 test files, 43/43 tests passed: `tests/pricing.test.ts` 6/6, `tests/catalog.test.ts` 8/8, `tests/auth-rbac.test.ts` 8/8, `tests/seed-data.test.ts` 8/8, `tests/migrations-sql.test.ts` 6/6, `tests/contracts-parity.test.ts` 1/1, `tests/health.test.ts` 6/6)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (0 errors)

### Decisions
- Approved / Documented: Decision 013 recorded in `docs/decisions.md` (explicit geometric formulas for `engraving_plate` & `cut_perimeter_area`, integer-penny rounding sequence).

### Known issues / risks
- None for Step 3.1.

### Next exact task
- Proceed to **Phase 3 — Step 3.2: Frontend Product Configurator & Instant Live-Price Calculator** (`/calculator` and `/products/[slug]` interactive configurator in `web-to-print-frontend`).

### Do not redo
- Phase 0, Phase 1 (Steps 1.1–1.4), Phase 2 (Steps 2.1–2.2), and Phase 3 Step 3.1 (`src/modules/pricing/*`, `tests/pricing.test.ts`).

## Session 2026-12-03 — Phase 2 Step 2.2 (Frontend Boutique-Industrial Homepage, 6-Division Hub & Live Work Gallery)

### PRD scope
- Sections: §01, §02, §04, §12, §13
- `artifact.md` step(s): Phase 2 — Step 2.2

### Repository state checked
- Existing implementation: Phase 0, Phase 1 (Steps 1.1–1.4), and Phase 2 Step 2.1 (`/api/v1/divisions`, `/api/v1/products`, `/api/v1/products/:slug`, `/api/v1/gallery`) complete and verified.

### Completed
- [x] **Typed Catalog Layer & Pure Storefront Helpers (`web-to-print-frontend/src/types/catalog.ts`, `src/lib/api/catalog.ts`, `src/lib/api-client.ts`, `src/lib/catalog-helpers.ts`)**:
  - Typed API wrappers for `/api/v1/divisions`, `/api/v1/products`, `/api/v1/products/:slug`, and `/api/v1/gallery`, plus helpers (`selectPreviewGalleryItems`, `normalizeDivisionFilter`, `splitSpecCaption`, `formatTierRange`, `formatPricingFormulaLabel`).
- [x] **Boutique-Industrial Storefront Components & Assets (`src/components/catalog/*`, `public/images/*`, `public/favicon.ico`, `next.config.ts`, `src/components/layout/footer.tsx`)**:
  - Built `StorefrontHero` (`framer-motion`), equal-weight 6-division `DivisionHub` (`300/600 DPI`, bleed, safe margin, `CSV Merge Ready` badges, product counts), `GalleryPreviewStrip` with Instant Calculator teaser band, and interactive `GalleryExplorer` + accessible `GalleryDetailModal`.
  - Created 12 bespoke vector gallery specimens (`public/images/gallery/*.svg`), 6 template wireframe SVGs (`public/images/templates/*.svg`), and `public/favicon.ico`.
  - Updated `GET /api/auth/session` to return `200 { authenticated: false }` when unauthenticated visitors have no cookies (zero browser console `401` errors on public routes).
- [x] **Storefront App Router Pages (`src/app/page.tsx`, `src/app/divisions/[slug]/page.tsx`, `src/app/gallery/page.tsx`, `src/app/products/[slug]/page.tsx`, `src/app/calculator/page.tsx`)**:
  - Implemented dynamic SSR `/` storefront, `/divisions/[slug]` division spec & parameter-driven product catalog (`404` on unknown division), filterable `/gallery` (`?division=` sync + zoom/spec modal), and placeholder configurator/calculator shells linking cleanly without embedding Phase 3/4 pricing or canvas editors yet.
- [x] **Unit Tests (`tests/catalog-storefront.test.ts`)**:
  - Verified `catalogApi` endpoint URLs/query encoding/`404` error normalization and pure catalog helper behavior.

### Validation
- Commands run (`web-to-print-frontend`):
  - `npm run typecheck` (`tsc --noEmit`) -> PASS (exit 0)
  - `npm run lint` (`eslint .`) -> PASS (exit 0)
  - `npm test` (`vitest run`) -> PASS (2 test files, 16/16 tests passed: `tests/catalog-storefront.test.ts` 3/3, `tests/auth-shell.test.ts` 13/13)
  - `npm run build` (`next build`) -> PASS (exit 0)
- Live browser & HTTP verification (`1440x900` desktop & `375x812` mobile in Chrome DevTools against live `web-to-print-api` + `next start`):
  - `/` (Hero + 6 equal-weight division cards + 6 gallery specimen previews): 0 console errors, 0 failed network requests, 0 broken images, 0 horizontal overflow.
  - `/divisions/labels_stickers`: division specs, parameter-driven products, and specimens verified with 0 console/network/image errors.
  - `/gallery`: All Divisions (all 12 SVGs rendered cleanly) and `MTB Boards` filter (`2 SPECIMENS`), zoom modal open/close (`Escape` + close button), and `0` horizontal overflow verified at `375x812` & `1440x900`.
  - SSR HTTP checks verified `200` on `/`, `/divisions/labels_stickers`, `/divisions/stamps`, `/products/custom-die-cut-vinyl-labels`, `/gallery`, `/gallery?division=mtb_boards`, `/calculator`, and `404` on `/divisions/nonexistent_div`.

### Decisions
- Approved / Documented: Decision 012 recorded in `docs/decisions.md`.

### Known issues / risks
- None for Step 2.2.

### Next exact task
- Proceed to **Phase 3 — Step 3.1: Backend Authoritative Pricing Engine & Volume Discount Calculator** (`src/modules/pricing/pricing.service.ts`, `POST /api/v1/pricing/calculate`, `tests/pricing.test.ts` in `web-to-print-api`).

### Do not redo
- Phase 0, Phase 1 (Steps 1.1–1.4), Phase 2 Step 2.1, and Phase 2 Step 2.2 storefront hub, `/divisions/[slug]`, and `/gallery`.

## Session 2026-12-03 — Phase 2 Step 2.1 (Backend Catalog, Division, Template & Live Gallery APIs)

### PRD scope
- Sections: §03, §04, §12, §13, §14
- `artifact.md` step(s): Phase 2 — Step 2.1

### Repository state checked
- Existing implementation: Phase 0 and Phase 1 (Steps 1.1–1.4) complete, including `0002_catalog_and_pricing.sql`, `0004_rls_policies.sql`, `src/scripts/seed-data.ts`, `src/middleware/auth.ts`, and `src/contracts/domain.ts`.

### Completed
- [x] **Catalog Types, Zod Schemas & Shared Mappers (`src/lib/async-handler.ts`, `src/modules/catalog/catalog.types.ts`, `src/modules/catalog/catalog.schemas.ts`, `src/modules/catalog/catalog.mappers.ts`)**:
  - Strict `.strict()` Zod schemas rejecting `sku` / unknown keys, enforcing dimension bounds (`min <= default <= max`), unique material/finishing/placeholder keys, non-overlapping `pricing_tiers`, and placeholder typography/tracking rules (`min_font_size_pt <= max_font_size_pt`, `tracking_min_em <= tracking_max_em`).
  - Typed Postgres numeric/JSONB row normalizers shared across public and admin services.
- [x] **Public Catalog & Gallery Service + Routes (`src/modules/catalog/catalog.service.ts`, `src/modules/catalog/catalog.routes.ts`)**:
  - `GET /api/v1/divisions` (active divisions ordered by `sort_order`, with DPI, bleed, safe margin, CSV merge flag, and `product_count`).
  - `GET /api/v1/products` (filterable by `?division=<slug>`, returning bounds, materials, finishing options, and sorted `pricing_tiers`).
  - `GET /api/v1/products/:slug` (full configuration schema, `pricing_tiers`, active `product_templates`, and nested `design_placeholders` fitting rules; `404 PRODUCT_NOT_FOUND` on missing/inactive slug).
  - `GET /api/v1/gallery` (published showcase items filterable by `?division=<slug>`).
- [x] **Admin Extensibility Service + Routes (`src/modules/catalog/admin-catalog.service.ts`, `src/modules/catalog/admin-catalog.routes.ts`, `src/app.ts`)**:
  - Protected via router-level `requireAuth` + `requireRole("admin")` (`401` unauthenticated, `403` customer).
  - `POST /api/v1/admin/divisions`, `PATCH /api/v1/admin/divisions/:id`, `POST /api/v1/admin/products`, `PATCH /api/v1/admin/products/:id` (including merged bound validation on partial updates and atomic tier replacement), and `POST /api/v1/admin/templates` (creating template + placeholder fitting rules with rollback on error).
- [x] **Automated Tests (`tests/catalog.test.ts`)**:
  - 8 tests covering SKU-less Zod schemas, public catalog/gallery endpoints & filters, `401`/`403` admin RBAC guards, `409` duplicate slug conflicts, and end-to-end admin extensibility across new divisions, products, and templates with cleanup.

### Validation
- Commands run (`web-to-print-api`):
  - `npm run typecheck` (`tsc -p tsconfig.typecheck.json`) -> PASS (0 errors)
  - `npm run lint` (`eslint .`) -> PASS (0 errors)
  - `npm test` (`vitest run`) -> PASS (6 test files, 37/37 tests passed: `tests/catalog.test.ts` 8/8, `tests/auth-rbac.test.ts` 8/8, `tests/seed-data.test.ts` 8/8, `tests/migrations-sql.test.ts` 6/6, `tests/contracts-parity.test.ts` 1/1, `tests/health.test.ts` 6/6)
  - `npm run build` (`tsc -p tsconfig.json`) -> PASS (0 errors)

### Decisions
- Approved / Documented: Decision 011 recorded in `docs/decisions.md` (Anon-RLS reads for public catalog routes, Admin DB client behind `requireRole("admin")`, `.strict()` SKU-less Zod schemas, and separation of public vs admin product DTOs).

### Known issues / risks
- None for Step 2.1.

### Next exact task
- Proceed to **Phase 2 — Step 2.2: Frontend Boutique-Industrial Homepage, 6-Division Product Hub & Live Work Gallery** (`/` homepage, `/divisions/[slug]`, and `/gallery` in `web-to-print-frontend`).

### Do not redo
- Phase 0 & Phase 1 deliverables (`0001`–`0004` migrations, seed data, backend/frontend auth & shell)
- Phase 2 Step 2.1 catalog module (`src/modules/catalog/*`, `src/lib/async-handler.ts`, `tests/catalog.test.ts`)

## Session 2026-12-03 — Phase 1 Step 1.4 (Frontend Auth Pages & Mobile-First Navigation Shell)
- **Completed:**
  - Configured frontend Vitest + Zod + `@supabase/supabase-js` dependencies (`web-to-print-frontend/package.json`, `vitest.config.mts`).
  - Added typed frontend auth models (`src/types/auth.ts`), typed backend auth client (`src/lib/api/auth.ts`, re-exported via `src/lib/api-client.ts`), public Supabase browser client (`src/lib/supabase-browser.ts`), and `HttpOnly` cookie session helpers (`src/lib/auth-cookies.ts`).
  - Implemented BFF session Route Handler `src/app/api/auth/session/route.ts` (`POST` sets `HttpOnly`, `SameSite=Lax` cookies; `GET` validates via backend `GET /api/v1/me` and auto-refreshes via `POST /api/v1/auth/refresh`; `DELETE` logs out & clears cookies) and `AuthProvider`/`useAuth()` (`src/context/auth-context.tsx`) with reload hydration and proactive JWT refresh scheduling.
  - Implemented Next.js Edge Middleware (`src/middleware.ts` + pure `decideProtectedRouteAccess` in `src/lib/auth-middleware.ts`) protecting `/dashboard/:path*` and `/admin/:path*`, redirecting unauthenticated visitors to `/login?next=<path>` and rewriting non-admin `/admin` requests to `/forbidden` with HTTP `403`.
  - Built Boutique-Industrial accessible `Input` (`src/components/ui/input.tsx`), mobile-first `Navbar` with slide-over drawer and role-gated links (`src/components/layout/navbar.tsx`), architectural `Footer` listing all 6 divisions (`src/components/layout/footer.tsx`), and wrapped `src/app/layout.tsx` (`AuthProvider` + `Navbar` + `Footer`).
  - Implemented `RoleGuard` (`src/components/auth/role-guard.tsx`), `/login` (role-aware redirect & `INVALID_CREDENTIALS` error handling), `/signup` (customer registration & `EMAIL_ALREADY_EXISTS` handling), `/forgot-password` (`resetPasswordForEmail`), `/dashboard` and `/admin` role-protected placeholder pages, and `/forbidden` (`403` page), plus 13 Vitest unit tests (`tests/auth-shell.test.ts`).
  - Updated `BUILD_BLUEPRINT.md` §22, `docs/decisions.md` (Decision 010), `docs/prd-traceability.md`, and `docs/progress-log.md`.
- **Checks Verified (`web-to-print-frontend`):**
  - `npm run typecheck`: exit 0
  - `npm run lint`: exit 0
  - `npm test`: exit 0 (1 file, 13 tests passed)
  - `npm run build`: exit 0 (11 static routes + `/api/auth/session` + `Middleware`)
  - Live HTTP E2E against `web-to-print-api` + `next start -p 3000`: public routes `200`, unauthenticated `/dashboard` & `/admin` `307` to `/login`, signup + `HttpOnly` cookie persistence + reload `200`, customer `/dashboard` `200` and `/admin` `403`, refresh rotation `200`, admin `/admin` `200`, logout clears cookies & `/dashboard` returns `307`. (Live Chrome `375px`/`1440px` DevTools audit remains skipped because `DevToolsActivePort` is unavailable on host Chrome.)

## Session 2026-12-03 — Phase 1 Step 1.3 (Backend Authentication, Session & RBAC Middleware)

### PRD scope
- Sections: §03, §09, §13, §14
- `artifact.md` step(s): Phase 1 — Step 1.3

### Repository state checked
- Existing implementation: Phase 0 complete; Phase 1 Step 1.1 (`0001`–`0004` migrations + RLS) and Step 1.2 (`npm run seed` idempotent catalog + demo accounts) complete and verified.

### Completed
- [x] **Stateless Auth Client & Types (`src/lib/supabase.ts`, `src/modules/auth/auth.types.ts`, `src/types/express.d.ts`)**:
  - Added `createSupabaseAnonAuthClient()` (`persistSession: false`, `autoRefreshToken: false`) for concurrency-safe auth requests.
  - Augmented `Express.Request.user` with `AuthenticatedUser`.
- [x] **Auth Service & RBAC Middleware (`src/modules/auth/auth.service.ts`, `src/middleware/auth.ts`)**:
  - `resolveUserFromAccessToken()`: verifies Bearer JWT via `auth.getUser(token)` and resolves `profiles.role` and `organization_id` / `org_role` strictly from DB (never trusting client headers or request payloads).
  - `optionalAuth`, `requireAuth`, and `requireRole(...allowedRoles)` returning structured `401 UNAUTHORIZED` / `403 FORBIDDEN`.
  - `signupCustomer()`, `loginWithPassword()`, `refreshAuthSession()`, `logoutSession()`, `getMe()`, and `updateMe()` (never allowing `role` self-assignment/escalation; guarding org billing updates to `org_role === "owner" || role === "admin"`).
- [x] **Zod Schemas, Routes & Integration Tests (`src/modules/auth/auth.schemas.ts`, `src/modules/auth/auth.routes.ts`, `src/app.ts`, `tests/auth-rbac.test.ts`)**:
  - Mounted `/api/v1/auth` (`POST /signup`, `POST /login`, `POST /refresh`, `POST /logout`) and `/api/v1/me` (`GET`, `PATCH`) in `src/app.ts`.
  - Added 8 live integration tests against `createApp()` and live Supabase Auth + Postgres with ephemeral cleanup.

### Validation
- Commands run (`web-to-print-api`):
  - `npm run typecheck` -> PASS (0 errors)
  - `npm run lint` -> PASS (0 errors)
  - `npm test` -> PASS (5 test files, 29/29 tests: `tests/auth-rbac.test.ts` 8/8 live Supabase tests, `tests/seed-data.test.ts` 8/8, `tests/migrations-sql.test.ts` 6/6, `tests/contracts-parity.test.ts` 1/1, `tests/health.test.ts` 6/6)
  - `npm run build` -> PASS (0 errors)

### Decisions
- Approved / Documented: Decision 009 recorded in `docs/decisions.md` (stateless per-request Supabase auth client & `admin.createUser({ email_confirm: true })` + `signInWithPassword` in `signupCustomer` for reliable Bearer JWT issuance across web and future mobile clients).

### Known issues / risks
- None for Step 1.3.

### Next exact task
- Begin **Phase 1 — Step 1.4: Frontend Auth Pages & Mobile-First Navigation Shell** (`src/context/auth-context.tsx`, `src/components/layout/navbar.tsx`, `footer.tsx`, `/login`, `/signup`, `/forgot-password`, protected `/dashboard` & `/admin` placeholders in `web-to-print-frontend`).

### Do not redo
- Phase 0 scaffolds, contracts, and Supabase bucket setup
- Phase 1 Step 1.1 migrations (`0001`–`0004`), `migrate.ts`, `verify-rls.ts`, `tests/migrations-sql.test.ts`
- Phase 1 Step 1.2 `seed-data.ts`, `seed.ts`, `tests/seed-data.test.ts`
- Phase 1 Step 1.3 `src/middleware/auth.ts`, `src/modules/auth/*`, `src/types/express.d.ts`, `tests/auth-rbac.test.ts`

---

## Session 2026-12-03 — Phase 1 Step 1.2 (Idempotent Seed Script for 6 Divisions, Products, Templates, Tiers & Gallery)

### PRD scope
- Sections: §04, §05, §06, §07, §14, §15, §FIN
- `artifact.md` step(s): Phase 1 — Step 1.2

### Repository state checked
- Existing implementation: Phase 0 complete; Phase 1 Step 1.1 (`0001`–`0004` migrations, `migrate.ts`, `verify-rls.ts`, `tests/migrations-sql.test.ts`) applied and verified against live Supabase Postgres.

### Completed
- [x] **Canonical Seed Fixtures (`src/scripts/seed-data.ts`)**:
  - `SEED_APP_SETTINGS`: `currency_code: "GBP"`, `vat_rate: 0.20`, `company_name: "Digital Heroes Print House"`.
  - `SEED_DIVISIONS`: all 6 canonical divisions (`labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work`) with exact §FIN DPI/bleed/safe-margin specs.
  - `SEED_PRODUCTS`: 12 strictly SKU-less parameter-driven products (2 per division) with dynamic width/height bounds, allowed orientations, typed `materials` and `finishing_options` JSONB, `pricing_formula_type`, and Xero codes (`xero_account_code`, `xero_tax_type`).
  - `SEED_VOLUME_TIERS`: 5-tier volume discount schedule (`1–24: 0%`, `25–99: 10%`, `100–249: 18%`, `250–999: 28%`, `1000+: 35%`) per product (60 rows total).
  - `SEED_TEMPLATES`: 6 templates (1 per division) with 21 `design_placeholders` featuring explicit fitting bounds (`shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`) constrained inside trim minus safe margins, using `deterministicSeedUuid()`.
  - `SEED_GALLERY_ITEMS`: 12 published gallery showcase items (2 per division) using `deterministicSeedUuid()`.
- [x] **Idempotent Seed Runner & Tests (`src/scripts/seed.ts`, `tests/seed-data.test.ts`)**:
  - Wired `npm run seed` (`tsx src/scripts/seed.ts`) using `getSupabaseAdminClient()` (`service_role`).
  - Provisions demo evaluation accounts (`customer.demo@example.com` with `role='customer'`, `admin.demo@example.com` with `role='admin'`) using `SEED_CUSTOMER_PASSWORD` / `SEED_ADMIN_PASSWORD` env vars (failing fast in `production` if missing; generating a 20-char dev password at runtime via `crypto.randomBytes` when omitted in dev — zero hardcoded passwords in code).
  - Updated `.env.example` and `src/config/env.ts` with optional `SEED_*` placeholders/schema.

### Validation
- Commands run (`web-to-print-api`):
  - `npm run seed` (run 1 & run 2) -> PASS (idempotent on second run with zero duplicates: `app_settings: 3`, `divisions: 6`, `products: 12`, `pricing_tiers: 60`, `product_templates: 6`, `design_placeholders: 21`, `gallery_items: 12`, `customer.demo@example.com` `role='customer'`, `admin.demo@example.com` `role='admin'`).
  - `npm run typecheck` -> PASS (0 errors)
  - `npm run lint` -> PASS (0 errors)
  - `npm test` -> PASS (4 test files, 21/21 tests: `tests/seed-data.test.ts`, `tests/migrations-sql.test.ts`, `tests/contracts-parity.test.ts`, `tests/health.test.ts`)
  - `npm run build` -> PASS (0 errors)

### Decisions
- Approved / Documented: Decisions 007–008 recorded in `docs/decisions.md` (deterministic RFC-4122 v5 UUID seeding for tables without natural unique columns; typed `materials`/`finishing_options` JSONB contract and env-driven demo account seeding).

### Known issues / risks
- Demo accounts were initialized with runtime-generated dev passwords because `SEED_CUSTOMER_PASSWORD` / `SEED_ADMIN_PASSWORD` were not set in `.env`; setting them in `.env` and re-running `npm run seed` updates both accounts deterministically anytime.

### Next exact task
- Begin **Phase 1 — Step 1.3: Backend Authentication, Session & RBAC Middleware** (`src/middleware/auth.ts`, `src/modules/auth/auth.routes.ts`, `tests/auth-rbac.test.ts`) in `web-to-print-api`.

### Do not redo
- Phase 0 scaffolds, contracts, and Supabase bucket setup
- Phase 1 Step 1.1 SQL migrations (`0001`–`0004`), `migrate.ts`, `verify-rls.ts`, and `tests/migrations-sql.test.ts`
- Phase 1 Step 1.2 `seed-data.ts`, `seed.ts`, and `tests/seed-data.test.ts`

---

## Session 2026-12-03 — Phase 1 Step 1.1 (Core Postgres Schema, Migrations & Row-Level Security)

### PRD scope
- Sections: §03, §04, §05, §07, §08, §10, §11, §13, §14, §15
- `artifact.md` step(s): Phase 1 — Step 1.1

### Repository state checked
- Existing implementation: Phase 0 complete (`web-to-print-api` + `web-to-print-frontend` scaffolds, shared contracts in `src/contracts/domain.ts` & `src/types/domain.ts`, fresh Supabase project with 3 private buckets verified). No `supabase/migrations/` existed prior to this session.

### Completed
- [x] **Ordered SQL Migrations (`supabase/migrations/0001`–`0004`)**:
  - `0001_identity_and_accounts.sql`: `public.set_updated_at()`, `profiles`, `organizations`, `organization_members`, indexes, `updated_at` triggers, and `SECURITY DEFINER` `handle_new_user()` trigger on `auth.users` (defaults `role = 'customer'` and auto-provisions personal organization).
  - `0002_catalog_and_pricing.sql`: Strictly SKU-less, parameter-driven `divisions`, `products` (dynamic width/height bounds, `materials`, `finishing_options`, `pricing_formula_type`, `xero_account_code`, `xero_tax_type`), `pricing_tiers`, `product_templates`, `design_placeholders` (fitting constraints), and `gallery_items`.
  - `0003_orders_designs_proofs_production.sql`: `saved_designs`, `orders`, `order_items`, `proof_versions`, `proof_approval_logs`, `production_files`, `payment_events`, `notification_logs`, and `app_settings` using fixed-precision `numeric(12,2)` for all monetary columns and `numeric(5,4)` for `vat_rate` (zero float/real).
  - `0004_rls_policies.sql`: Explicit schema/table `REVOKE`/`GRANT` privileges for `anon`, `authenticated`, and `service_role`, RLS enabled on all 18 tables, `SECURITY DEFINER` helpers (`is_admin()`, `is_org_member()`, `is_org_owner()`), `profiles` role-escalation block, immutable append-only `proof_approval_logs`, zero customer/anon access on `production_files`, `payment_events`, and `notification_logs`, and `storage.objects` policies locking `production-files` strictly to `public.is_admin()`.
- [x] **Migration Runner, Live RLS Verifier & SQL Tests**:
  - `src/scripts/migrate.ts` (`npm run migrate`): deterministic `pg` runner with `public.schema_migrations` SHA-256 checksum verification and per-file transactions.
  - `src/scripts/verify-rls.ts` (`npm run verify:rls`): live per-user JWT isolation verifier across anon, Customer A, Customer B, Admin, and `production-files` storage signed URLs with full cleanup.
  - `tests/migrations-sql.test.ts`: offline Vitest structural & security assertions for `0001`–`0004`.

### Validation
- Commands run (`web-to-print-api`):
  - `npm run migrate` (run 1 & run 2) -> PASS (`0001`–`0004` applied and idempotent on re-run with checksums verified)
  - `npm run verify:rls` -> PASS (anon blocked; Customer A isolated from Customer B's `orders` and `saved_designs`; Customer A blocked from `production_files`, `payment_events`, `production-files` storage signed URLs, and `profiles.role` escalation; Admin reads & signed URLs succeed)
  - `npm run typecheck` -> PASS (0 errors)
  - `npm run lint` -> PASS (0 errors)
  - `npm test` -> PASS (3 test files, 13/13 tests: `tests/health.test.ts`, `tests/contracts-parity.test.ts`, `tests/migrations-sql.test.ts`)
  - `npm run build` -> PASS (0 errors)

### Decisions
- Approved / Documented: Decisions 005–006 recorded in `docs/decisions.md` (extensible `divisions.slug` regex check for §14 new division creation; explicit least-privilege Postgres `GRANT`s in `0004_rls_policies.sql` for direct `pg` migration runs).

### Known issues / risks
- None for Step 1.1.

### Next exact task
- Begin **Phase 1 — Step 1.2: Seed Script for 6 Divisions, Parameter-Driven Products, Templates, Tiers & Gallery** (`src/scripts/seed.ts`) in `web-to-print-api`.

### Do not redo
- Phase 0 scaffolds, contracts, and Supabase bucket setup
- Phase 1 Step 1.1 SQL migrations (`0001`–`0004`), `migrate.ts`, `verify-rls.ts`, and `tests/migrations-sql.test.ts`

---

## Session 2026-12-02 — Phase 0 (Steps 0.1–0.3 Foundation, Design Tokens, Fresh Supabase & Shared Contracts)

### PRD scope
- Sections: §12, §13, §14, §15, §FIN
- `artifact.md` step(s): Phase 0 — Step 0.1, Step 0.2, Step 0.3

### Repository state checked
- Existing implementation: Greenfield audit confirmed `web-to-print-api/` contained only `PRD.MD`, `AGENT.MD`, `BUILD_BLUEPRINT.md`, and `artifact.md`, and `web-to-print-frontend/` was empty.

### Completed
- [x] **Step 0.1 (`web-to-print-api`)**: Express 5 + TypeScript (`strict: true`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `exactOptionalPropertyTypes`), Zod env config (`src/config/env.ts`), Pino logger with redaction (`src/lib/logger.ts`), `GET /api/v1/health`, Stripe raw-body path preservation, centralized error middleware (`src/middleware/error-handler.ts`), Vercel entrypoint (`api/index.ts`), `docs/architecture-decisions.md`, `tests/health.test.ts`, `.env.example`, `.gitignore`.
- [x] **Step 0.2 (`web-to-print-frontend`)**: Next.js 15 App Router + React 19 + Tailwind CSS v3.4 + Framer Motion + Lucide icons, Boutique-Industrial tokens (`src/styles/tokens.css`, `tailwind.config.ts`), `next/font/google` (`Space Grotesk`, `IBM Plex Sans`, `JetBrains Mono`), `MotionProvider`, reusable UI primitives (`Button`, `Badge`, `Card`, `SpecTable`), typed API client (`src/lib/api-client.ts`), and health-connected landing shell (`src/app/page.tsx`).
- [x] **Step 0.3 (Shared Contracts, Supabase Client & Fresh Supabase Verification)**: Identical shared contracts (`web-to-print-api/src/contracts/domain.ts` & `web-to-print-frontend/src/types/domain.ts`) verified by `tests/contracts-parity.test.ts`, backend-only Supabase client (`src/lib/supabase.ts`), local `.env` / `.env.local` configured against a brand-new Supabase project (zero service-role keys in frontend), and all 3 private buckets (`artwork-uploads`, `proofs`, `production-files`) verified (`public=false`).

### Validation
- Commands run (`web-to-print-api`):
  - `npm run typecheck` -> PASS (0 errors)
  - `npm run lint` -> PASS (0 errors)
  - `npm test` -> PASS (2 test files, 7/7 tests: `tests/health.test.ts`, `tests/contracts-parity.test.ts`)
  - `npm run build` -> PASS (0 errors)
  - `npm run verify:supabase -- --ensure-buckets` -> PASS (`[OK] Supabase Auth/Postgres reachable`, all 3 private buckets `artwork-uploads`, `proofs`, `production-files` verified `public=false`)
  - `GET http://127.0.0.1:4000/api/v1/health` -> HTTP 200 `{ status: "ok", version: "v1" }` with CORS header for `http://localhost:3000`
- Commands run (`web-to-print-frontend`):
  - `npm run typecheck` -> PASS (0 errors)
  - `npm run lint` -> PASS (0 errors)
  - `npm run build` -> PASS (0 errors)
  - `GET http://127.0.0.1:3000` -> HTTP 200 SSR verified
- Browser visual check (`375px` / `1440px` via `chrome_devtools` MCP): Not executed because Chrome remote debugging (`DevToolsActivePort`) was unavailable on host; manual/Chrome verification remains recommended in next interactive browser session.

### Decisions
- Approved / Documented: Decisions 001–004 recorded in `docs/decisions.md` and §FIN defaults in `docs/architecture-decisions.md`.
- Pending: None for Phase 0.

### Known issues / risks
- Live Chrome DevTools rendering at `375px` and `1440px` could not be inspected automatically because Chrome remote debugging (`DevToolsActivePort`) was disabled on the host.

### Next exact task
- Begin **Phase 1 — Step 1.1: Core Postgres Schema, Migrations & Row-Level Security (RLS)** in `web-to-print-api`.

### Do not redo
- Backend Express/TS/Vitest/ESLint/Supabase scaffold in `web-to-print-api/`
- Frontend Next.js/Tailwind/tokens/primitives/API-client scaffold in `web-to-print-frontend/`
- Shared domain contracts in `src/contracts/domain.ts` and `src/types/domain.ts`
- Fresh Supabase project & 3 private buckets (`artwork-uploads`, `proofs`, `production-files`)
