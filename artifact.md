# Web-to-Print Platform — Sequential Development Roadmap (`artifact.md`)

> **Source of Truth:** [`PRD.MD`](./PRD.MD) (§01–§16 + §FIN) · **Engineering Rules:** [`AGENT.MD`](./AGENT.MD) · **Companion Tracker & Handoff:** [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) (§21–§23)  
> **Workspace Layout:**
> - **Backend Repo:** `web-to-print-api` (Node.js + TypeScript + Server APIs + Supabase Postgres/Auth/Storage + Print/CSV Engine + Stripe + Xero-ready Export)
> - **Frontend Repo:** `web-to-print-frontend` (Next.js App Router + React + TypeScript + Tailwind CSS — Boutique-Industrial Storefront, Designer, Customer & Admin Dashboards)

---

## How to Use This Roadmap

Execute this roadmap **strictly in order**, one numbered step at a time. Before asking an AI coding assistant to implement any step:
1. Ensure every listed **Prerequisite** step has passed its **Verification / Done Gate**.
2. Instruct the AI assistant to read `PRD.MD`, `AGENT.MD`, [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) (§21 milestones & §22 feature status tracker), `docs/progress-log.md` (if present, per `BUILD_BLUEPRINT.md` §23), and **only the active step** in `artifact.md`.
3. Enforce the **Do NOT Touch Yet** boundary in each step to prevent scope creep, premature UI coupling, or broken contracts.
4. When a step has **Target Repo: Both**, always implement and verify **Backend (`web-to-print-api`) first**, then **Frontend (`web-to-print-frontend`)**.
5. **Only after** the active step's **Verification / Done Gate** passes completely, update [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) §22 (Feature Status Tracker) and append/update a session handoff entry in `docs/progress-log.md` using the [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) §23 template.

---

## 1. Dependency Overview Diagram & Phase Matrix

```mermaid
flowchart TD
    P0["Phase 0: Foundation & Shared Contracts"] --> P1["Phase 1: DB Schema, RLS, Seed & Auth"]
    P1 --> P2["Phase 2: SKU-less Catalog, Storefront & Gallery"]
    P2 --> P3["Phase 3: Live Pricing Engine & Configurator"]
    P3 --> P4["Phase 4: Web-to-Print Designer & Artwork Upload"]
    P4 --> P5["Phase 5: Transactional Checkout, Stripe & Xero Records"]
    P5 --> P6["Phase 6: Proof Versioning, Approval Gate & Print/CSV Engine"]
    P6 --> P7["Phase 7: Customer Dashboard & One-Click Reorder"]
    P6 --> P8["Phase 8: Admin Production Console, Analytics & Archive"]
    P7 --> P9["Phase 9: E2E Verification, Security Audit & Fresh Deployment"]
    P8 --> P9
```

| Phase | Title | Target Repo(s) | Prerequisites | Primary PRD Coverage |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | Foundation, Tooling & PRD Ambiguity Resolutions | Both (Backend → Frontend) | None | §12, §13, §14, §15, §FIN |
| **Phase 1** | Database Schema, Migrations, Seed, Auth & RBAC | Both (Backend → Frontend) | Phase 0 | §01, §03, §04, §09, §13, §14 |
| **Phase 2** | Parameter-Driven Catalog, Storefront & Live Gallery | Both (Backend → Frontend) | Phase 1 | §01, §02, §04, §12, §14 |
| **Phase 3** | Live Pricing Engine, Volume Discounts & Configurator | Both (Backend → Frontend) | Phase 2 | §02, §04, §05, §12 |
| **Phase 4** | In-Browser Web-to-Print Designer & Artwork Upload | Both (Backend → Frontend) | Phase 3 | §02, §04, §06, §07 |
| **Phase 5** | Transactional Checkout, Stripe Webhooks & Xero-Ready Capture | Both (Backend → Frontend) | Phase 4 | §05, §13, §14 |
| **Phase 6** | Proof Versioning, Approval Gate & Print-File / CSV Engine | Both (Backend → Frontend) | Phase 5 | §07, §08, §13 |
| **Phase 7** | Customer Dashboard (6 Modules) & One-Click Reorder | Both (Backend → Frontend) | Phase 6 | §03, §09, §10 |
| **Phase 8** | Admin Production Pipeline, Downloads, Analytics & Archive | Both (Backend → Frontend) | Phase 6 | §03, §11, §14 |
| **Phase 9** | §16 Testing, Hardening & Fresh Vercel/Supabase Deployment | Both | Phase 7 & Phase 8 | §13, §15, §16 |

> **Milestone Cross-Reference:** Phases 0–9 align directly with [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) §21 Milestones (`M0`–`M10`): Phase 0–1 → `M0–M1`, Phase 2 → `M2`, Phase 3 → `M3`, Phase 4 → `M4`, Phase 5 → `M5`, Phase 6 → `M6 & M7`, Phase 7 → `M8`, Phase 8 → `M9`, Phase 9 → `M10`. Track per-feature completion in `BUILD_BLUEPRINT.md` §22 and session handoffs in `docs/progress-log.md` (`BUILD_BLUEPRINT.md` §23).

---

## 2. Resolved PRD Ambiguities & Architectural Decisions (§FIN)

Per PRD §FIN (*"Where it is silent, make a reasonable decision, document it, and be ready to defend it"*), all steps in this roadmap build against the following locked specifications:

1. **Six Print Divisions (`division_slug`) & Default Print-File Specs:**
   All print outputs run 100% server-side and enforce division-specific bleed, safe margin, and DPI:
   | Division | `division_slug` | Default DPI | Bleed (mm) | Safe Margin (mm) | Output Formats | CSV Variable-Data Merge |
   | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
   | Labels & Stickers | `labels_stickers` | 300 DPI | 3 mm | 2 mm | High-res PDF + PNG | Optional |
   | Race & Event Numbers | `race_event_numbers` | 300 DPI | 3 mm | 5 mm (pin/eyelet zone) | High-res PDF + PNG (per row) | **Primary** |
   | MTB Boards | `mtb_boards` | 300 DPI | 5 mm | 8 mm (cable-tie holes) | High-res PDF + PNG (per row) | **Primary** |
   | Stamps | `stamps` | 600 DPI | 0 mm | 2 mm | Monochrome/high-res PDF + PNG | Optional |
   | Trophies | `trophies` | 300 DPI | 2 mm | 4 mm | High-res PDF + PNG | Supported (names/classes) |
   | Laser-Cut Work | `laser_cut_work` | 300 DPI | 2 mm | 3 mm (kerf safety) | Vector-path PDF + PNG preview | Optional |

2. **Parameter-Driven SKU-less Catalog Model:**
   No `product_variants` table with one SKU per size. Each `products` row defines `min_width_mm`, `max_width_mm`, `min_height_mm`, `max_height_mm`, allowed `materials` (JSONB/table with base rate & multiplier), `orientations` (`portrait`, `landscape`, `square`, `custom`), `finishing_options`, and `pricing_formula_type` (`area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`).

3. **Per-Placeholder Fitting Rules (Shared Frontend Preview & Server Print Engine):**
   Every `design_placeholders` record stores: `x_mm`, `y_mm`, `width_mm`, `height_mm`, `rotation_deg`, `shrink_to_fit` (boolean), `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`, `align`, `font_family`. A deterministic TypeScript layout solver calculates the exact font size (stepping down from `max_font_size_pt` to `min_font_size_pt`) and horizontal tracking (`0` down to `tracking_min_em`) before flagging overflow. Both the browser designer preview and the server PDF/PNG generator execute the exact same algorithm.

4. **Pricing, Volume Discounts & VAT Rules:**
   - **Currency & VAT:** Driven by `app_settings` (`currency_code = 'GBP'`, `vat_rate = 0.20`, configurable by Admin without redeploy). All customer-facing prices show **VAT-inclusive totals at a glance** alongside unit price, automatic volume discount savings, and net/VAT breakdown on receipts and Xero exports.
   - **Volume Discounts:** Stored in `pricing_tiers` per product/division (e.g., `1–24: 0%`, `25–99: 10%`, `100–249: 18%`, `250–999: 28%`, `1000+: 35%`), applied automatically whenever quantity crosses the floor.
   - **Transactional Only:** Zero subscriptions, zero recurring billing tables or Stripe Prices of type `recurring`.

5. **Server-Side Print-File & Variable-Data Pipeline:**
   - Implemented in Node.js using `@resvg/resvg-js` (SVG → exact 300/600 DPI PNG with embedded TTF/OTF fonts via `@fontsource` / bundled `.ttf` assets), `pdfkit` + `svg-to-pdfkit` (or `pdf-lib` with vector text/paths and bleed/crop marks), `csv-parse` (RFC 4180 CSV parsing), and `archiver` (ZIP bundle for multi-row CSV jobs). No headless browser dependency required in production serverless/container environments; bundle `.ttf`/`.otf` font files cleanly and configure Vercel function `maxDuration` / memory limits for batch CSV rendering.
   - **Naming & Directory Convention (PRD §07):** Every generated file is written under an order-based directory in the private `production-files` bucket:
     `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`
     Example: `orders/ORD-20260315-0042/ORD-20260315-0042_race_event_numbers_20260315_row0001_print.pdf`.

6. **Payment Gateway & Webhook Idempotency:**
   - Stripe Checkout Sessions / PaymentIntents (`mode: 'payment'`) with `idempotencyKey` per checkout attempt.
   - `payment_events` table logs `stripe_event_id` with a `UNIQUE` constraint so duplicate webhook deliveries are safely ignored (`200 OK` no-op).

7. **Email Provider Abstraction:**
   - `EmailService` interface (`sendOrderConfirmed`, `sendProofReady`, `sendChangeRequested`, `sendProofApproved`, `sendStatusChanged`, `sendOrderCompleted`).
   - Production adapter: Resend HTTP API (`RESEND_API_KEY`). Local/test adapter: `ConsoleAndDbEmailAdapter` writing every rendered email into `notification_logs` so automated tests and reviewers can inspect notifications without external SMTP failure.

8. **Xero-Ready Export & API Switch-On Path (§05 & §14):**
   - Each confirmed order generates and persists a structured `xero_payload` JSONB record matching Xero Sales Invoice fields (`ContactName`, `EmailAddress`, `InvoiceNumber`, `InvoiceDate`, `LineItems[{Description, Quantity, UnitAmountNet, AccountCode, TaxType, TaxAmount}]`, `Total`, `Currency`).
   - Admin can export Xero CSV/JSON batches immediately (`GET /api/v1/admin/export/xero`); `XeroSyncAdapter` interface allows dropping in OAuth2 Xero API sync later with zero DB changes.

9. **Storage Bucket Security Boundaries:**
   - `artwork-uploads` (private): Customer raw uploads (`PDF`, `SVG`, `AI`, `PNG`). Accessible only to owning customer/org and admins via short-lived signed URLs.
   - `proofs` (private): Versioned `v1, v2...` watermarked/screen-resolution proofs. Accessible to owning customer/org and admins via signed URLs.
   - `production-files` (private, **ADMIN-ONLY**): High-res 300/600 DPI print PDFs/PNGs and CSV merge ZIPs. **Never** returned to customer endpoints or customer signed URLs; unlocked strictly after proof approval.

10. **Deployment Constraints (§15):**
    - Brand-new Vercel account (deploying `web-to-print-frontend` and `web-to-print-api`) and brand-new Supabase project (Postgres + Auth + Storage). All secrets live solely in Vercel/local `.env` (gitignored), with `.env.example` committed.

---

## Phase 0 — Foundation, Repo Scaffolding & Shared Contracts

### Step 0.1 — Initialize Backend Repository (`web-to-print-api`)
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** None (read `PRD.MD` and `AGENT.MD` first)
- **Exact Scope & Deliverables:**
  - Initialize Node.js + TypeScript project (`package.json`, `tsconfig.json` with `"strict": true`, `eslint`, `vitest`).
  - Install core backend dependencies: `express`, `cors`, `helmet`, `zod`, `@supabase/supabase-js`, `dotenv`, `pino` (structured logger).
  - Create folder structure:
    - `src/config/env.ts` (Zod-validated environment config)
    - `src/app.ts` (Express app with health check `GET /api/v1/health`, JSON body parsing, raw-body exception path for Stripe webhooks, centralized error handler)
    - `src/server.ts` (local Node listener) & `api/index.ts` (Vercel serverless export)
    - `src/contracts/` (domain types & enums)
    - `docs/architecture-decisions.md` (documenting §FIN resolutions)
    - `.gitignore`, `.env.example`
- **AI Implementation Prompt / Checklist:**
  - **Build:** TypeScript strict Express API skeleton, Zod env validator, `/api/v1/health` returning `{ status: "ok", version: "v1" }`, structured error middleware, and `docs/architecture-decisions.md`.
  - **Do NOT touch yet:** Do not create Supabase tables, auth routes, pricing logic, Stripe checkout, or print-file rendering yet. Do not edit `AGENT.MD` or `PRD.MD`.
- **Verification / Done Gate:**
  - `npm run typecheck`, `npm run lint`, and `npm test` (health endpoint test) pass with 0 errors.
  - `GET /api/v1/health` responds `200 OK` locally.

---

### Step 0.2 — Initialize Frontend Repository (`web-to-print-frontend`) & Design System Tokens
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 0.1
- **Exact Scope & Deliverables:**
  - Initialize Next.js (App Router, TypeScript, Tailwind CSS) in `web-to-print-frontend`.
  - Configure Boutique-Industrial design system (`src/styles/tokens.css`, `tailwind.config.ts`):
    - Neutral industrial base (`#F7F6F2` warm bone canvas, `#FFFFFF` card surface, `#E4E2DC` hairline borders, `#141413` charcoal ink, `#57554F` muted spec text).
    - Single confident accent CTA (`#E84A27` safety vermilion + `#C93B1B` hover).
    - Google Fonts via `next/font`: Geometric heading font (`Space Grotesk`), dense-spec readable body (`IBM Plex Sans`), tabular numeric/spec font (`JetBrains Mono`).
  - Install `framer-motion` (or lightweight motion primitives) and `lucide-react`.
  - Create typed API client shell (`src/lib/api-client.ts`) pointing to `NEXT_PUBLIC_API_BASE_URL` with clean error normalization.
  - Create placeholder root layout (`src/app/layout.tsx`) and minimal health-connected landing shell (`src/app/page.tsx`) + `.env.example`, `.gitignore`.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Next.js App Router scaffold, Tailwind Boutique-Industrial theme tokens, font loading, reusable primitive UI components (`Button`, `Badge`, `SpecTable`, `Card`), and `api-client.ts`.
  - **Do NOT touch yet:** Do not build product catalog pages, configurator, designer canvas, checkout, or dashboards yet. Do not import Supabase service keys into frontend.
- **Verification / Done Gate:**
  - `npm run build`, `npm run lint`, and `npm run typecheck` pass in `web-to-print-frontend`.
  - App renders cleanly at `375px` mobile and `1440px` desktop widths with zero console errors.

---

### Step 0.3 — Fresh Supabase Project & Shared Domain Contracts
- **Target Repo:** Both — Backend (`web-to-print-api`) first, then Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 0.1, Step 0.2
- **Exact Scope & Deliverables:**
  - Create a **brand-new Supabase project** (separate from any personal/existing project per §15) and configure local `.env` in both repos (never committed).
  - Create 3 private Supabase Storage buckets: `artwork-uploads`, `proofs`, `production-files`.
  - Define identical TypeScript shared contract files (`src/contracts/domain.ts` in `web-to-print-api` and mirrored `src/types/domain.ts` in `web-to-print-frontend`) covering:
    - `UserRole`: `'public' | 'customer' | 'admin'`
    - `DivisionSlug`: `'labels_stickers' | 'race_event_numbers' | 'mtb_boards' | 'stamps' | 'trophies' | 'laser_cut_work'`
    - `OrderStage`: `'quote' | 'order' | 'artwork' | 'proof' | 'production' | 'completed'`
    - `ProofStatus`: `'pending_review' | 'changes_requested' | 'approved' | 'superseded'`
    - `PlaceholderRule`, `PricingRequest`, `PricingBreakdown`, `DesignerDocument`.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Supabase client initialization (`src/lib/supabase.ts` with `anon` and `service_role` clients in backend only), Storage bucket verification script, and shared domain contracts.
  - **Do NOT touch yet:** Do not write business logic or routes beyond verifying Supabase connectivity.
- **Verification / Done Gate:**
  - Backend connectivity check script confirms Postgres + Storage bucket presence (`artwork-uploads`, `proofs`, `production-files`).
  - Both repos pass `npm run typecheck` with identical contract types.

---

## Phase 1 — Database Schema, Seed Data, Authentication & RBAC

### Step 1.1 — Core Postgres Schema, Migrations & Row-Level Security (RLS)
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 0.3
- **Exact Scope & Deliverables:**
  - Create SQL migrations under `supabase/migrations/` (runnable via Supabase CLI or migration runner):
    1. `0001_identity_and_accounts.sql`:
       - `profiles` (`id` PK FK `auth.users`, `email`, `full_name`, `phone`, `role` CHECK `('customer','admin')`, `created_at`, `updated_at`)
       - `organizations` (`id`, `name`, `billing_email`, `tax_number`, `xero_contact_id`, `is_corporate`, `created_at`) — supports future multi-account corporate ordering (§14)
       - `organization_members` (`id`, `organization_id`, `user_id`, `org_role` `'owner'|'buyer'|'viewer'`)
       - Trigger on `auth.users` insert to auto-create `profiles` (always `'customer'` by default; `'admin'` only via privileged seed/admin tool) + personal `organizations` row.
    2. `0002_catalog_and_pricing.sql`:
       - `divisions` (`id`, `slug` UNIQUE, `name`, `tagline`, `description`, `default_dpi`, `default_bleed_mm`, `default_safe_margin_mm`, `supports_csv_merge`, `sort_order`, `is_active`)
       - `products` (`id`, `division_id`, `slug` UNIQUE, `name`, `summary`, `pricing_formula_type`, `min_width_mm`, `max_width_mm`, `min_height_mm`, `max_height_mm`, `default_width_mm`, `default_height_mm`, `allowed_orientations` JSONB, `materials` JSONB, `finishing_options` JSONB, `base_setup_fee` `numeric(12,2)`, `base_unit_rate` `numeric(12,2)`, `xero_account_code`, `xero_tax_type`, `is_active`, `created_at`) — **strictly SKU-less, parameter-driven**
       - `pricing_tiers` (`id`, `product_id`, `min_qty`, `max_qty`, `discount_percent` `numeric(5,2)`)
       - `product_templates` (`id`, `product_id`, `name`, `preview_image_url`, `canvas_config` JSONB, `is_active`)
       - `design_placeholders` (`id`, `template_id`, `key`, `label`, `field_type` `'text'|'logo'|'variable_text'`, `x_mm`, `y_mm`, `width_mm`, `height_mm`, `rotation_deg`, `shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`, `default_font`, `default_color`, `required`)
       - `gallery_items` (`id`, `division_id`, `title`, `spec_caption`, `image_url`, `sort_order`, `is_published`)
    3. `0003_orders_designs_proofs_production.sql` (all monetary columns stored as `numeric(12,2)` — **never `float`/`real`**):
       - `saved_designs` (`id`, `customer_id`, `organization_id`, `product_id`, `template_id`, `name`, `configuration` JSONB, `design_json` JSONB, `uploaded_artwork_path`, `preview_image_path`, `created_at`, `updated_at`)
       - `orders` (`id`, `order_number` UNIQUE e.g. `ORD-20260315-0001`, `invoice_number` UNIQUE e.g. `INV-20260315-0001`, `customer_id`, `organization_id`, `stage` CHECK `('quote','order','artwork','proof','production','completed')`, `payment_status` `'unpaid'|'paid'|'failed'|'refunded'`, `stripe_session_id`, `stripe_payment_intent_id`, `currency`, `subtotal_net` `numeric(12,2)`, `discount_total` `numeric(12,2)`, `vat_rate` `numeric(5,4)`, `vat_amount` `numeric(12,2)`, `total_gross` `numeric(12,2)`, `xero_payload` JSONB, `xero_sync_status` `'pending'|'exported'|'synced'`, `reordered_from_order_id`, `is_archived`, `created_at`, `updated_at`)
       - `order_items` (`id`, `order_id`, `product_id`, `saved_design_id`, `division_slug`, `product_name`, `configuration` JSONB, `quantity`, `unit_price_net` `numeric(12,2)`, `discount_percent` `numeric(5,2)`, `line_total_net` `numeric(12,2)`, `line_vat` `numeric(12,2)`, `line_total_gross` `numeric(12,2)`, `xero_account_code`, `xero_tax_type`, `has_csv_variable_data`, `csv_upload_path`, `csv_row_count`)
       - `proof_versions` (`id`, `order_id`, `order_item_id`, `version_number` INT, `status`, `proof_file_path`, `source_snapshot` JSONB, `customer_comment`, `created_by`, `created_at`, UNIQUE `(order_item_id, version_number)`)
       - `proof_approval_logs` (`id`, `proof_version_id`, `order_id`, `action` `'approved'|'changes_requested'`, `actor_user_id`, `actor_email`, `comment`, `acted_at`) — immutable append-only log
       - `production_files` (`id`, `order_id`, `order_item_id`, `proof_version_id`, `file_type` `'pdf'|'png'|'csv_batch_zip'`, `storage_path`, `file_name`, `checksum_sha256`, `dpi`, `bleed_mm`, `row_index`, `generated_at`)
       - `payment_events` (`id`, `stripe_event_id` UNIQUE, `event_type`, `order_id`, `payload` JSONB, `processed_at`)
       - `notification_logs` (`id`, `order_id`, `recipient_email`, `template_key`, `subject`, `status`, `provider_message_id`, `payload` JSONB, `created_at`)
       - `app_settings` (`key` PK, `value` JSONB, `updated_at`)
    4. `0004_rls_policies.sql`:
       - Enable RLS on all tables.
       - Customers can ONLY read/write their own `profiles`, `saved_designs`, `orders`, `order_items`, `proof_versions`, `proof_approval_logs` (insert on review).
       - Customers have **ZERO SELECT access** on `production_files`, `payment_events`, or other customers' data.
       - Public visitors can read active `divisions`, `products`, `pricing_tiers`, `product_templates`, `design_placeholders`, `gallery_items`, and public `app_settings` (`vat_rate`, `currency_code`).
       - Storage RLS policies locking `production-files` bucket to `admin` role / service-role only.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Ordered SQL migration files with indexes, foreign keys, `CHECK` constraints, triggers, and strict RLS policies.
  - **Do NOT touch yet:** Do not write API endpoints or frontend pages yet.
- **Verification / Done Gate:**
  - Migrations apply cleanly against the fresh Supabase Postgres instance from empty state (`supabase db push` or migration script).
  - RLS verification script confirms: anon user cannot read `orders`; Customer A cannot read Customer B's `orders` or `saved_designs`; Customer A cannot read `production_files`.

---

### Step 1.2 — Seed Script for 6 Divisions, Parameter-Driven Products, Templates, Tiers & Gallery
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 1.1
- **Exact Scope & Deliverables:**
  - Idempotent TypeScript seed script (`src/scripts/seed.ts`) populating:
    - `app_settings`: `{ currency_code: "GBP", vat_rate: 0.20, company_name: "Digital Heroes Print House" }`.
    - All **6 Divisions** with exact DPI/bleed/safe-margin specs from §FIN.
    - At least **1–2 parameter-driven products per division** (e.g., *Custom Die-Cut Vinyl Labels*, *Tyvek Race Bib Numbers*, *Rigid Correx/PVC MTB Number Plates*, *Self-Inking & Traditional Rubber Stamps*, *Engraved & UV-Printed Acrylic/Metal Trophies*, *Precision Laser-Cut Acrylic/Plywood Panels*) — **each using dynamic width/height ranges, material multipliers, and volume discount tiers** (`1+`, `25+`, `100+`, `250+`, `1000+`).
    - At least **1 template + `design_placeholders` per division** with explicit fitting rules (`shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`).
    - **12+ Live Work Gallery items** (2+ per division) with specs metadata.
    - Test accounts for evaluation (§15): 1 seeded Customer (`customer.demo@example.com`) and 1 seeded Admin (`admin.demo@example.com`) — credentials documented in local setup output / `.env.example` placeholder, never hardcoded secret tokens.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Idempotent `npm run seed` script using Supabase `service_role` client.
  - **Do NOT touch yet:** Do not build API endpoints or frontend views.
- **Verification / Done Gate:**
  - Running `npm run seed` twice succeeds idempotently without duplicate rows.
  - DB query confirms 6 divisions, parameter-driven products across all 6 divisions, volume tiers, templates with placeholder fitting rules, and seeded customer/admin users.

---

### Step 1.3 — Backend Authentication, Session & RBAC Middleware
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 1.2
- **Exact Scope & Deliverables:**
  - Auth middleware (`src/middleware/auth.ts`):
    - `optionalAuth`: attaches `req.user` if Bearer JWT is valid (used for public + personalized endpoints).
    - `requireAuth`: requires valid Supabase JWT; resolves `profiles.role` and `organization_id` from DB (never trusts client-supplied role headers).
    - `requireRole('admin')` / `requireRole('customer', 'admin')`: strict RBAC guard returning `401` / `403`.
  - Auth & Profile endpoints (`src/modules/auth/auth.routes.ts`):
    - `POST /api/v1/auth/signup` (creates customer account via Supabase Auth, ensures `'customer'` role only)
    - `POST /api/v1/auth/login` (returns JWT access + refresh tokens and profile)
    - `POST /api/v1/auth/refresh`
    - `POST /api/v1/auth/logout`
    - `GET /api/v1/me` & `PATCH /api/v1/me` (profile & default organization billing details)
  - Automated integration tests (`tests/auth-rbac.test.ts`).
- **AI Implementation Prompt / Checklist:**
  - **Build:** JWT validation, role lookup, signup/login/refresh/profile routes, Zod input schemas, and Vitest RBAC tests.
  - **Do NOT touch yet:** Do not allow signup to set `role: 'admin'`. Do not implement catalog, pricing, or order routes yet.
- **Verification / Done Gate:**
  - Automated tests verify: signup creates `customer`; invalid JWT returns `401`; `customer` calling a test admin-only route returns `403`; `admin` succeeds; `GET /api/v1/me` returns profile + organization.

---

### Step 1.4 — Frontend Auth Pages & Mobile-First Navigation Shell
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 1.3
- **Exact Scope & Deliverables:**
  - Auth state provider (`src/context/auth-context.tsx`) storing session cleanly (HTTP-only cookie route handler or secure token storage + automatic refresh) and hydrating `GET /api/v1/me`.
  - Responsive Boutique-Industrial Header + Mobile Drawer (`src/components/layout/navbar.tsx`, `footer.tsx`): links to Product Hub, Live Gallery, Instant Calculator, Dashboard/Admin Console (role-gated), Login/Signup.
  - Routes:
    - `/login` (email/password login, role-aware redirect: customer → `/dashboard`, admin → `/admin`)
    - `/signup` (customer registration with validation & error states)
    - `/forgot-password` (Supabase password reset trigger)
- **AI Implementation Prompt / Checklist:**
  - **Build:** Auth context, login/signup pages, mobile-first header/drawer, and role-aware route protection middleware.
  - **Do NOT touch yet:** Do not build full Customer Dashboard or Admin Console panels yet—route `/dashboard` and `/admin` to clean role-protected placeholder views.
- **Verification / Done Gate:**
  - Manual & automated check: Public visitor can register, log in, stay signed in across page reload, and sign out; unauthenticated visit to `/dashboard` redirects to `/login`; customer visiting `/admin` sees `403`/redirect.
  - Maps to §16 Checklist: **Signup & login (initial pass)**.

---

## Phase 2 — Parameter-Driven Catalog, Storefront & Live Gallery

### Step 2.1 — Backend Catalog, Division, Template & Live Gallery APIs
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 1.3
- **Exact Scope & Deliverables:**
  - Public Catalog endpoints (`src/modules/catalog/catalog.routes.ts`):
    - `GET /api/v1/divisions` — lists all active 6 divisions with default bleed/DPI/CSV capabilities and product counts.
    - `GET /api/v1/products` — filterable by `division` slug, returning parameter bounds, materials, finishing options, and volume discount tiers.
    - `GET /api/v1/products/:slug` — full product configuration schema, templates, and `design_placeholders` fitting rules.
    - `GET /api/v1/gallery` — live work gallery filterable by `division`.
  - Admin Catalog Extensibility endpoints (`src/modules/catalog/admin-catalog.routes.ts`, protected by `requireRole('admin')`):
    - `POST /api/v1/admin/divisions`, `PATCH /api/v1/admin/divisions/:id`
    - `POST /api/v1/admin/products`, `PATCH /api/v1/admin/products/:id`
    - `POST /api/v1/admin/templates` (creates template + placeholder fitting rules)
  - Tests verifying SKU-less parameter validation and admin-only mutation guards.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Public catalog/gallery read endpoints and Admin CRUD endpoints so new divisions/products/templates can be added without code changes (§14).
  - **Do NOT touch yet:** Do not build pricing calculation endpoint or checkout yet.
- **Verification / Done Gate:**
  - `GET /api/v1/divisions` returns all 6 divisions; `GET /api/v1/products/:slug` returns parameter bounds & placeholder fitting rules.
  - Non-admin `POST /api/v1/admin/products` returns `403`.

---

### Step 2.2 — Frontend Boutique-Industrial Homepage, 6-Division Product Hub & Live Work Gallery
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 2.1, Step 1.4
- **Exact Scope & Deliverables:**
  - Homepage (`/`):
    - Boutique-Industrial hero section with high-contrast geometric typography, subtle motion transitions (`framer-motion`), and single confident `#E84A27` CTA (*Configure & Price Now* / *Explore Divisions*).
    - **Product Hub of 6 Equal-Weight Tiles** (Labels & Stickers, Race & Event Numbers, MTB Boards, Stamps, Trophies, Laser-Cut Work) with division technical badges (`300/600 DPI`, `Bleed`, `CSV Merge Ready`).
    - Preview strip of the **Live Work Gallery** + teaser link to Instant Calculator.
  - Division & Catalog Pages:
    - `/divisions/[slug]` — division specification header, parameter-driven products, quick spec summary.
    - `/gallery` — filterable Live Work Gallery organized by product family with zoom/spec modal.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Storefront homepage, equal-weight 6-division product hub, `/divisions/[slug]`, and `/gallery`. Follow §12 strictly (neutral base, confident accent CTA, mobile-first dense specs, non-generic industrial aesthetic).
  - **Do NOT touch yet:** Do not embed full interactive price calculator or designer canvas on these pages yet (link `/products/[slug]` to a placeholder configurator shell).
- **Verification / Done Gate:**
  - Lighthouse / visual audit at `375px` and `1440px`: all 6 division tiles render with equal visual weight, gallery filters cleanly by division, zero horizontal overflow.

---

## Phase 3 — Live Pricing Engine & Transactional Configuration

### Step 3.1 — Backend Authoritative Pricing Engine & Volume Discount Calculator
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 2.1
- **Exact Scope & Deliverables:**
  - Pure deterministic pricing domain service (`src/modules/pricing/pricing.service.ts`):
    - Validates dimensions (`width_mm`, `height_mm`) strictly against `product.min/max_width_mm` and `min/max_height_mm`.
    - Validates `material_key`, `orientation`, `finishing_keys`, `quantity` (`>= 1`).
    - Computes base unit price from `pricing_formula_type`:
      - `area_tiered`: `setup_fee / qty + ((width_mm * height_mm / 10000) * material_rate_per_100cm2 + finishing_unit_add)`
      - `unit_tiered`: `setup_fee / qty + (base_unit_rate * size_factor * material_multiplier + finishing_unit_add)`
      - `engraving_plate` / `cut_perimeter_area`: explicit geometric formulas documented in code.
    - Applies automatic **volume discount tier** from `pricing_tiers` based on `quantity` floor (e.g., `>= 100` units).
    - Reads configurable `vat_rate` from `app_settings` and computes `unit_price_net`, `subtotal_net`, `discount_amount`, `net_after_discount`, `vat_amount`, `total_gross` (VAT-inclusive), and `effective_unit_gross` using integer-cent/penny rounding to avoid float drift.
  - Endpoint (`POST /api/v1/pricing/calculate` — public access for visitor instant calculator).
  - Comprehensive unit & boundary tests (`tests/pricing.test.ts`) across all 6 divisions, invalid dimensions, and volume discount thresholds (e.g., qty `99` vs `100`).
- **AI Implementation Prompt / Checklist:**
  - **Build:** Authoritative server pricing calculator, Zod request validation, and extensive unit tests.
  - **Do NOT touch yet:** Do not create orders or Stripe sessions yet.
- **Verification / Done Gate:**
  - `tests/pricing.test.ts` passes 100%: exact penny rounding, volume discount triggers automatically at tier floor, out-of-range dimensions return `400` with clear field errors, VAT-inclusive total equals `net_after_discount + vat_amount`.
  - Maps to §16 Checklist: **Product configuration & live pricing**, **Volume-discount calculation**.

---

### Step 3.2 — Frontend Product Configurator & Instant Live-Price Calculator
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 3.1, Step 2.2
- **Exact Scope & Deliverables:**
  - `/calculator` (standalone Instant Price Calculator accessible to Public Visitors per §03 & §12) AND `/products/[slug]` (full Product Configurator page).
  - Interactive controls:
    - Division / Product selector
    - Dynamic numeric width (mm) & height (mm) inputs + quick preset chips + orientation selector (`portrait`, `landscape`, `square`)
    - Material & finishing selector
    - Quantity input + volume discount tier progress bar (*"Add X more units to unlock 18% off"* / *"100+ unit tier active: -18%"*)
  - Live debounced call (`150ms`) to `POST /api/v1/pricing/calculate` displaying:
    - Per-unit price (ex-VAT & VAT-inclusive)
    - Active volume discount badge
    - **Prominent VAT-inclusive total** + expandable Net/VAT breakdown
    - Primary CTA: *"Design Artwork in Browser"* or *"Upload Finished Artwork"* (carries configuration state into `/designer` or prompts login/signup cleanly while preserving config in URL/sessionStorage).
- **AI Implementation Prompt / Checklist:**
  - **Build:** Instant live-price calculator UI and `/products/[slug]` configurator with loading/error states and mobile sticky price bar.
  - **Do NOT touch yet:** Do not build the canvas editor or checkout yet.
- **Verification / Done Gate:**
  - Changing size, material, or quantity immediately updates unit price, discount tier, and VAT-inclusive total from server response; invalid dimensions display inline server validation errors.

---

## Phase 4 — Web-to-Print In-Browser Designer & Artwork Upload

### Step 4.1 — Shared Fitting Engine, Artwork Upload API & Saved Designs CRUD
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 3.1
- **Exact Scope & Deliverables:**
  - Shared deterministic **Placeholder Fitting Solver** (`src/modules/designer/fitting.service.ts`):
    - Given placeholder bounds (`width_mm`, `height_mm`), text string, `font_family`, `shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`: computes exact `resolved_font_size_pt`, `resolved_tracking_em`, wrapped lines, and `fits: boolean`.
    - Unit tests proving long race names/numbers shrink and track within `[min, max]` bounds and flag when even minimum bounds cannot fit.
  - **Designer Boundary Validator** (`src/modules/designer/bounds-validator.ts`):
    - Rejects any `design_json` element whose bounding box falls outside the printable safe area (`bleed` / `trim` bounds per division).
  - **Artwork Upload & Saved Designs Endpoints** (`src/modules/designer/designs.routes.ts`, `requireAuth`):
    - `POST /api/v1/designs/upload-artwork` — accepts `PDF`, `SVG`, `AI`, `PNG` (MIME + magic-byte + max file size e.g. 50MB validation; for `SVG` uploads, **sanitize SVG content server-side** before storage or rendering by stripping `<script>` tags, inline event handlers such as `onload`/`onclick`, external `href`/`xlink:href` entities/references, and unsafe `<foreignObject>` elements), stores in private `artwork-uploads/{userId}/{uuid}.{ext}` bucket.
    - `POST /api/v1/designs`, `GET /api/v1/designs`, `GET /api/v1/designs/:id`, `PATCH /api/v1/designs/:id`, `DELETE /api/v1/designs/:id`.
    - `POST /api/v1/designs/preview-proof` — returns a real-time server-rendered proof preview image (PNG/SVG) or signed preview URL for WYSIWYG verification.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Placeholder fitting algorithm, print-area boundary validator, artwork upload (PDF/SVG/AI/PNG) with SVG sanitization to `artwork-uploads`, and saved designs CRUD.
  - **Do NOT touch yet:** Do not generate final print-ready `production-files` here (that is gated by proof approval in Phase 6).
- **Verification / Done Gate:**
  - Unit tests verify fitting solver (`shrink_to_fit`, tracking, min/max font limits) and boundary validator rejects out-of-bounds elements (`400`).
  - Upload test accepts `.pdf`, `.svg`, `.ai`, `.png`, strips unsafe `<script>`, inline event handlers (`onload`/`onclick`), external `href`/`xlink:href` entities, and `<foreignObject>` vectors from uploaded `.svg` files, and rejects `.exe`/`.html`.

---

### Step 4.2 — Frontend In-Browser Web-to-Print Designer & Proof Preview
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 4.1, Step 3.2
- **Exact Scope & Deliverables:**
  - Designer route `/designer` (accepting `?productSlug=...&designId=...` + configured dimensions/material/quantity):
    - **Mode Switcher:**
      1. **Template-Driven In-Browser Designer:**
         - Interactive HTML5/SVG/Canvas workspace scaled accurately in `mm` with visible **Bleed Line**, **Trim Line**, and **Safe Margin** overlays.
         - **Hard Print-Area Constraints:** Dragging, resizing, or rotating elements is strictly clamped inside the printable zone; unprintable artwork cannot be placed or saved.
         - Tools: add/edit text, pick font family, font size (clamped to placeholder rules), color swatch/hex, upload logo (`PNG/SVG`), reposition, resize, rotate.
         - Runs the identical fitting solver (`shrink-to-fit`, tracking, min/max font) live as the customer types so preview matches final print output.
      2. **Finished Artwork Upload Path:**
         - Drag-and-drop uploader for `PDF`, `SVG`, `AI`, `PNG` showing file specs, dimensions/DPI advisory, and preview thumbnail.
    - **Real-Time Proof Preview Modal:** Renders artwork in position with trim/safe overlay and spec summary (*"What you approve matches what is printed"*).
    - **Save Design** to customer account (`POST/PATCH /api/v1/designs`) + **Proceed to Checkout** CTA.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Mobile-usable & desktop-optimized Web-to-Print Designer with hard print-area constraints, live fitting rules, finished artwork upload fallback, real-time proof preview, and Save Design flow.
  - **Do NOT touch yet:** Do not build Stripe payment UI or CSV multi-row batch upload yet (CSV variable-data attach is added in Phase 6 alongside proof/engine, or stubbed cleanly).
- **Verification / Done Gate:**
  - User cannot drag/resize an element outside the printable boundary; text exceeding placeholder width shrinks/tracks automatically down to `min_font_size_pt`; uploading `.pdf`/`.svg`/`.ai`/`.png` succeeds; saved design reloads identically from `/designer?designId=...`.
  - Maps to §16 Checklist: **Designer — print-area constraints**.

---

## Phase 5 — Transactional Checkout, Stripe Payment Capture & Xero-Ready Records

### Step 5.1 — Backend Transactional Order Creation, Stripe Checkout, Webhooks & Email Triggers
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 4.1, Step 3.1
- **Exact Scope & Deliverables:**
  - Order & Checkout service (`src/modules/orders/orders.service.ts`):
    - `POST /api/v1/orders/checkout` (`requireAuth`):
      - Recomputes **authoritative pricing server-side** from `product_id`, `configuration`, and `quantity` (never trusts client-submitted prices).
      - Creates `orders` row in stage `'quote'` (`payment_status: 'unpaid'`), `order_items` row linked to `saved_design_id` / `uploaded_artwork_path`, and builds structured `xero_payload` JSONB.
      - Creates Stripe Checkout Session (`mode: 'payment'`, VAT-inclusive line items, `metadata: { order_id, order_number }`, `idempotencyKey`). Returns `{ orderId, orderNumber, checkoutUrl }`.
    - `POST /api/v1/webhooks/stripe` (raw body verified via `stripe.webhooks.constructEvent`):
      - Idempotency check against `payment_events.stripe_event_id`.
      - On `checkout.session.completed` / `payment_intent.succeeded`: atomically sets `payment_status = 'paid'`, advances pipeline `stage` to `'artwork'` (or `'proof'` once initial `v1` proof snapshot is generated), generates initial `v1` `proof_versions` record, and fires `EmailService.sendOrderConfirmed` + `sendProofReady`.
  - Email Provider Abstraction (`src/modules/notifications/email.service.ts`) with Resend adapter + `ConsoleAndDbEmailAdapter` logging to `notification_logs`.
  - Invoice Data Endpoint (`GET /api/v1/orders/:id/invoice`, `requireAuth` + owner/admin check): returns VAT-inclusive receipt & Xero-structured line items (NO production files).
- **AI Implementation Prompt / Checklist:**
  - **Build:** Per-order transactional checkout (strictly NO subscriptions), server-authoritative price capture, idempotent Stripe webhook, `v1` proof creation on paid order, Xero payload builder, and email notification service.
  - **Do NOT touch yet:** Do not unlock `production_files` on payment—payment moves the order to `artwork`/`proof`, NOT `production`.
- **Verification / Done Gate:**
  - Automated tests (`tests/checkout-webhook.test.ts`): tampered client price is ignored; duplicate Stripe webhook event is idempotent (`payment_events` prevents double-processing); successful webhook updates `payment_status = 'paid'`, generates `xero_payload`, creates `v1` proof, and logs confirmation email.

---

### Step 5.2 — Frontend Checkout Flow, Order Confirmation & VAT Receipt
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 5.1, Step 4.2
- **Exact Scope & Deliverables:**
  - `/checkout` page:
    - Order summary showing configured dimensions, material, quantity, automatic volume discount, Net total, VAT amount, and **VAT-inclusive Total**.
    - Billing/delivery details form (pre-filled from profile/organization).
    - *"Pay & Place Order"* CTA calling `POST /api/v1/orders/checkout` and redirecting to Stripe Checkout.
  - `/checkout/success?orderId=...` & `/checkout/cancel`:
    - Displays confirmed order number, payment status, link to review `v1` proof, and link to downloadable/printable VAT Invoice & Receipt (`/orders/[id]/invoice`).
- **AI Implementation Prompt / Checklist:**
  - **Build:** Transactional checkout review page, Stripe redirect handling, success/cancel pages, and formatted printable VAT invoice/receipt view.
  - **Do NOT touch yet:** Do not add subscription UI or recurring payment toggles.
- **Verification / Done Gate:**
  - End-to-end test in Stripe Test Mode: customer places order, completes payment, lands on `/checkout/success`, sees `paid` status and accurate VAT-inclusive receipt.

---

## Phase 6 — Proof Versioning, Approval Gate & Server-Side Print/CSV Engine

### Step 6.1 — Backend Proof Versioning (`v1, v2...`), Audit Logs & Strict Approval Gate
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 5.1
- **Exact Scope & Deliverables:**
  - Proof Service & Endpoints (`src/modules/proofs/proofs.routes.ts`):
    - `GET /api/v1/orders/:orderId/proofs` (owning customer or admin): lists `v1, v2...` proofs with signed `proofs` bucket URLs, status, and full `proof_approval_logs`.
    - `POST /api/v1/orders/:orderId/proofs` (customer updating design or admin uploading revised proof): increments `version_number` (`v2, v3...`), marks prior pending version `'superseded'`, generates preview asset in `proofs` bucket, sets order stage to `'proof'`, triggers `sendProofReady` email.
    - `POST /api/v1/orders/:orderId/proofs/:proofId/request-changes` (owning customer): requires non-empty `comment`, marks proof `'changes_requested'`, appends immutable `proof_approval_logs` entry (`actor_user_id`, `acted_at`), triggers `sendChangeRequested` email.
    - `POST /api/v1/orders/:orderId/proofs/:proofId/approve` (owning customer or admin on behalf of documented approval):
      - Marks proof `'approved'`, inserts immutable `proof_approval_logs` record (`who`, `which version`, `when`), **unlocks print-file generation** (`ready_for_production = true`), keeps `orders.stage = 'proof'` until Admin explicitly advances `proof -> production` in Step 8.1/8.2, and triggers `sendProofApproved` email.
  - **Post-Approval Edit Invalidation:**
    - If an approved design, item configuration, uploaded artwork, or attached CSV variable-data file is modified after approval, any prior proof approval for that order item MUST be invalidated automatically (creating a new pending `proof_versions` revision `v(n+1)`, superseding/invalidating active approval state, resetting `ready_for_production = false`, and appending an audit entry) before production files can be generated or downloaded.
  - **Approval Gate Enforcement (`src/modules/production/approval-gate.ts`):**
    - Shared guard used by ALL print-file generators and admin download endpoints: throws `403/409 PROOF_NOT_APPROVED` unless the latest active `proof_versions` row for the item has `status === 'approved'` and a matching `proof_approval_logs` entry.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Immutable proof versioning (`v1, v2...`), change-request loop, post-approval edit invalidation, approval audit logging, email notifications, and the hard server-side approval gate.
  - **Do NOT touch yet:** Do not skip the approval gate in any helper or admin shortcut.
- **Verification / Done Gate:**
  - Automated tests (`tests/proof-gate.test.ts`): requesting changes creates `changes_requested` log and blocks print-file generation; submitting `v2` supersedes `v1`; approving `v2` logs exact `actor_user_id + version + timestamp` and unlocks print-file generation; modifying an approved design, configuration, or CSV invalidates the prior approval, creates a new pending proof revision, and re-locks production files until re-approved.
  - Maps to §16 Checklist: **Proof versioning & approval gate**.

---

### Step 6.2 — Backend Server-Side Print-File Generator & CSV Variable-Data Merge Engine
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 6.1, Step 4.1
- **Exact Scope & Deliverables:**
  - **Print-File Engine (`src/modules/production/print-engine.service.ts`):**
    - Runs 100% server-side using `pdfkit`/`pdf-lib` + `@resvg/resvg-js` + bundled `.ttf`/`.otf` font assets + `fitting.service.ts` (configure Vercel function `maxDuration` / memory limits for batch CSV jobs).
    - Reads division rules (`default_dpi`: 300 or 600, `default_bleed_mm`, `default_safe_margin_mm`).
    - Generates **both high-res Print PDF** (exact physical dimensions + `2 * bleed_mm`, crop marks, vector text/paths, embedded images) **and high-res Print PNG** (rendered at exact pixel dimensions for 300/600 DPI).
    - Enforces naming & directory standard: `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`.
    - Computes `checksum_sha256`, uploads to **private `production-files` bucket**, and records rows in `production_files` (with `checksum_sha256`, `dpi`, `bleed_mm`, and `row_index`).
  - **CSV Variable-Data Merge Engine (`src/modules/production/csv-merge.service.ts`):**
    - `POST /api/v1/orders/:orderId/items/:itemId/csv` (customer/admin uploads CSV for Race & Event Numbers, MTB Boards, Trophies, etc.; parses & validates headers, encoding, row count, and per-row placeholder fitting using `csv-parse`, sanitizing formula-injection prefixes `=`, `+`, `-`, `@`).
    - **Row-Level CSV Validation & Error Reporting:** Validates every row individually and returns structured row-level error reports (exact 1-based row numbers and failure reasons) without silently corrupting valid row outputs.
    - **Proof-before-print rule for CSV:** Attaching or replacing a CSV on an order item (including previously approved items, invalidating prior approval) automatically creates a new pending `proof_versions` revision (e.g., `v2`, superseding prior versions) incorporating sample fitted row previews (e.g., rows 1–3) so the customer approves the actual CSV-merged layout before print files unlock.
    - Upon **proof approval**, generates **one print-ready PDF & PNG file per valid CSV row** (`..._row0001_print.pdf`, `..._row0002_print.pdf`, ... with 4-digit zero-padded row index), applying **per-placeholder fitting rules** (`shrink_to_fit`, horizontal tracking, min/max font size) individually to every row's values!
    - Bundles all row outputs into `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_batch.zip` via `archiver` and stores individual + ZIP references (each with `checksum_sha256`) in `production_files`.
  - Trigger endpoint & automatic hook: `POST /api/v1/admin/orders/:orderId/generate-print-files` (guarded by `requireRole('admin')` AND `assertProofApproved`).
  - Comprehensive tests (`tests/print-csv-engine.test.ts`).
- **AI Implementation Prompt / Checklist:**
  - **Build:** Server-side PDF/PNG renderer with bleed, DPI & `checksum_sha256` persistence, CSV parser with row-level error reporting & per-row batch generator applying fitting rules, CSV-to-proof revision hook, strict `OrderID_ProductType_Date_Output` naming, bundled font assets, and approval gate guard.
  - **Do NOT touch yet:** Do not expose `production-files` URLs to customer endpoints.
- **Verification / Done Gate:**
  - Automated tests verify: unapproved order cannot generate print files (`409`); attaching a CSV generates a new pending proof revision with sample fitted rows; invalid CSV rows are reported with exact row numbers without silently corrupting valid outputs; approved Stamp order produces 600 DPI 0mm-bleed PDF+PNG with `checksum_sha256`; approved Race Number order with a 10-row CSV produces 10 distinct row PDFs/PNGs + 1 ZIP under `orders/{OrderID}/{OrderID}_race_event_numbers_{Date}_row0001_print.pdf`..`row0010_print.pdf`, and long names in row 7 shrink/track without clipping.
  - Maps to §16 Checklist: **Print-file & CSV merge output**.

---

### Step 6.3 — Frontend Proof Review (`v1, v2...`), CSV Variable-Data Upload & Approval UX
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 6.2
- **Exact Scope & Deliverables:**
  - Customer Proof Review Page (`/orders/[id]/proofs`):
    - Visual proof viewer showing active version (`v1`, `v2`...) and version history timeline with who/when audit trail.
    - Side-by-side / inline specs check (dimensions, bleed, DPI, material, quantity).
    - **CSV Variable-Data Section** (when product supports CSV merge): upload `.csv` (generating a new pending proof revision e.g. `v2` reflecting the CSV merge), preview parsed row count & sample rows 1–3 rendered with live fitting rules, or download sample CSV template.
    - **Change Request Flow:** text feedback + *"Request Changes"* (or *"Edit & Submit v2"* reopening `/designer` for that item).
    - **Explicit Approval Gate:** confirmation checkbox (*"I confirm artwork, spelling, and layout are print-ready"*) + *"Approve Proof for Production"* CTA.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Proof version viewer, approval audit timeline, CSV variable-data upload & sample row preview, change-request flow, and explicit proof approval button.
  - **Do NOT touch yet:** Never display or link to `production-files` PDFs/ZIPs in customer views.
- **Verification / Done Gate:**
  - Customer can upload a CSV on a Race Number order, inspect sample fitted preview, request changes (`v1 -> changes_requested`), submit `v2` in designer, and approve `v2` (`approved` badge + timestamp logged).

---

## Phase 7 — Customer Dashboard (6 Modules) & One-Click Reorder

### Step 7.1 — Backend Customer Dashboard Aggregation & One-Click Reorder API
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 6.2
- **Exact Scope & Deliverables:**
  - Customer Dashboard endpoints (`src/modules/customer/customer.routes.ts`, `requireRole('customer', 'admin')` scoped strictly to `req.user.id` / `req.user.organizationId`):
    - `GET /api/v1/customer/dashboard` — returns summary for all 6 §10 modules (profile/account status, active proofs needing review, recent orders, saved designs count).
    - `GET /api/v1/customer/orders` & `GET /api/v1/customer/orders/:id` — order history, pipeline status, signed proof preview URLs, invoice link (**explicitly omits `production_files`**).
    - `POST /api/v1/orders/:id/reorder` — **One-Click Reorder**: clones `order_items`, `configuration`, and `saved_design_id` / `uploaded_artwork_path` into a new order with fresh authoritative server pricing (so current prices/volume discounts apply accurately) and returns `{ orderId, checkoutUrl }`.
  - RBAC isolation tests (`tests/customer-isolation.test.ts`): verify Customer A cannot fetch Customer B's orders, proofs, invoices, or saved designs, and NO customer response ever contains `production_files` paths or signed URLs.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Customer dashboard endpoints, one-click reorder cloning logic with fresh price recalculation, and strict customer isolation tests.
  - **Do NOT touch yet:** Do not add admin analytics or production-file download links here.
- **Verification / Done Gate:**
  - `tests/customer-isolation.test.ts` passes 100%; `POST /api/v1/orders/:id/reorder` creates a new order from saved artwork without redesigning.
  - Maps to §16 Checklist: **Reorder flow**.

---

### Step 7.2 — Frontend Customer Dashboard (All 6 Mandatory §10 Modules)
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 7.1, Step 6.3
- **Exact Scope & Deliverables:**
  - `/dashboard` (Customer Portal, mobile-first layout with clean Boutique-Industrial cards & tabs):
    1. **Account & Profile Status** (name, email, organization/billing info, quick profile edit).
    2. **Active Proofs & Version State** (cards highlighting `v1`/`v2` awaiting approval or changes requested, 1-click jump to `/orders/[id]/proofs`).
    3. **One-Click Reorder of Past Jobs** (prominent *"Reorder"* button on completed/past jobs, optional quantity tweak or instant checkout).
    4. **Order History with Current Status** (`Quote -> Order -> Artwork -> Proof -> Production -> Completed` progress stepper).
    5. **Saved Designs & Configuration Specs** (thumbnail/preview, dimensions, material, *"Open in Designer"* or *"Order Again"*).
    6. **Downloadable Invoices / Receipts** (PDF/print-ready VAT invoice download button per paid order).
  - Strictly zero references or UI for production print files or admin controls.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Complete `/dashboard` implementing all 6 §10 customer modules, empty states, loading skeletons, and one-click reorder flow.
  - **Do NOT touch yet:** Do not build `/admin` views inside customer components.
- **Verification / Done Gate:**
  - Signed-in customer can inspect all 6 modules on mobile (`375px`) and desktop (`1440px`), trigger One-Click Reorder from a past job, and download/print an invoice.

---

## Phase 8 — Admin Production Dashboard, Pipeline, Analytics & Archive

### Step 8.1 — Backend Admin Production Pipeline, File Downloads, Analytics & Xero Export
- **Target Repo:** Backend (`web-to-print-api`)
- **Prerequisites:** Step 6.2
- **Exact Scope & Deliverables:**
  - Admin Production endpoints (`src/modules/admin/admin.routes.ts`, strictly guarded by `requireRole('admin')`):
    - `GET /api/v1/admin/orders` — searchable/filterable by `stage`, `customer` (name/email), `dateFrom`/`dateTo`, `division` (`product_type`), `archived` (`true`/`false`), returning `ready_for_production` boolean (`payment_status === 'paid'` AND `latest_proof.status === 'approved'`).
    - `GET /api/v1/admin/orders/:id` — complete job dossier (customer details, config, design JSON, proof history + approval logs, CSV row count, `production_files` list with admin-only signed download URLs).
    - `PATCH /api/v1/admin/orders/:id/stage` — validated pipeline state machine transitions (`quote -> order -> artwork -> proof -> production -> completed`):
      - Blocks transition into `'production'` or `'completed'` if proof is NOT approved (enforces approval gate).
      - Automatically sends `EmailService.sendStatusChanged` / `sendOrderCompleted`.
    - `POST /api/v1/admin/orders/:id/archive` — archives/unarchives completed jobs for repeat & event retrieval.
    - `GET /api/v1/admin/orders/:id/files/:fileId/download` — admin-only signed URL generator for high-res PDF, PNG, and per-row CSV batch ZIP.
    - `GET /api/v1/admin/analytics` — totals for orders, gross/net revenue, average order value, and throughput grouped by the 6 product divisions & pipeline stages; revenue metrics filter cleanly by `payment_status` (excluding `unpaid` and `failed` orders, and explicitly accounting for `refunded` orders).
    - `GET /api/v1/admin/users` & `PATCH /api/v1/admin/users/:id/role` — user management.
    - `GET /api/v1/admin/export/xero` — exports `json` or `csv` accounting batch ready for Xero import (`XeroSyncAdapter` pattern).
  - Tests (`tests/admin-pipeline.test.ts`) covering search filters, state transition validation, approval-gate block into `production`, analytics totals (including `paid` vs `unpaid`/`failed`/`refunded` filtering), and Xero CSV format.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Admin job search/filter, pipeline state machine, ready-for-production flag, admin-only production file downloads, payment-status-accurate analytics aggregation, archive toggle, user management, and Xero export.
  - **Do NOT touch yet:** Do not weaken `requireRole('admin')` or approval-gate checks on any admin route.
- **Verification / Done Gate:**
  - `tests/admin-pipeline.test.ts` passes: transitioning an unapproved order to `production` fails (`409`); approved order transitions cleanly; analytics revenue totals exclude `unpaid`/`failed` orders, account for `refunded` orders, and Xero CSV matches seeded/test order sums; non-admin gets `403`.
  - Maps to §16 Checklist: **Admin pipeline & file download**.

---

### Step 8.2 — Frontend Admin Production Console, Analytics, Catalog & Archive UI
- **Target Repo:** Frontend (`web-to-print-frontend`)
- **Prerequisites:** Step 8.1, Step 1.4
- **Exact Scope & Deliverables:**
  - `/admin` (Protected Admin Console):
    - **Production Pipeline Board / Table:** Filter bar (Status, Customer, Date Range, Division/Product Type, Archived toggle) + **Ready-for-Production indicator** badge (green unlocked vs. amber awaiting proof approval).
    - **Job Detail Drawer / Page (`/admin/orders/[id]`):**
      - Pipeline stepper with validated *"Advance Stage"* actions (`Quote → Order → Artwork → Proof → Production → Completed`).
      - Proof revision uploader (`v2`, `v3`) & approval audit trail viewer.
      - **Production File Downloads Panel:** trigger/regenerate print files, download high-res Print PDF, Print PNG, and per-row CSV Batch ZIP (`OrderID_ProductType_Date_Output`).
      - Archive button for completed orders.
    - **Reports & Analytics (`/admin/analytics`):** KPI cards (Total Orders, Revenue VAT-inc & Net, Ready-to-Print Queue) + division throughput breakdown + **Export Xero CSV/JSON** button.
    - **Catalog & Template Manager (`/admin/catalog`):** add/edit divisions, parameter-driven products, volume tiers, and templates without code changes (§14).
    - **User Management (`/admin/users`):** view customers/admins and manage roles.
- **AI Implementation Prompt / Checklist:**
  - **Build:** Complete Admin Production Console (`/admin`, `/admin/orders/[id]`, `/admin/analytics`, `/admin/catalog`, `/admin/users`) wired to `web-to-print-api`.
  - **Do NOT touch yet:** Do not expose `/admin` navigation links to non-admin users.
- **Verification / Done Gate:**
  - Admin can search/filter jobs, inspect Ready-for-Production indicators, advance an approved job from `Proof -> Production -> Completed`, download high-res PDF + CSV batch ZIP, view analytics, export Xero CSV, and archive a completed order.

---

## Phase 9 — End-to-End Verification, Hardening & Fresh Deployment

### Step 9.1 — Full §16 Testing Checklist & Edge-Case Verification
- **Target Repo:** Both (`web-to-print-api` & `web-to-print-frontend`)
- **Prerequisites:** Step 7.2, Step 8.2
- **Exact Scope & Deliverables:**
  - Run full backend unit + integration test suite (`vitest`) covering all core modules.
  - Run frontend unit/component & E2E smoke suite (Playwright or automated browser + responsive checks at `375px`, `768px`, `1440px`).
  - Explicitly verify edge cases:
    - Out-of-bounds product dimensions, negative/zero quantity, invalid CSV columns, oversized/corrupt artwork upload, duplicate Stripe webhook replay, unapproved proof download attempt, Customer A accessing Customer B's order, and overflow text hitting `min_font_size_pt`.
- **AI Implementation Prompt / Checklist:**
  - **Build/Run:** Execute all automated tests and edge-case checks; fix any failing assertion without relaxing test requirements.
  - **Do NOT touch yet:** Do not add unrequested new features.
- **Verification / Done Gate:**
  - 100% of §16 Testing Checklist items verified passing with zero skipped tests.

---

### Step 9.2 — Security, Performance & Accessibility Audit
- **Target Repo:** Both (`web-to-print-api` & `web-to-print-frontend`)
- **Prerequisites:** Step 9.1
- **Exact Scope & Deliverables:**
  - Secret scan: verify zero `.env` files, service-role keys, or Stripe secret keys committed in git history or bundled into `web-to-print-frontend`.
  - Security headers & CORS: strict `ALLOWED_ORIGINS` on `web-to-print-api`, HTTPS enforced in production, signed URL TTLs (`<= 300s`).
  - Performance audit: `next/image` optimization, minimal blocking scripts, fast LCP on `/` and `/products/[slug]`.
  - Code quality & documentation check: clean comments, updated `README.md` in both repos documenting architecture, API endpoints (including mobile-app readiness), Xero switch-on path, and local setup.
- **AI Implementation Prompt / Checklist:**
  - **Build/Verify:** Audit git status, bundle output, CORS config, Lighthouse/Core Web Vitals, and complete `README.md` documentation in both repos.
  - **Do NOT touch yet:** Do not hardcode production URLs; use environment variables.
- **Verification / Done Gate:**
  - `npm run build`, `npm run typecheck`, `npm run lint`, and `npm test` pass cleanly in both repos; secret scan returns 0 leaks.

---

### Step 9.3 — Fresh Supabase & Fresh Vercel Production Deployment + §15 Handover
- **Target Repo:** Both (`web-to-print-api` & `web-to-print-frontend`)
- **Prerequisites:** Step 9.2
- **Exact Scope & Deliverables:**
  - Confirm **brand-new Supabase project** (per §15) has all migrations applied, private buckets configured, and production seed executed.
  - Deploy `web-to-print-api` and `web-to-print-frontend` to a **brand-new Vercel account** (per §15) with all production environment variables set in Vercel Project Settings (Stripe live/test keys, Stripe webhook endpoint registered against deployed API URL, Supabase keys, Resend key, `ALLOWED_ORIGINS`).
  - Execute full **Production Smoke Test** on the live public URL:
    1. Public visitor browses all 6 divisions, gallery, and uses instant calculator.
    2. Customer signs up/logs in, configures product with volume discount, designs inside print-area constraints, saves design, pays via checkout.
    3. Customer uploads CSV / reviews `v1` proof, requests change, approves `v2`.
    4. Admin logs into `/admin`, verifies Ready-for-Production indicator, generates/downloads `OrderID_ProductType_Date_Output` PDF + CSV batch ZIP, advances to `Completed`, views analytics, and exports Xero CSV.
    5. Customer triggers One-Click Reorder and downloads VAT invoice.
  - Produce final **§15 Mandatory Deliverables Handover Summary**:
    - Live Frontend URL & API Health URL
    - Test Customer Credentials & Admin Credentials
    - Supabase Schema Documentation & ERD summary
    - Clean source repositories (`web-to-print-api` & `web-to-print-frontend`).
- **AI Implementation Prompt / Checklist:**
  - **Execute:** Production deployment on fresh Vercel + fresh Supabase, webhook registration, and end-to-end live smoke verification.
  - **Do NOT touch yet:** Never commit `.env` or secret values into either repository when recording handover credentials.
- **Verification / Done Gate:**
  - Live public URL is accessible over HTTPS, all §15 deliverables are verified functional in production, and §16 Testing & Deliverables Sign-off Matrix below is 100% green.

---

## 3. §16 Testing & Deliverables Sign-off Matrix

| §16 Testing Checklist Item | Verified By Step(s) | Automated / Manual Proof Required | Status |
| :--- | :--- | :--- | :--- |
| **Signup & login** | Step 1.3, Step 1.4, Step 9.1 | Auth integration tests + live signup/login/logout + RBAC `401`/`403` checks | `[ ]` |
| **Product configuration & live pricing** | Step 3.1, Step 3.2, Step 9.1 | Dynamic size/material pricing tests across all 6 divisions + live UI update | `[ ]` |
| **Volume-discount calculation** | Step 3.1, Step 3.2, Step 9.1 | Unit tests at tier thresholds (e.g., 99 vs 100 units) + VAT-inclusive total accuracy | `[ ]` |
| **Designer — print-area constraints** | Step 4.1, Step 4.2, Step 9.1 | Clamped drag/resize/rotate in UI + server boundary validator rejects out-of-bounds | `[ ]` |
| **Proof versioning & approval gate** | Step 6.1, Step 6.3, Step 9.1 | `v1 -> changes_requested -> v2 -> approved`, audit log recorded, unapproved print download blocked (`409`) | `[ ]` |
| **Print-file & CSV merge output** | Step 6.2, Step 9.1 | High-res PDF+PNG (300/600 DPI + bleed) + per-row CSV merge with fitting rules & `OrderID_ProductType_Date_Output` naming | `[ ]` |
| **Reorder flow** | Step 7.1, Step 7.2, Step 9.1 | One-click reorder creates fresh order from saved design with recalculated server price | `[ ]` |
| **Admin pipeline & file download** | Step 8.1, Step 8.2, Step 9.1 | Search/filter, ready-for-production badge, `Quote->Completed` transitions, PDF/ZIP download, analytics, Xero export, archive | `[ ]` |
| **Responsive on mobile & desktop** | Step 0.2, Step 2.2, Step 7.2, Step 8.2, Step 9.1 | Verified at `375px` mobile and `1440px` desktop with zero layout break | `[ ]` |
| **Error handling & edge cases** | Step 9.1, Step 9.2 | Invalid dimensions, bad MIME upload, duplicate Stripe webhook, RBAC isolation, overflow text | `[ ]` |

### §15 Mandatory Deliverables Gate
- `[ ]` **Live website:** Deployed to a **new Vercel account**, publicly accessible over HTTPS.
- `[ ]` **Customer panel:** Test credentials provided; signup, login, configure, design, proof, dashboard (all 6 modules), reorder, and invoice download verified.
- `[ ]` **Admin panel:** Admin credentials provided; user management, production pipeline, file download, analytics, archive, and Xero export verified.
- `[ ]` **Database:** Connected to a **new Supabase project** with ordered migrations, RLS policies, and documented schema.
- `[ ]` **Source code:** Clean, structured, well-commented codebases in `web-to-print-api` and `web-to-print-frontend` with zero committed secrets.

> **Final Tracker & Handoff Sign-off:** Before final handover, confirm every feature row in [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) §22 (Feature Status Tracker) is marked Done with test/deployment evidence and finalize the closing session handoff entry in `docs/progress-log.md` per [`BUILD_BLUEPRINT.md`](./BUILD_BLUEPRINT.md) §23.
