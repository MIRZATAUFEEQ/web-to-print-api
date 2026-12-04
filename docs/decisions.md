# Decisions Log — Digital Heroes Web-to-Print Platform

All locked §FIN resolutions live in [`docs/architecture-decisions.md`](./architecture-decisions.md). This log records additional technical and operational decisions made during phase execution.

---

## Decision 001 — Greenfield Two-Repository Layout & Audit Baseline (2026-12-02)
- **Context:** Audited `web-to-print-api/` and `web-to-print-frontend/` prior to scaffolding. `web-to-print-api/` contained only the four specification documents (`PRD.MD`, `AGENT.MD`, `BUILD_BLUEPRINT.md`, `artifact.md`), and `web-to-print-frontend/` was empty. Neither repository had prior git history, source code, migrations, or `.env` files.
- **Decision:** Proceed cleanly with greenfield initialization in both repositories following `BUILD_BLUEPRINT.md` §3 and `artifact.md` Phase 0.
- **Rationale:** Establishes strict TypeScript boundaries, shared domain contracts, and clean API/UI separation from day one without duplicating modules.

## Decision 002 — Backend TypeScript Module & Strictness Configuration (2026-12-02)
- **Context:** `AGENT.MD` §1.3 mandates `"strict": true`, `noUncheckedIndexedAccess`, `noImplicitReturns`, and `exactOptionalPropertyTypes` where supported. TypeScript 6.0 deprecates `moduleResolution: "Node"` (`node10`) unless `ignoreDeprecations: "6.0"` is specified or `NodeNext` is used.
- **Decision:** Configure `web-to-print-api` with CommonJS output (`module: "CommonJS"`, `moduleResolution: "Node"`, `ignoreDeprecations: "6.0"`) and full strictness (`strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `exactOptionalPropertyTypes`) plus `tsconfig.typecheck.json` covering `src/`, `api/`, and `tests/`.
- **Rationale:** Ensures zero runtime module-interop friction with Express 5, `@vercel/node`, `pdfkit`, and `@resvg/resvg-js` while keeping strict type safety across source, Vercel entrypoint, and Vitest tests.

## Decision 003 — Fail-Fast Environment Validation Strategy (2026-12-02)
- **Context:** `AGENT.MD` §1.4 requires failing fast at startup when required environment variables are missing, while Step 0.1 requires `GET /api/v1/health` and unit tests to pass locally before Step 0.3 live Supabase provisioning.
- **Decision:** `src/config/env.ts` validates server vars (`NODE_ENV`, `PORT`, `ALLOWED_ORIGINS`, `LOG_LEVEL`) on import, fails fast on missing Supabase credentials when `NODE_ENV === "production"`, and enforces `assertSupabaseEnvPresent()` whenever Supabase clients (`src/lib/supabase.ts`) or `verify-supabase.ts` execute.
- **Rationale:** Preserves fail-fast safety in production and on any Supabase call without blocking local Step 0.1 health tests prior to `.env` provisioning.

## Decision 004 — Frontend Tailwind v3 + Boutique-Industrial CSS Tokens (2026-12-02)
- **Context:** `artifact.md` Step 0.2 specifies `src/styles/tokens.css` and `tailwind.config.ts` with exact Boutique-Industrial palette (`#F7F6F2`, `#FFFFFF`, `#E4E2DC`, `#141413`, `#57554F`, `#E84A27` / `#C93B1B`) and Google Fonts (`Space Grotesk`, `IBM Plex Sans`, `JetBrains Mono`).
- **Decision:** Standardize `web-to-print-frontend` on Next.js 15 App Router + Tailwind CSS v3.4 (`tailwind.config.ts` mapped directly to CSS custom properties in `src/styles/tokens.css`) and `MotionConfig reducedMotion="user"`.
- **Rationale:** Guarantees deterministic `tailwind.config.ts` token resolution and clean `prefers-reduced-motion` compliance.

## Decision 005 — Extensible `divisions.slug` Constraint for §14 Scalability (2026-12-03)
- **Context:** `PRD.MD` §04/§FIN locks 6 canonical divisions (`labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work`), while `PRD.MD` §14 and `artifact.md` Step 2.1 require adding new divisions via Admin APIs without schema changes.
- **Decision:** Enforce `slug ~ '^[a-z0-9_]+$'` on `public.divisions` instead of a closed 6-value `CHECK` enum, and populate the 6 canonical slugs via idempotent seed in Step 1.2.
- **Rationale:** Supports future division additions with zero DDL migrations while validating clean snake_case identifiers.

## Decision 006 — Explicit Least-Privilege Postgres Grants in `0004_rls_policies.sql` (2026-12-03)
- **Context:** Running DDL via direct `pg` (`postgres` role) against Supabase Postgres does not invoke Supabase Studio's default-privileges hook, leaving `anon`, `authenticated`, and `service_role` without table DML grants (`permission denied for table organization_members`).
- **Decision:** Explicitly `REVOKE ALL` from `anon`/`authenticated` and grant least-privilege table/schema/function privileges in `0004_rls_policies.sql` (`service_role` ALL on all 18 tables; `anon` SELECT on 7 public catalog/settings tables; `authenticated` grants scoped to RLS policies with zero grants on `payment_events` and immutable `SELECT, INSERT` on `proof_approval_logs`).
- **Rationale:** Makes `npm run migrate` deterministic and self-contained from an empty database while maintaining defense-in-depth alongside RLS.

## Decision 007 — Deterministic RFC-4122 v5 UUID Seeding & Typed Material/Finishing JSONB Shape (2026-12-03)
- **Context:** `product_templates` and `gallery_items` have no natural unique slug column in `0002_catalog_and_pricing.sql`, and `products.materials` / `products.finishing_options` store configurable parameter metadata as JSONB.
- **Decision:** Derive deterministic RFC-4122 v5 UUIDs via SHA-256 (`deterministicSeedUuid()`) in `src/scripts/seed-data.ts` for idempotent template/gallery upserts, and standardize `materials` (`{ key, label, multiplier, rate_per_100cm2, thickness_mm? }`) and `finishing_options` (`{ key, label, unit_add, setup_add }`) across all 12 seeded SKU-less products.
- **Rationale:** Guarantees repeated `npm run seed` runs never duplicate rows and establishes a clean, strongly typed schema for Phase 2 catalog and Phase 3 pricing services.

## Decision 008 — Env-Driven Demo Evaluation Accounts Without Hardcoded Passwords (2026-12-03)
- **Context:** Step 1.2 requires seeded demo evaluation accounts (`customer.demo@example.com` and `admin.demo@example.com`) while `AGENT.MD` §1.4 forbids committing hardcoded secret tokens/passwords in source code.
- **Decision:** Read `SEED_CUSTOMER_PASSWORD` / `SEED_ADMIN_PASSWORD` (and optional email overrides) from `env`; fail fast if omitted in `NODE_ENV === "production"`; in non-production initial creation when omitted, generate a 20-character random password via `crypto.randomBytes` and print it once to stdout, leaving existing passwords untouched on subsequent runs unless explicitly overridden via env.
- **Rationale:** Satisfies zero-hardcoded-secrets compliance while keeping `npm run seed` idempotent and runnable out of the box.

## Decision 009 — Stateless Auth Clients & Immediate Session Signup Flow (2026-12-03)
- **Context:** Step 1.3 requires `POST /api/v1/auth/signup`, `/login`, `/refresh`, `/logout`, and Bearer JWT middleware (`optionalAuth`, `requireAuth`, `requireRole`) compatible with web and future mobile clients, regardless of Supabase project email-confirmation defaults.
- **Decision:**
  1. Introduce `createSupabaseAnonAuthClient()` returning a fresh stateless `persistSession: false, autoRefreshToken: false` client per auth call so concurrent HTTP requests never mutate shared client session state.
  2. In `signupCustomer()`, create the user via `adminClient.auth.admin.createUser({ email_confirm: true })` (never passing `role` in metadata; `handle_new_user()` trigger enforces `'customer'`) and immediately call `signInWithPassword` to return live JWT tokens.
- **Rationale:** Prevents cross-request session leakage under concurrency and guarantees immediate transactional signup sessions on fresh Supabase projects without permitting `role: 'admin'` self-registration.

## Decision 010 — HttpOnly BFF Session Cookies & Backend-Verified Edge Middleware (2026-12-03)
- **Context:** Step 1.4 requires browser reload persistence, automatic session refresh, and route protection on `/dashboard` and `/admin` in `web-to-print-frontend` without exposing `SUPABASE_SERVICE_ROLE_KEY` or storing JWTs in `localStorage`.
- **Decision:**
  1. Store `dh_access_token` and `dh_refresh_token` in `HttpOnly`, `SameSite=Lax`, `Path=/` cookies managed by the Next.js Route Handler `src/app/api/auth/session/route.ts` (`POST`, `GET` with automatic refresh fallback, `DELETE`), with `AuthProvider` reading `/api/auth/session` and scheduling proactive refresh 60s before JWT expiry.
  2. Protect `/dashboard/:path*` and `/admin/:path*` in `src/middleware.ts` by validating cookies against `web-to-print-api` `GET /api/v1/me` (refreshing transparently via `POST /api/v1/auth/refresh` on `401`), redirecting unauthenticated visitors to `/login?next=<path>`, and rewriting non-admin `/admin` requests to `/forbidden` with HTTP `403`.
- **Rationale:** Keeps auth tokens out of `localStorage`, prevents stale client-trusted claims by resolving role from Postgres via `web-to-print-api`, and enforces open-redirect validation via `resolvePostLoginRoute()`.

## Decision 011 — Public Catalog Anon-RLS Reads, Strict SKU-less Schemas & Public/Admin DTO Separation (2026-12-03)
- **Context:** Step 2.1 exposes public catalog/gallery endpoints (`GET /api/v1/divisions`, `/products`, `/products/:slug`, `/gallery`) and admin extensibility endpoints (`POST/PATCH /api/v1/admin/divisions`, `/products`, `POST /api/v1/admin/templates`).
- **Decision:**
  1. Execute public catalog reads via `getSupabaseAnonClient()` so Postgres `*_public_read` RLS policies enforce `is_active = true` / `is_published = true` at the database layer alongside route query filters, and execute admin writes via `getSupabaseAdminClient()` strictly behind `requireAuth` + `requireRole("admin")`.
  2. Enforce `.strict()` Zod schemas on all admin catalog mutations (rejecting unexpected fields such as `sku`), validate merged `[existing + patch]` `[min, default, max]` dimension bounds before Postgres `CHECK` constraints run, and separate public product DTOs (omitting `xero_account_code` / `xero_tax_type`) from `AdminProductView`.
- **Rationale:** Maintains defense-in-depth with Postgres RLS, converts potential partial-update SQL constraint violations into actionable `400 VALIDATION_ERROR` responses, enforces §04 SKU-less parameter validation cleanly, and keeps internal accounting metadata off public endpoints.

## Decision 012 — Dynamic SSR Storefront Routes, Specimen Vector Assets & Non-Error `200` BFF Auth Probe (2026-12-03)
- **Context:** Step 2.2 connects the Next.js storefront (`/`, `/divisions/[slug]`, `/products/[slug]`, `/gallery`) to live catalog APIs (`web-to-print-api`), displays `/images/gallery/*.svg` and `/images/templates/*.svg` paths seeded in `seed-data.ts`, and checks session status on mount via `/api/auth/session`.
- **Decision:**
  1. Mark storefront catalog routes (`export const dynamic = "force-dynamic"`) with `cache: "no-store"` fetches and graceful fallback banners so Admin division/product changes appear immediately without rebuilds and `next build` stays independent of a running backend port.
  2. Author bespoke Boutique-Industrial SVG specimen files (`public/images/gallery/*.svg`, `public/images/templates/*.svg`) matching seeded paths plus `public/favicon.ico`, and configure `images: { dangerouslyAllowSVG: true, contentDispositionType: "inline" }` in `next.config.ts`.
  3. Return HTTP `200 { authenticated: false }` from `GET /api/auth/session` when both `dh_access_token` and `dh_refresh_token` cookies are absent (while clearing invalid/expired cookies and keeping `/api/v1/me` strictly `401`) so unauthenticated storefront browsing produces zero console `401` noise.
- **Rationale:** Ensures §14 catalog updates take effect immediately on reload, keeps SVG specimen assets valid XML with zero broken images, and preserves zero console/network errors for public visitors.

## Decision 013 — Geometric Pricing Formulas (`engraving_plate` & `cut_perimeter_area`) & Integer-Penny Rounding (2026-12-03)
- **Context:** Step 3.1 implements server-authoritative pricing across all 4 `pricing_formula_type` variants (`area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`) using only persisted `products`, `pricing_tiers`, and `app_settings` fields (`base_setup_fee`, `base_unit_rate`, `default_width_mm`, `default_height_mm`, `materials[].multiplier`, `materials[].rate_per_100cm2`, `finishing_options`).
- **Decision:**
  1. Formulate `engraving_plate` as `setup_fee / qty + (base_unit_rate * material_multiplier + (area_mm2 / 10000) * material_rate_per_100cm2 + finishing_unit_add)` (covering mechanical mount/award body + engraved plate area), and `cut_perimeter_area` as `setup_fee / qty + ((2 * (width_mm + height_mm) / 1000) * base_unit_rate * material_multiplier + (area_mm2 / 10000) * material_rate_per_100cm2 + finishing_unit_add)` (cut path length in meters + sheet material area).
  2. Round `unit_price_net` to integer pence (`Math.max(1, Math.round(rawUnitNet * 100))`), then derive `subtotal_net_pence = unit_price_net_pence * quantity`, `discount_amount_pence = Math.round(subtotal_net_pence * discount_percent / 100)`, `net_after_discount_pence`, `vat_amount_pence = Math.round(net_after_discount_pence * vat_rate)`, and `total_gross_pence = net_after_discount_pence + vat_amount_pence`.
- **Rationale:** Ensures monotonically predictable scaling across dimensions/materials/finishing without hardcoded per-SKU prices and preserves exact arithmetic identities (`subtotal_net - discount_amount = net_after_discount` and `net_after_discount + vat_amount = total_gross`) with zero IEEE-754 penny drift.

## Decision 014 — Live 150ms Debounced Server Pricing, Parameter-Derived Presets & Protected Designer Config Handoff (2026-12-03)
- **Context:** Step 3.2 builds `/calculator` and `/products/[slug]` configurators with dynamic size presets, real-time volume tier feedback, mobile sticky totals, and handoff into `/designer` across optional auth login/signup.
- **Decision:**
  1. Compute zero pricing locally on the client: every dimension, substrate, finishing, or quantity change triggers an `AbortController`-guarded `150ms` debounced `POST /api/v1/pricing/calculate` request, mapping `400 PRICING_CONFIGURATION_INVALID` `details` directly onto `width_mm` / `height_mm` / `quantity` field errors.
  2. Derive quick preset dimension chips dynamically from each product's `[min, default, max]` millimeter bounds (`buildSizePresets`) and default `/calculator` to the first ordered division (`divisions[0]`).
  3. Serialize `PendingConfiguratorState` to `sessionStorage` (`dh_pending_config`) and URL parameters (`/designer?productSlug=...&mode=design|upload`), redirecting unauthenticated visitors via `/login?next=<encoded_designer_url>` while guarding `/designer` with `RoleGuard`.
- **Rationale:** Preserves single-source server pricing authority, scales automatically to future admin-created divisions/products without UI code edits, and carries exact user configurations smoothly through authentication.

## Decision 015 — Pure Deterministic Fitting Solver, Server SVG Sanitization & Lazy Native Resvg Loading (2026-12-03)
- **Context:** Step 4.1 implements the shared placeholder fitting engine, rotated bounding-box safe-zone validation, secure artwork upload pipeline, saved designs CRUD, and SVG+PNG proof preview endpoints without polluting unrelated runtime/test processes with native binary teardown crashes on Windows.
- **Decision:**
  1. Keep `fitting.service.ts` and `bounds-validator.ts` completely pure (zero Node-only imports) so the backend and Step 4.2 frontend designer compute identical binary-searched `resolved_font_size_pt` / `resolved_tracking_em` / rotated AABB bounds.
  2. Validate uploaded `.pdf`, `.svg`, `.ai`, and `.png` files by extension, MIME allowlist, 50 MB size cap, and binary magic bytes/IHDR headers; strip `<!DOCTYPE>`/`<!ENTITY>`, processing instructions, `<script>`, `<iframe>`, `<object>`, `<embed>`, `<foreignObject>`, inline `on*` handlers, CSS `@import`/unsafe `url(...)`, and external `href`/`xlink:href` references server-side from SVGs before uploading to private `artwork-uploads/{userId}/{uuid}.{ext}`.
  3. Dynamically `import("@resvg/resvg-js")` inside `renderSvgToPngDataUrl()` only when PNG rasterization runs, preventing native Rust N-API addon loads/teardown crashes (`0xC0000409`) in Vitest worker forks that only exercise Express health, auth, catalog, or pricing routes.
- **Rationale:** Guarantees identical client/server fitting behavior, eliminates SVG/binary upload injection vectors, enforces strict customer storage isolation, and keeps Windows multi-worker Vitest runs stable.

## Decision 016 — Scaled Interactive SVG Print-Zone Workspace & Safe Session Checkout Handoff (2026-12-03)
- **Context:** Step 4.2 delivers `/designer` (`artifact.md` line 404: interactive HTML5/SVG/Canvas workspace scaled accurately in `mm`) while preserving React 19 compatibility, WCAG keyboard accessibility, and strict pixel-for-pixel agreement with the server proof renderer (`designs.service.ts`), prior to Phase 5 `/checkout` route creation.
- **Decision:**
  1. Implement the interactive workspace as a scaled millimetre `<svg>` stage (`DesignerCanvas`) paired with pointer-drag/resize (`touch-none`), 1 mm / 5 mm keyboard arrow nudging, numeric coordinate clamping (`clampElementInsideSafeBounds`), and direct execution of the shared `fitPlaceholderText` solver (`designer-fitting.ts`) rather than adding a heavy external canvas wrapper.
  2. Scale `product_templates` placeholder coordinates proportionally into user-configured `[width_mm, height_mm]` bounds (`buildInitialDocumentFromTemplate`) and clamp every corner (including rotated AABBs) inside `[safe_margin_mm, width_mm - safe_margin_mm]` before rendering or persisting.
  3. Have *"Save & Proceed to Checkout"* save the design to `/api/v1/designs`, write the verified `design_id` + `configuration` into `sessionStorage` (`dh_pending_checkout`), update the browser URL to `/designer?designId=...`, and display a confirmation state rather than routing to an unbuilt Phase 5 `/checkout` URL that would return 404.
- **Rationale:** Achieves crisp resolution-independent `mm` rendering matching the backend SVG proof engine, supports full keyboard + touch mobile operation on `375px` viewports, and avoids broken routes before Step 5.2.

## Decision 017 — Stripe Single-Line VAT-Inclusive Checkout Session, Atomic Event Idempotency & Placeholder Dev Fallback Guard (2026-12-03)
- **Context:** Step 5.1 creates transactional `mode: 'payment'` Stripe Checkout Sessions, verifies raw-body HMAC signatures on `POST /api/v1/webhooks/stripe`, captures Xero-ready ACCREC invoice snapshots, generates initial `v1` `proof_versions`, and delivers notifications via `EmailService` across environments with or without live third-party API keys.
- **Decision:**
  1. Pass one consolidated line item (`quantity: 1`, `unit_amount: Math.round(total_gross * 100)`) to Stripe Checkout Sessions so unit discounts, area/perimeter setup fees, and 20% VAT rounding match `orders.total_gross` to the exact integer penny without Stripe per-unit fractional rounding discrepancy.
  2. Claim `stripe_event_id` by inserting into `payment_events` (unique constraint catching Postgres `23505`) before processing transitions, AND check existing `version_number = 1` proof + `notification_logs` `(order_id, template_key, idempotency_key)` before writing duplicate proofs or emails.
  3. Enforce `503 STRIPE_NOT_CONFIGURED` in `NODE_ENV === "production"` if `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` are missing/placeholders, while allowing local dev/test fallback checkout URL generation (`NODE_ENV !== "production"`) paired with real `stripe.webhooks.constructEvent` cryptographic signature validation.
  4. Strip client-supplied monetary/status keys via Zod `.parse()` in `checkoutOrderSchema` and always persist server-computed pricing & `stage = 'quote'`, `'unpaid'`.
- **Rationale:** Guarantees penny-exact VAT consistency between Stripe Checkout, Postgres `orders`, and Xero `xero_payload`, defeats replay/price-tampering attacks cleanly, and keeps dev/CI verification runnable without committed live Stripe secrets.

## Decision 018 — Server-Verified Confirmation Status, Open-Redirect Guard & Printable VAT Invoice (2026-12-03)
- **Context:** Step 5.2 adds `/checkout`, `/checkout/success`, `/checkout/cancel`, and `/orders/[id]/invoice` while enforcing zero client-side payment state trust (`BUILD_BLUEPRINT.md` §11), safe Stripe redirects, and clean print-ready VAT receipts without exposing `production_files`.
- **Decision:**
  1. Never infer `'paid'` from `/checkout/success` query parameters; query `GET /api/v1/orders/:id/invoice` directly and render `"Awaiting Payment"` (`UNPAID`) with a manual refresh trigger until a verified Stripe webhook transitions Postgres `orders.payment_status = 'paid'` and `stage = 'proof'`.
  2. Validate checkout redirect URLs via `resolveCheckoutRedirect` (permitting `https://*.stripe.com` or same-origin paths only) and set `prefetch={false}` on the `"Review v1 Proof"` `<Link>` (`/orders/[id]/proofs`, built in Step 6.3) so pre-Phase 6 RSC prefetching emits zero `404` console noise.
  3. Generate printable PDF receipts via native browser `window.print()` with `@media print` CSS hiding chrome (`header`, `footer`, `nav`) and supplement with a sanitized client-side JSON receipt Blob download containing zero `production_files`.
- **Rationale:** Maintains strict webhook-authoritative payment integrity, prevents open-redirect vulnerabilities cleanly, and keeps zero console errors during Step 5.2 confirmation flows.

## Decision 019 — Additive Audit Actions (`0005`) & Computed `ready_for_production` Approval Gate (2026-12-03)
- **Context:** Step 6.1 requires recording immutable `proof_approval_logs` entries not only for customer approvals (`approved`) and change requests (`changes_requested`) but also for revision generation and post-approval edit invalidation (`artifact.md` line 476), whereas `0003_orders_designs_proofs_production.sql` constrained `proof_approval_logs.action` to `('approved', 'changes_requested')` and `orders` intentionally omitted a mutable `ready_for_production` column.
- **Decision:**
  1. Added ordered migration `0005_proof_audit_actions.sql` expanding `proof_approval_logs_action_check` to `('approved', 'changes_requested', 'generated', 'invalidated')` plus lookup indexes (`idx_proof_approval_logs_proof_version_id`, `idx_order_items_saved_design_id`).
  2. Computed `ready_for_production` dynamically in `getOrderApprovalGateStatus` / `assertProofApproved` (`src/modules/production/approval-gate.ts`) strictly from live persistence: `orders.payment_status === 'paid'` AND every order item's **latest** (`max(version_number)`) `proof_versions` row has `status === 'approved'` AND a matching `'approved'` `proof_approval_logs` record (`409 PROOF_NOT_APPROVED` otherwise).
  3. Triggered automatic post-approval invalidation synchronously from `updateSavedDesign` (`PATCH /api/v1/designs/:id`) when printable specs/artwork change on a linked paid non-completed order item, alongside `invalidateOrderItemProofOnEdit` for direct item/CSV edits in Step 6.2.
- **Rationale:** Prevents denormalized boolean drift, guarantees stale `v1` approvals can never unlock after `v2` or design/CSV edits exist, and preserves an unbroken, append-only SQL audit log across the full proof lifecycle.

## Decision 020 — Bundled TTF Assets, Print-Engine Bounds & Strict CSV Batch Rejection (2026-12-03)
- **Context:** Step 6.2 executes high-resolution PDF/PNG rendering and CSV variable-data batch merging 100% server-side across serverless environments (`vercel.json`), requires exact pixel resolution (`300`/`600 DPI`) + bleed without OS font dependencies, and enforces non-silently-corrupted row-level CSV validation.
- **Decision:**
  1. Ship Apache/OFL static/variable `.ttf` font files (`SpaceGrotesk.ttf`, `Inter.ttf`, `JetBrainsMono.ttf`) inside `assets/fonts/` (`vercel.json` `includeFiles: "assets/fonts/**"`, `maxDuration: 60`, `memory: 1024`) and disable system font discovery (`loadSystemFonts: false`) in `@resvg/resvg-js` alongside explicit `doc.registerFont` registration in `pdfkit`.
  2. Use `archiver`'s exported `ZipArchive` class (`archiver` v7+ removed default-function factory exports) to bundle per-row PDF and PNG files (`_row0001_print.pdf`..) into `{OrderID}_{division_slug}_{YYYYMMDD}_batch.zip` and upload into private `production-files` in bounded batches of `6` concurrent transfers.
  3. Neutralize leading OWASP CSV formula prefixes (`=`, `+`, `-`, `@`, tab, CR) by prepending a single quote (`'`) prior to persistence/rendering (`sanitizeCsvCell`), and reject CSV uploads containing missing required fields or `TEXT_OVERFLOW` rows with `422 CSV_VALIDATION_FAILED` reporting exact 1-based row numbers (unless `skip_invalid_rows=true` is explicitly requested to isolate only valid rows).
  4. Persist sanitized CSV payloads under `${order.customer_id}/csv/...` inside `artwork-uploads` so `0004_rls_policies.sql` folder ownership rules stay valid while linking immutable `csv_upload_path` and `csv_preview_rows` onto the newly generated pending proof revision snapshot.
- **Rationale:** Eliminates OS font drift on Vercel/Linux serverless containers, keeps batch upload latencies well inside serverless duration caps, avoids silent corruption of invalid variable-data rows, and satisfies both `0004` storage RLS and PRD §07 naming/integrity rules.

## Decision 021 — Client Division Capability Lookup & Designer Proof-Revision Round-Trip (2026-12-03)
- **Context:** Step 6.3 renders `/orders/[id]/proofs` with conditional CSV variable-data upload/template download per division and supports *"Edit & Submit v(n+1)"* reopening `/designer` cleanly without duplicating proof revisions on backend `PATCH /api/v1/designs/:id`.
- **Decision:**
  1. Resolve `supports_csv_merge` and `variable_text` placeholder keys on `/orders/[id]/proofs` by combining `proofsApi.getOrderProofs` with public `catalogApi.listDivisions` / `catalogApi.getProductBySlug`, keeping zero backend API contract changes necessary while dynamically generating accurate RFC 4180 sample `.csv` templates per product.
  2. When `/designer` is opened with `?designId=...&orderId=...&itemId=...`, preserve `orderId` and `itemId` across `router.replace` updates and display a contextual `"Submit Revised Proof & Return"` CTA: if editing an already-linked `saved_design_id`, rely solely on `designerApi.updateDesign` (which triggers automatic backend `invalidateProofsForUpdatedDesign` creating `v(n+1)`); only call `proofsApi.createRevision` explicitly when an order item previously had no `saved_design_id`.
- **Rationale:** Prevents double-creating proof revisions (`v2` + `v3`) from a single designer save while giving customers a seamless 1-click return path from design edits straight back to the approval gate.

## Decision 022 — Shared Reorder Repricing, Snapshot Artwork Precedence & Multi-Line Xero Invoices (2026-12-03)
- **Context:** Step 7.1 implements `GET /api/v1/customer/dashboard`, `GET /api/v1/customer/orders*`, and One-Click Reorder (`POST /api/v1/orders/:id/reorder`) requiring fresh authoritative server pricing (even when product pricing rules, tier discounts, or `app_settings.vat_rate` change after the source order) and optional single-item quantity tweaks for repeat event jobs without duplicating checkout or Xero logic.
- **Decision:**
  1. Export shared helpers (`generateOrderDocumentNumbers`, `assertCustomerOrderAccess`, `createStripeCheckoutSession`, and `buildMultiLineXeroSalesInvoicePayload`) from `orders.service.ts` / `xero-payload.ts` so initial checkout and one-click reorder execute identical Stripe `mode: 'payment'` and Xero ACCREC integer-penny math.
  2. When cloning source `order_items` in `reorderOrder`, prefer each order item's frozen configuration snapshot (`design_json`, `uploaded_artwork_path`) before falling back to `saved_designs` metadata, strip historic financial totals, recalculate authoritative pricing via `calculateProductPricing`, set `has_csv_variable_data: false` (since new repeat events provide fresh rosters via Step 6.2/6.3), link `reordered_from_order_id`, and allow an optional validated `quantity` override on single-item reorders.
  3. On Windows Node 24+ integration test runs against remote Supabase HTTPS endpoints, running Vitest sequentially with `--no-file-parallelism` and `NODE_OPTIONS="--no-network-family-autoselection --dns-result-order=ipv4first"` prevents local Happy Eyeballs IPv6 TLS stalls and concurrent worker saturation.
- **Rationale:** Guarantees repeat orders reproduce past job artwork even if `saved_designs` rows are modified or deleted later, prevents stale historical prices from leaking onto reorders, keeps `production_files` completely invisible across all customer APIs, and ensures zero code duplication between checkout and reorder.

