# AGENT.MD — Non-Negotiable Engineering Rules

> **Scope**: Applies to every AI coding agent working in **`web-to-print-api`** (Backend) and **`web-to-print-frontend`** (Frontend).
> **Authority**: `web-to-print-api/PRD.MD` is the single source of truth for product requirements (§01–§16 + §FIN). `web-to-print-api/artifact.md` defines the sequential build plan, and `web-to-print-api/BUILD_BLUEPRINT.md` is the companion milestone/feature-tracker (§21–§22) and session-handoff (`§23` `docs/progress-log.md`) document. This file (`AGENT.MD`) defines the strict, enforceable engineering rules.

---

## 1. Global & Shared Rules

### 1.1 Source of Truth & Sequential Execution
- **Read Before Writing**: Before implementing any change, read the relevant sections of `web-to-print-api/PRD.MD`, this `AGENT.MD`, the active step in `web-to-print-api/artifact.md`, and the companion status in `web-to-print-api/BUILD_BLUEPRINT.md` (§22) + `docs/progress-log.md` (if present, per `BUILD_BLUEPRINT.md` §23).
- **Step-by-Step Discipline**: Execute `artifact.md` strictly in dependency order. Implement **only** the deliverables of the current step.
- **Tracker & Handoff Discipline**: Update `web-to-print-api/BUILD_BLUEPRINT.md` §22 (Feature Status Tracker) and append/update `docs/progress-log.md` (per `BUILD_BLUEPRINT.md` §23) **only after** the active step's Verification / Done Gate passes completely.
- **Zero Feature Creep / Zero Shortcuts**: Do NOT add unrequested features (e.g., subscriptions, social feeds, arbitrary AI gimmicks), do NOT skip steps, and do NOT refactor unrelated modules outside the current step's scope.
- **No Speculative Stubs Marked Complete**: Never claim a feature or step is done using hardcoded mock data, skipped assertions, or TODO placeholders where real logic or verification is required by the step.

### 1.2 Workspace & Repository Separation
Two sibling repositories exist under `web-to-print platform/`:
1. **`web-to-print-api/`** — Backend service: Node.js + TypeScript REST/JSON API, Supabase Postgres migrations & RLS policies, server-side print-file & CSV variable-data merge engine, Stripe checkout & idempotent webhooks, email notifications, and Xero-ready export structures.
2. **`web-to-print-frontend/`** — Frontend application: Next.js (App Router) + React + Tailwind CSS storefront, Boutique-Industrial UI, Web-to-Print Designer, Customer Dashboard, and Admin Production Console.

- **Clean Boundary**: The frontend MUST consume backend capabilities through a dedicated, typed REST/JSON API client layer targeting `web-to-print-api`. Never place backend business logic (pricing truth, approval gate checks, print-file generation, CSV merge, admin mutations) inside frontend client code.
- **Shared Contract Parity**: Division identifiers, pipeline states, role names, validation limits, and API payload schemas MUST remain 100% identical between `web-to-print-api` and `web-to-print-frontend`.

### 1.3 TypeScript Strictness & Code Quality
- **Strict TypeScript Mandatory**: Both repositories MUST enable `"strict": true` (and `noUncheckedIndexedAccess`, `noImplicitReturns`, `exactOptionalPropertyTypes` where supported) in `tsconfig.json`.
- **No `any` Escape Hatches**: Using `any`, `@ts-ignore`, or `@ts-expect-error` to silence compiler errors is forbidden. Use `unknown` and narrow with runtime schema validation (e.g., Zod).
- **Clean, Modular, Commented Code (§15)**:
  - Keep functions focused and single-purpose with shallow nesting and early returns.
  - Never duplicate business rules (pricing, discount tiers, state transitions, fitting math); extract shared pure helpers.
  - Add concise JSDoc/TSDoc docstrings on exported services, handlers, types, and complex UI components; write inline comments to explain **why** an invariant or constraint exists, not what the syntax does.

### 1.4 Secrets, Environment & Deployment Constraints (§15)
- **ZERO Committed Secrets**: NEVER commit `.env`, `.env.local`, `.env.production`, API keys, Supabase service-role keys, Stripe secret/webhook keys, JWT secrets, or SMTP/email provider keys. Commit `.env.example` files with placeholder variable names only.
- **New Vercel & New Supabase Accounts Only**:
  - Frontend (and API deployment if hosted on Vercel, or separate Node host) MUST deploy to a **brand-new Vercel account/project** — NEVER a personal or pre-existing account.
  - Backend database, auth, and storage MUST use a **brand-new Supabase project** — NEVER a personal or pre-existing project.
- **HTTPS & Config Hygiene**: Enforce HTTPS in production, configure strict CORS allowlists for `web-to-print-frontend`, and fail fast at startup if required environment variables are missing.

### 1.5 Documented Ambiguity Resolutions (§FIN)
`PRD.MD` (§FIN) explicitly evaluates how ambiguities are identified and resolved. Agents MUST follow these canonical decisions rather than inventing conflicting defaults:
1. **Canonical 6 Divisions (`division_slug`)**:
   - `labels_stickers` — Labels & Stickers
   - `race_event_numbers` — Race & Event Numbers
   - `mtb_boards` — MTB Boards
   - `stamps` — Stamps
   - `trophies` — Trophies
   - `laser_cut_work` — Laser-Cut Work
2. **Canonical 3 Roles**: `public` (Public Visitor), `customer` (Registered Customer), `admin` (Administrator).
3. **Canonical Pipeline States**: `quote` → `order` → `artwork` → `proof` → `production` → `completed`.
4. **VAT Configurability**: VAT rate is configurable via environment/database settings (defaulting to a single explicit configurable decimal rate, e.g., `0.20` for 20% UK/standard VAT or configured business rate) and **snapshotted immutably onto every order** at checkout so future rate changes never mutate historical invoices.
5. **Per-Division Print Specs (Bleed, Safe Margin & DPI)**: Stored in database product/division configuration rather than hardcoded in UI, with these canonical defaults:
   - `labels_stickers`: `300 DPI`, `3 mm` bleed, `2 mm` safe margin
   - `race_event_numbers`: `300 DPI`, `3 mm` bleed, `5 mm` safe margin
   - `mtb_boards`: `300 DPI`, `5 mm` bleed, `8 mm` safe margin
   - `stamps`: `600 DPI`, `0 mm` bleed, `2 mm` safe margin
   - `trophies`: `300 DPI`, `2 mm` bleed, `4 mm` safe margin
   - `laser_cut_work`: `300 DPI`, `2 mm` bleed, `3 mm` safe margin
6. **Payment Gateway**: Stripe (`PaymentIntent` / Checkout Session) + idempotent webhook verification.
7. **Email Notifications**: Abstracted `EmailService` interface (e.g., Resend / Postmark / Nodemailer SMTP adapter) with non-blocking delivery + failure logging.
8. **Xero-Ready Accounting Shape**: Immutable `orders` financial columns (`invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, `xero_sync_status`) and `products`/`order_items` accounting columns (`xero_account_code`, `xero_tax_type`) + deterministic Xero JSON/CSV export endpoint ready for full Xero OAuth2 API activation later (§14).
9. **New Decisions**: Any further ambiguity encountered during implementation MUST be documented in a `DECISIONS.md` (or the decisions section of `artifact.md` when permitted) with context, chosen resolution, and rationale.

---

## 2. Backend Rules (`web-to-print-api`)

### 2.1 Stack & API Architecture
- **Runtime & Language**: Node.js (LTS 20+) with TypeScript (`strict: true`).
- **Database, Auth & Storage**: Supabase Postgres, Supabase Auth, and Supabase Cloud Storage.
- **Client-Agnostic REST/JSON API (§14)**:
  - Expose clean versioned REST/JSON endpoints (`/api/v1/...`) structured so both `web-to-print-frontend` and a **future mobile-app client** can consume the exact same APIs.
  - Authenticate via standard `Authorization: Bearer <jwt>` (with optional cookie transport only as a thin wrapper if needed—never break Bearer-token mobile clients).
  - Separate HTTP transport (routes/controllers), validation (Zod), business logic (services), and persistence (repositories/Supabase queries).

### 2.2 Database & Schema Discipline
- **Migrations Only**: Every table, column, index, constraint, function, and RLS policy MUST live in deterministic, ordered SQL migration files (e.g., `supabase/migrations/0001_*.sql`). Never make undocumented manual schema changes in the Supabase dashboard.
- **Parameter-Driven, SKU-Less Product Model (§04)**:
  - **STRICTLY FORBID** creating one SKU/row per dimension, size, material, or quantity variant.
  - A single `products` record under a `division` MUST model variants dynamically via parameter schemas/rules: continuous or preset dimension ranges (`min_width_mm`, `max_width_mm`, `min_height_mm`, `max_height_mm`), allowed materials, finishes, orientations, print-area geometry (`trim`, `bleed`, `safe_zone`), and per-placeholder fitting rules.
- **RLS + Server-Side Enforcement**:
  - Enable Postgres Row-Level Security (RLS) on every application table.
  - Never rely solely on RLS or solely on route middleware—enforce ownership and roles in **both** backend service/middleware guards and database RLS policies.
  - Never accept `user_id`, `role`, or `customer_id` from request payloads as proof of identity; always derive identity from the verified auth token.
- **Corporate / Multi-Account Extensibility (§14)**:
  - Model an `accounts` / `organizations` entity (or `account_id` + `account_members` table) alongside `users`/`profiles` from day one so single-user retail orders work seamlessly now and corporate multi-buyer accounts require zero schema rewrite later.
- **Xero-Ready Accounting Schema (§05, §14)**:
  - Store integer minor units (e.g., pence/cents) or fixed-precision `numeric(12,2)` consistently across all pricing/ledger columns—**never** use IEEE-754 floats for stored financial totals.
  - Every `orders` record MUST carry immutable financial & Xero fields (`invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, `xero_sync_status`), every `products` and `order_items` record MUST carry `xero_account_code` and `xero_tax_type`, and the backend MUST expose a clean Xero export service/endpoint.

### 2.3 Role & Access Control (§03, §10)
- **Strict 3-Role Boundary**:
  - `public`: Read-only access to active divisions, products, live work gallery, and instant price calculation endpoint. Cannot read/write orders, designs, proofs, users, or files.
  - `customer`: Access restricted strictly to resources owned by their `user_id` / `account_id` (profile, saved designs, own orders, own proof versions/approvals, one-click reorder, own invoice/receipt downloads).
  - `admin`: Full access to user management, product/template management, order & pipeline management, print-ready file & CSV merge downloads, reports/analytics, and completed job archive.
- **Absolute Customer Isolation**:
  - Customers MUST NEVER see, list, or obtain signed URLs for **production print-ready files**, **CSV batch production outputs**, internal production notes, or **any other customer's** orders, proofs, designs, or invoices.
  - Production-output storage buckets MUST be **private** (no public URLs). Signed download URLs for production files may be generated ONLY for authenticated `admin` users AND ONLY after the proof approval gate passes.

### 2.4 Pricing & Checkout Integrity (§05)
- **Server-Authoritative Pricing Engine**:
  - Live unit pricing MUST compute dynamically from product base rules, configured dimensions/area, material/finish modifiers, orientation, and automatic **volume discount tiers** (triggered from defined quantity floors, e.g., `100+`, `250+`, `500+` units).
  - Totals MUST clearly separate subtotal (ex-VAT), automatic discount, VAT amount, and **VAT-inclusive total**.
  - At order creation / checkout, the backend MUST recompute the exact price from persisted product rules and reject or ignore any client-supplied price, discount, or total.
- **Transactional Per-Order Only — NO Subscriptions**:
  - Build a fast, clean **transactional per-order checkout** via Stripe (or equivalent PCI-compliant gateway).
  - **NEVER** implement subscriptions, recurring billing, memberships, or SaaS billing logic.
- **Idempotent Payment Webhooks**:
  - Verify webhook cryptographic signatures (`stripe-signature`) using the raw request body.
  - Persist processed webhook event IDs (e.g., `payment_webhook_events` / `payment_events` unique constraint) and perform state updates transactionally so duplicate Stripe retries are safe no-ops.
- **Payment & Refund State in Revenue & Accounting**:
  - Derive `payment_status` (`unpaid` | `paid` | `failed` | `refunded`) strictly from verified Stripe webhook events (never from client redirects).
  - Analytics revenue totals and Xero accounting exports MUST filter cleanly by `payment_status`—excluding `unpaid` and `failed` orders from recognized revenue and explicitly accounting for `refunded` orders.

### 2.5 Print-File & Variable-Data Engine (§06, §07, §13)
- **100% Server-Side Processing & Serverless Runtime Constraints**:
  - High-resolution production PDF and PNG generation and CSV variable-data merge MUST execute **exclusively on the server** (`web-to-print-api`).
  - **NEVER** offload production PDF/PNG rendering or CSV batch file generation to the customer's browser.
  - Bundle deterministic font files (`.ttf`/`.otf`) inside the API deployment artifact (never rely on OS-installed fonts) and configure serverless function memory and execution timeout limits (e.g., Vercel `maxDuration` and memory allocation) appropriately for batch PDF/PNG rendering.
- **Per-Division Bleed, Resolution & Upload Sanitization**:
  - Enforce configured bleed (`mm`) and target resolution (`DPI`, minimum `300 DPI` for print outputs) per product/division.
  - Validate uploaded finished artwork (`PDF`, `SVG`, `AI`, `PNG`) for MIME type, magic-byte/header integrity, file size limits, dimensions/aspect ratio, and minimum DPI before accepting into artwork/proof stages.
  - **SVG Sanitization**: All uploaded `SVG` files MUST be sanitized server-side—stripping `<script>` tags, inline event handlers (e.g., `onload`, `onclick`), external `href`/`xlink:href` entities/references, and unsafe `<foreignObject>` elements—before storage or rendering.
- **Per-Placeholder Fitting Rules (§04, §07)**:
  - Every dynamic text placeholder in a template or CSV merge MUST enforce configured bounds:
    1. `min_font_size` and `max_font_size`
    2. `shrink_to_fit` (step down font size within `[min_font_size, max_font_size]` until text fits placeholder box)
    3. `horizontal_tracking` (tighten letter-spacing within configured bounds if needed)
  - Text that still exceeds safe bounds after min-font + max-tracking MUST fail validation cleanly rather than silently overflowing outside the printable zone.
- **CSV Variable-Data Merge & Row-Level Error Reporting**:
  - Validate CSV headers against template placeholder keys, verify row count matches ordered quantity (or configured batch rule), sanitize cells against CSV formula injection (`=`, `+`, `-`, `@`), and generate **one production-ready artwork file per valid row** automatically.
  - Enforce **row-level CSV validation & error reporting**: invalid rows MUST be reported with exact row numbers and field-level failure reasons without silently corrupting valid row outputs.
- **Strict File Naming, Order Directory Structure & Checksums (§07)**:
  - Store all generated outputs grouped in order-based directories (`orders/<OrderID>/...`) in private cloud storage.
  - Every output file MUST follow the strict canonical naming convention `{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` (mapping directly to `OrderID_ProductType_Date_Output`, e.g., `orders/ORD-20260315-0042/ORD-20260315-0042_race_event_numbers_20260315_row0001_print.pdf` or `..._proof_v1.png`), with sanitized alphanumeric/hyphen/underscore segments and zero path-traversal risk.
  - Compute and persist `checksum_sha256` on every `production_files` record for output integrity verification and auditability.

### 2.6 Proof Versioning & Approval Gate (§08)
- **Immutable Proof Revisions**:
  - Store proofs sequentially as immutable versions (`v1`, `v2`, `v3`, ...) linked to `order_id`. Never overwrite or delete an approved/historical proof file.
- **Complete Audit Log**:
  - Record an append-only audit entry for every proof lifecycle event (`generated`, `change_requested`, `approved`, `rejected`) capturing: `order_id`, `proof_id`, `version_number`, `actor_user_id`, `actor_role`, `comment/change_notes`, and UTC `created_at` timestamp.
- **Change-Request Loop**:
  - Registered customers may request revisions with notes on a pending proof, keeping the order in proof revision until a new version (`v(n+1)`) is generated and explicitly approved.
- **Post-Approval Edit Invalidation**:
  - If an approved design, configuration, uploaded artwork, or attached CSV variable-data file is modified, any prior proof approval for that order item MUST be invalidated automatically (creating a new pending proof revision `v(n+1)` and resetting `ready_for_production = false`) before production files can be generated or downloaded.
- **HARD Server-Side Approval Gate**:
  - **Print-ready production files MUST remain locked until the customer (or authorized admin on documented customer approval) explicitly approves the active proof version.**
  - Any API endpoint that triggers final print-file generation/export, returns a production download URL, or advances an order into `production` MUST verify `latest_approved_proof_id IS NOT NULL` and `approval_status === 'approved'` on the server. Returning a `403` / `409` on unapproved orders is non-negotiable.

### 2.7 Production Pipeline State Machine (§11)
- **Canonical States**:
  `quote` → `order` → `artwork` → `proof` → `production` → `completed`
- **Validated Transitions Only**:
  - Centralize state transitions in a pure, unit-tested state machine module.
  - Enforce preconditions per transition (e.g., `quote` → `order` requires captured payment; `artwork` → `proof` requires valid design/upload; `proof` → `production` requires approved proof; `production` → `completed` requires generated print output). Reject invalid transitions with `409 Conflict`.
  - Log every stage transition with `actor_user_id`, timestamp, and optional note.
- **Automated Email Notifications (§13)**:
  - Trigger notifications via `EmailService` on: order confirmation, proof ready for review, change request received, proof approved, job moved to production, and order completed.
- **Archive Retention & Revenue Analytics Filtering (§11)**:
  - Completed jobs (`completed`) remain queryable in the archive with immutable specs, approved proof version, and design reference for instant repeat/event reordering.
  - Admin analytics (`GET /api/v1/admin/analytics`) MUST filter revenue metrics cleanly by `payment_status` (excluding `unpaid` and `failed` orders and explicitly accounting for `refunded` orders).

### 2.8 Validation, Error Handling, Logging & Testing (§13, §16)
- **Boundary Validation**: Validate all route params, query strings, JSON bodies, and multipart uploads with `Zod`. Reject unknown/malformed inputs with `400`/`422` and structured field-level details.
- **Safe Error Handling**: Never leak SQL errors, stack traces, or internal file paths in production API responses. Use consistent JSON error payloads (`{ error: { code, message, details? } }`).
- **Structured Logging**: Log requests, pipeline transitions, webhook events, print-engine timings, and errors in structured JSON. Redact `Authorization`, cookies, payment secrets, and PII.
- **Mandatory Automated Tests**:
  - Pricing calculator accuracy (dimensions, materials, quantity) and automatic volume discount tiers.
  - VAT-inclusive calculation accuracy and server-side checkout price enforcement.
  - Hard proof approval gate (blocked before approval, unlocked after approval).
  - Server-side print-file generation, naming convention (`OrderID_ProductType_Date_Output`), and CSV variable-data merge + placeholder fitting rules.
  - Pipeline state machine transition guards.
  - RBAC & customer isolation (customers blocked from admin endpoints, production files, and other customers' resources).

---

## 3. Frontend Rules (`web-to-print-frontend`)

### 3.1 Stack & Architecture
- **Core Stack**: Next.js (App Router) + React + TypeScript (`strict: true`) + Tailwind CSS.
- **Mobile-First Responsive Design**: Design and implement mobile viewports (`375px`) first, progressively enhancing for tablet and desktop (`1280px+`) without horizontal overflow or clipped controls.
- **Typed API Layer**: Route all data fetching and mutations through `src/lib/api/` typed against `web-to-print-api` contracts.
- **Zero Client-Side Secrets**: Never reference `SUPABASE_SERVICE_ROLE_KEY`, Stripe secret keys, or private storage credentials in Next.js client components or `NEXT_PUBLIC_*` variables.

### 3.2 Boutique-Industrial UI/UX Rules (§12)
- **Non-Generic Identity**: Craft a confident, bespoke **Boutique-Industrial** print-house aesthetic — crisp, technical, tactile, and fast, warm enough for makers and small businesses. **NEVER ship a generic SaaS or templated Shopify/print-store clone.**
- **Color & Contrast**:
  - Neutral architectural base (deep charcoal/ink, warm stone/paper neutrals, crisp structural borders).
  - **One single confident accent color** driving every primary Call to Action (CTA) across the storefront and configurator.
- **Typography**:
  - Geometric display/heading font for bold technical hierarchy.
  - High-legibility body font with tabular numerals (`tabular-nums`) engineered for dense product specs, dimensions, and pricing tables on small phone screens.
- **Required Storefront Surfaces**:
  1. **Product Hub**: Equal-weight interactive tiles for all **6 divisions** (`Labels & Stickers`, `Race & Event Numbers`, `MTB Boards`, `Stamps`, `Trophies`, `Laser-Cut Work`) as primary navigation.
  2. **Live Instant-Price Calculator**: Real-time unit price, automatic volume discount feedback, and VAT-inclusive total as users adjust dimensions, materials, orientation, and quantity — no quote-wait forms.
  3. **Live Work Gallery**: Real print photography/examples organized cleanly by product division.
- **Motion & Performance (§12, §13)**:
  - Subtle, purposeful transitions and microinteractions (honoring `prefers-reduced-motion`).
  - Optimize LCP: `next/font`, `next/image` with explicit dimensions, minimal blocking scripts, and fast server/edge rendering for public pages.

### 3.3 Web-to-Print Designer Rules (§06)
- **Hard Print-Area Boundary Constraints**:
  - Render trim line, bleed zone, and safe-zone guides derived directly from the product's backend parameter schema.
  - **Unprintable artwork MUST be impossible to create**: clamp drag, resize, rotation, and paste coordinates strictly inside allowed printable zones; block export/submission if any element violates safe/print bounds.
- **Template-Driven Editing**:
  - Support adding/editing text, selecting allowed fonts & sizes (enforcing per-placeholder `min_font_size`, `max_font_size`, `shrink_to_fit`, and `tracking` visually), picking colors, uploading logos, and repositioning, resizing, or rotating elements.
- **Real-Time Proof Preview**:
  - Display artwork in exact position relative to the product dieline/print area so what the customer approves visually matches what the server print engine renders.
- **Finished Artwork Upload Fallback**:
  - Provide an upload path for finished customer files (`PDF`, `SVG`, `AI`, `PNG`) with clear file-type, size, and resolution/dimension guidance before server verification.
- **Saved Design Hydration & One-Click Reorder**:
  - Approved designs MUST serialize cleanly (versioned JSON spec + asset refs) so customers can reload them into the designer or place a one-click reorder without rebuilding artwork.

### 3.4 Customer vs. Admin Surface Separation (§03, §10, §11)
- **Strict Role & Route Separation**:
  - Keep customer routes (`/dashboard`, `/orders/...`, `/designer/...`) and admin routes (`/admin/...`) strictly separated with authenticated role guards (redirecting unauthorized users cleanly; never rely on hiding links alone).
- **Customer Dashboard — All 6 Required Modules (§10)**:
  Signed-in customers MUST have access to all 6 modules:
  1. **Account & profile status** (manage profile, company/account details, settings)
  2. **Active proofs and their version state** (`v1, v2...`, review proof preview, approve proof, or submit change requests)
  3. **One-click reorder of past jobs** (re-place order from saved approved artwork/specs)
  4. **Order history with current status** (clear customer-facing pipeline status)
  5. **Saved design specifications & configuration** (inspect dimensions/material/specs and reuse saved designs)
  6. **Downloadable invoices / receipts** (VAT-inclusive receipt/invoice PDF or printable view)
  - **HARD PROHIBITION**: The Customer Dashboard MUST NEVER display production print-ready file links, CSV batch output links, internal admin analytics, or any other customer's records.
- **Admin Production Console (`/admin`) (§11)**:
  - **Pipeline Board / Queue**: Manage jobs across `Quote → Order → Artwork → Proof → Production → Completed` with validated stage-advance actions.
  - **Searchable Job Database**: Filter by status, customer, date range, and product division/type.
  - **Ready-for-Production Indicators**: Clear badge/indicator per order showing whether proof approval is complete and production files are unlocked.
  - **Production File & CSV Downloads**: Download high-resolution PDFs/PNGs and per-row CSV merge files (button disabled/locked until proof is approved).
  - **Reports & Analytics**: Totals for orders, revenue (ex-VAT / inc-VAT), and product-family throughput.
  - **Archive**: Filterable completed jobs retained for rapid lookup on repeat and event orders.
  - **Catalog, Templates & Users**: Admin CRUD for parameter-driven products, templates, and customer/admin accounts.

### 3.5 Validation, States, Accessibility & Viewport Verification
- **Form & Input Validation**: Validate all configurator, designer, upload, checkout, and admin forms with schemas matching `web-to-print-api` rules; show actionable inline errors.
- **Async UI States**: Every data fetch and mutation MUST handle loading (skeletons/spinners), empty, success, and recoverable error states explicitly—no silent failures or frozen buttons.
- **Accessibility**: Semantic landmarks, full keyboard operability (including accessible controls for designer element selection/nudging/resizing alongside pointer drag), focus rings, ARIA labels, and WCAG AA contrast.
- **Responsive Verification**: Every UI change MUST be verified at both mobile (`375px`) and desktop (`1280px+`) viewports.

---

## 4. AI Agent Execution & Verification Protocol

Every AI agent working on either repository MUST follow this exact loop for every task:

1. **Orient**: Read the active step in `web-to-print-api/artifact.md`, the referenced sections of `web-to-print-api/PRD.MD`, the companion status in `web-to-print-api/BUILD_BLUEPRINT.md` (§22) and `docs/progress-log.md` (if present, per `BUILD_BLUEPRINT.md` §23), and the applicable sections of this `AGENT.MD`.
2. **Isolate Scope**: Implement **only** what the active step requires. Verify file paths, migrations, API contracts, and UI routes match `artifact.md`.
3. **Verify Real Execution**:
   - **Backend (`web-to-print-api`)**: Run typecheck (`npx tsc --noEmit`), linter, unit/integration tests, migration validation, and build.
   - **Frontend (`web-to-print-frontend`)**: Run typecheck (`npx tsc --noEmit`), linter, component/E2E tests, and production build (`npm run build`).
4. **Never Fake Passing Checks**:
   - NEVER disable TypeScript checks, skip failing tests, loosen assertions, or mock away broken business logic just to achieve green output.
   - NEVER mark a step in `artifact.md`, mark a feature Done in `BUILD_BLUEPRINT.md` §22, or report a task complete unless all checks ran **after** the final edit and passed completely.
5. **Update Tracker & Session Handoff**:
   - **Only after** the active step's Verification / Done Gate passes completely, update `web-to-print-api/BUILD_BLUEPRINT.md` §22 (Feature Status Tracker) with verified evidence and append/update the session handoff log in `docs/progress-log.md` using the `BUILD_BLUEPRINT.md` §23 template.
6. **§16 Sign-Off Gate**: Before final handover/deployment, verify every item in `PRD.MD` §16 Testing Checklist end-to-end against live backend + frontend + Supabase + payment sandbox:
   - Signup & login
   - Product configuration & live pricing
   - Volume-discount calculation
   - Designer print-area constraints
   - Proof versioning & approval gate
   - Print-file & CSV merge output
   - Reorder flow
   - Admin pipeline & file download
   - Responsive on mobile & desktop
   - Error handling & edge cases
