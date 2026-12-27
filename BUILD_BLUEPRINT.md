# BUILD_BLUEPRINT.md
## Step-by-step implementation plan for the Digital Heroes Web-to-Print Platform

**Companion documents:** `PRD.MD` (product source of truth, §01–§16 + §FIN), `AGENT.MD` (mandatory engineering/agent rules), and `artifact.md` (sequential execution roadmap, Phases 0–9 / Steps 0.1–9.3).

**Workspace layout (two greenfield sibling repositories under `web-to-print platform/`):**
- `web-to-print-api/` — Backend REST/JSON API (Node.js + TypeScript, Supabase Postgres/Auth/Storage, server-side print-file & CSV variable-data merge engine, Stripe checkout + idempotent webhooks, email service, and Xero-ready export).
- `web-to-print-frontend/` — Frontend application (Next.js App Router + React + TypeScript + Tailwind CSS Boutique-Industrial storefront, Web-to-Print Designer, Customer Dashboard, and Admin Production Console).

This blueprint translates `PRD.MD` into an implementation architecture and milestone tracker without adding unrequested product scope. Canonical business, pricing, print, and integration defaults are locked in §2 per `PRD.MD` §FIN, `AGENT.MD` §1.5, and `artifact.md` §2, while remaining runtime-configurable via database settings.

---

# 0. Product target and scope

Build one owned, subscription-free web-to-print platform across the two sibling repositories (`web-to-print-api` + `web-to-print-frontend`) for a print business with six divisions (`division_slug`):

- Labels & Stickers (`labels_stickers`)
- Race & Event Numbers (`race_event_numbers`)
- MTB Boards (`mtb_boards`)
- Stamps (`stamps`)
- Trophies (`trophies`)
- Laser-Cut Work (`laser_cut_work`)

Three roles share one backend: public visitor (`public`), registered customer (`customer`), administrator (`admin`).

The end-to-end customer journey separates **pre-checkout real-time designer proof preview** (§06) from **post-payment versioned order proofs and approval** (§08):

`Browse → Configure → Instant price → Design or upload & real-time proof preview → Pay / place order → Review versioned order proof (v1, v2...) / attach CSV & approve → Track pipeline (PROOF → PRODUCTION → COMPLETED) → Reorder`

The internal pipeline is:

`QUOTE → ORDER → ARTWORK → PROOF → PRODUCTION → COMPLETED`

- Checkout creates an order in `quote`; verified Stripe payment capture transitions it through `order → artwork → proof` and generates the initial `v1` order proof.
- Customer approval of the active proof version unlocks `production_files` (`ready_for_production = true`) while keeping `stage = 'proof'` until an Administrator explicitly advances `PROOF → PRODUCTION → COMPLETED`.
- Modifying approved artwork, configuration, or CSV data invalidates the prior approval automatically and requires a new pending proof revision before production files unlock.

The platform must do production work after order capture: create high-resolution production outputs, merge CSV variable data server-side, maintain immutable proof versions, enforce the hard approval gate before production-file access, and support staff through a production dashboard.

## 0.1 Required deliverables

1. Publicly accessible deployed website.
2. Functional customer panel with test credentials.
3. Functional admin panel with test credentials.
4. Connected backend/database with documented schema.
5. Clean, structured, well-commented source code across `web-to-print-api` and `web-to-print-frontend`.
6. New Vercel account and new Supabase project for deployment; environment variables configured securely and never committed.

---

# 1. Initial repository and project audit

**Goal:** Inspect both sibling repositories (`web-to-print-api` and `web-to-print-frontend`) before scaffolding or editing so greenfield setup starts cleanly and any existing code is never duplicated.

### Tasks
1. Inspect both `web-to-print-api` and `web-to-print-frontend` directory trees, package managers, scripts, frameworks, routes, components, styles, API handlers, database migrations, storage setup, and tests (confirming whether starting greenfield or extending existing code).
2. Identify any existing authentication and authorization implementation.
3. Identify any existing database schema, RLS policies, and migrations.
4. Identify current deployment/environment configuration without printing secrets.
5. Run existing lint, type-check, tests, and build (where present); record baseline status or greenfield starting state.
6. Map existing code or greenfield gaps to `PRD.MD` requirements and `artifact.md` Phases 0–9.

### Output
Create or update:
- `docs/architecture-decisions.md` (and/or `docs/architecture.md`)
- `docs/prd-traceability.md`
- `docs/decisions.md`
- A short baseline report in the project README or development notes.

### Exit criteria
- Both sibling repositories' state (greenfield or existing) is documented.
- No duplicate app or duplicate service has been created.
- Gaps, locked §FIN defaults, and baseline status are recorded before Phase 0/1 coding begins.

---

# 2. Locked business and production defaults (§FIN)

Per `PRD.MD` §FIN (*"Where it is silent, make a reasonable decision, document it, and be ready to defend it"*), `AGENT.MD` §1.5, and `artifact.md` §2, the following canonical defaults are **locked** so implementation proceeds without blocking ambiguities. All business-tunable parameters remain configurable via `app_settings` and database tables rather than hardcoded in UI components.

### Locked decision register

| Decision area | Locked canonical default | Configurability / notes |
|---|---|---|
| Catalogue | 6 `division_slug` values (`labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work`); strictly SKU-less parameter-driven `products` (`min/max_width_mm`, `min/max_height_mm`, `allowed_orientations`, `materials`, `finishing_options`, `pricing_formula_type`) | Admin-managed in `divisions` and `products` tables without schema changes (§14) |
| Pricing | Server-authoritative formulas (`area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`); automatic volume discounts in `pricing_tiers` (`1–24: 0%`, `25–99: 10%`, `100–249: 18%`, `250–999: 28%`, `1000+: 35%`); default `currency = 'GBP'`; `numeric(12,2)` / integer-penny rounding | Configurable per product in `products` and `pricing_tiers`, and `currency_code` in `app_settings` |
| Tax | `app_settings.vat_rate = 0.20` (20% VAT); VAT-inclusive totals shown at a glance; net, discount, VAT rate, and VAT amount snapshotted immutably on `orders` at checkout | Configurable in `app_settings` without redeploy; historic orders remain immutable |
| Payment | Stripe Checkout Sessions / PaymentIntents (`mode: 'payment'`, zero subscriptions), `idempotencyKey` per checkout attempt, verified raw-body `stripe-signature` webhooks, and `payment_events` (`stripe_event_id UNIQUE`); `payment_status`: `'unpaid' \| 'paid' \| 'failed' \| 'refunded'` | Webhook-authoritative state updates only; browser redirects never mark orders paid |
| Designer | `product_templates` + `design_placeholders` (`x_mm`, `y_mm`, `width_mm`, `height_mm`, `rotation_deg`, `shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`, `align`, `font_family`), deterministic fitting solver shared between browser preview and server engine, bundled `.ttf`/`.otf` fonts | Templates and placeholder bounds managed in DB |
| Print output | 100% server-side via `@resvg/resvg-js` + `pdfkit` (`svg-to-pdfkit`) / `pdf-lib` with bundled `.ttf`/`.otf` fonts and Vercel serverless `maxDuration`/memory config; per-division specs: `labels_stickers` (`300 DPI`, `3 mm` bleed, `2 mm` safe), `race_event_numbers` (`300 DPI`, `3 mm` bleed, `5 mm` safe), `mtb_boards` (`300 DPI`, `5 mm` bleed, `8 mm` safe), `stamps` (`600 DPI`, `0 mm` bleed, `2 mm` safe), `trophies` (`300 DPI`, `2 mm` bleed, `4 mm` safe), `laser_cut_work` (`300 DPI`, `2 mm` bleed, `3 mm` safe); naming `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` | Division DPI, bleed, and safe margins stored in `divisions` / `products` DB config |
| Uploads | `PDF`, `SVG`, `AI`, `PNG` up to `50 MB`; MIME + magic-byte/header validation; strict SVG sanitization (strip `<script>`, inline `on*` handlers, external `href`/`xlink:href` entities, unsafe `<foreignObject>`); stored in private `artwork-uploads` bucket | Limits configurable via env/config |
| Variable data (CSV) | RFC 4180 parsing (`csv-parse`), header validation against template keys, formula-injection sanitization (`=`, `+`, `-`, `@`), row-level error reporting, 4-digit zero-padded outputs (`row0001_print.pdf`) + batch ZIP (`archiver`); attaching/updating CSV on unapproved item creates/updates a pending proof revision with sample fitted rows | Enabled per division/product (`supports_csv_merge`) |
| Notifications | `EmailService` interface: Resend HTTP API (`RESEND_API_KEY`) for production + `ConsoleAndDbEmailAdapter` logging to `notification_logs` for local/test; non-blocking delivery, retry/failure tracking, idempotency on webhook/job retries; 6 triggers (order confirmed, proof ready, change requested, proof approved, status changed, order completed) | Sender/provider configured via env |
| Invoices & Xero | Sequential `order_number` (`ORD-...`) and `invoice_number` (`INV-...`); `orders` Xero-ready columns (`invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, `xero_sync_status`) + `products`/`order_items` (`xero_account_code`, `xero_tax_type`) in `numeric(12,2)`; `GET /api/v1/admin/export/xero` + `XeroSyncAdapter` path | Account codes/tax types configurable per product; full Xero OAuth2 switch-on deferred per §14 |
| Operations & Storage | Brand-new Supabase project + brand-new Vercel account; 3 private storage buckets (`artwork-uploads`, `proofs`, `production-files` admin-only, signed URL TTL `<= 300s`); structured JSON logging (`pino`) with PII/secret redaction | Env-driven per deployment |
| Admin | Single canonical `admin` role sharing internal console permissions (`organization_members.org_role` `'owner' \| 'buyer' \| 'viewer'` reserved for future corporate customer accounts) | RBAC enforced in backend middleware + Postgres RLS |
| Analytics | UTC timestamps; totals for orders, ex-VAT/inc-VAT revenue (filtering cleanly by `payment_status = 'paid'`, excluding unpaid/failed and accounting for `refunded` orders), and throughput across the 6 `division_slug` families and pipeline stages | Date/division/stage query filters in admin reports |

**Rule:** Any new ambiguity encountered during implementation must be logged in `docs/architecture-decisions.md` / `docs/decisions.md` with context, chosen resolution, and rationale (`PRD.MD` §FIN, `AGENT.MD` §1.5).

---

# 3. Architecture and code organization

**Goal:** Keep the two-repo platform modular, testable, client-agnostic, and extensible across six divisions.

The platform runs across two clean sibling repositories:
- **`web-to-print-api/`** (Backend): Node.js (LTS 20+) + TypeScript (`strict: true`), Express REST/JSON API (`/api/v1/...`), Supabase Postgres/Auth/Storage, server-side print-file & CSV merge engine, Stripe checkout + webhooks, email adapter, and Xero export service.
- **`web-to-print-frontend/`** (Frontend): Next.js (App Router) + React + TypeScript (`strict: true`) + Tailwind CSS storefront, Boutique-Industrial UI, Web-to-Print Designer, Customer Dashboard, and Admin Console consuming `web-to-print-api` through a typed API client (`src/lib/api/` / `src/lib/api-client.ts`).

### API & Mobile-Client Readiness (§14)
- Expose versioned, client-agnostic REST/JSON endpoints under **`/api/v1/...`**.
- Authenticate via standard **`Authorization: Bearer <jwt>`** headers (with optional thin cookie transport in the web frontend only if needed—never breaking Bearer-token mobile clients).
- Separate HTTP transport (routes/controllers), Zod request validation, pure business services, and Supabase repository/storage persistence.

### Logical backend & shared modules (`web-to-print-api`)

- `auth`: signup, login, refresh, logout, JWT verification, role & organization resolution.
- `catalog`: divisions, parameter-driven products, templates, placeholder rules, live gallery.
- `pricing`: authoritative server-side price calculation, volume discount tiers, VAT & penny rounding.
- `designer`: shared placeholder fitting solver, printable-zone boundary validator, preview rendering.
- `artwork`: uploads (`PDF`, `SVG`, `AI`, `PNG`), magic-byte validation, SVG sanitization, private storage.
- `proofs`: immutable `v1, v2...` versions, change requests, approval audit logs, post-approval edit invalidation.
- `orders`: quote/order creation, Stripe checkout, reorder cloning, VAT invoice data.
- `payments`: Stripe Checkout/PaymentIntent integration, raw-body webhook verification, `payment_events` idempotency.
- `production`: pipeline state machine, hard approval gate, `@resvg/resvg-js` + `pdfkit`/`pdf-lib` renderer, CSV merge, batch ZIP, admin downloads.
- `notifications`: `EmailService` abstraction (`Resend` + `ConsoleAndDbEmailAdapter`) & `notification_logs`.
- `admin`: job search/filters, pipeline transitions, reports/analytics, archive, Xero CSV/JSON export, user & catalog management.
- `storage`: private Supabase bucket access (`artwork-uploads`, `proofs`, `production-files`) and short-lived signed URLs.
- `shared` / `contracts`: Zod schemas, domain types (`DivisionSlug`, `OrderStage`, `UserRole`, `ProofStatus`), error contracts mirrored cleanly with `web-to-print-frontend`.

### Architecture principles
1. UI components render and collect input; business rules (pricing truth, approval gate, print/CSV generation, state transitions) live strictly in `web-to-print-api` services.
2. Server APIs are authoritative for price, role checks, order state, proof approval, and production file access.
3. Reuse shared data contracts (`src/contracts/domain.ts` mirrored to `web-to-print-frontend/src/types/domain.ts`) and Zod validation schemas.
4. Keep product configuration data-driven and strictly SKU-less.
5. Run all print PDF/PNG rendering and CSV variable-data merge server-side.
6. Keep private production files outside public/static storage (`production-files` bucket is admin-only).
7. Keep `/api/v1/...` Bearer-token REST APIs ready for a future mobile client without backend rewrites.
8. Keep accounting data Xero-ready (`xero_payload`, `xero_account_code`, `xero_tax_type`, `GET /api/v1/admin/export/xero`) with a `XeroSyncAdapter` path for future full Xero OAuth2 sync.

### Exit criteria
- Two-repo boundaries and `/api/v1/...` contracts are documented.
- No business-critical rule exists only in frontend code.
- Product divisions and templates can be extended through data/configuration without code changes.

---

# 4. Database and storage design

**Goal:** Persist the complete customer-to-production lifecycle with strict ownership, immutable financial snapshots, corporate multi-account readiness, and full history via ordered SQL migrations (`supabase/migrations/`).

### Core entities

| Entity / table | Purpose and important relationships |
|---|---|
| `profiles` | Auth identity (`auth.users` FK), `email`, `full_name`, `phone`, `role` (`'customer' \| 'admin'`) |
| `organizations` | Corporate / multi-account readiness (§14): `id`, `name`, `billing_email`, `tax_number`, `xero_contact_id`, `is_corporate` (personal org auto-created on signup) |
| `organization_members` | Maps `user_id` to `organization_id` with `org_role` (`'owner' \| 'buyer' \| 'viewer'`) |
| `divisions` | The 6 canonical divisions (`division_slug` UNIQUE, `default_dpi`, `default_bleed_mm`, `default_safe_margin_mm`, `supports_csv_merge`) |
| `products` | SKU-less parameter-driven product definition (`division_id`, `pricing_formula_type`, `min/max_width_mm`, `min/max_height_mm`, `allowed_orientations`, `materials`, `finishing_options`, `base_setup_fee`, `base_unit_rate`, `xero_account_code`, `xero_tax_type`) |
| `pricing_tiers` | Automatic volume discount tiers per product (`min_qty`, `max_qty`, `discount_percent`) |
| `product_templates` | Reusable design template linked to `product_id` (`canvas_config`, `preview_image_url`) |
| `design_placeholders` | Printable zone & per-placeholder fitting rules (`x_mm`, `y_mm`, `width_mm`, `height_mm`, `rotation_deg`, `shrink_to_fit`, `min_font_size_pt`, `max_font_size_pt`, `tracking_min_em`, `tracking_max_em`, `max_lines`, `default_font`, `default_color`, `required`) |
| `gallery_items` | Live work gallery entries organized by `division_id` with spec captions |
| `saved_designs` | Customer/org-owned editable design (`product_id`, `template_id`, `configuration` JSONB, `design_json` JSONB, `uploaded_artwork_path`, `preview_image_path`) |
| `orders` | Order & immutable financial/Xero snapshot (`order_number`, `invoice_number`, `customer_id`, `organization_id`, `stage`, `payment_status`, `stripe_session_id`, `stripe_payment_intent_id`, `currency`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `xero_payload` JSONB, `xero_sync_status`, `reordered_from_order_id`, `is_archived`) |
| `order_items` | Configured line items (`product_id`, `saved_design_id`, `division_slug`, `configuration`, `quantity`, `unit_price_net`, `discount_percent`, `line_total_net`, `line_vat`, `line_total_gross`, `xero_account_code`, `xero_tax_type`, `has_csv_variable_data`, `csv_upload_path`, `csv_row_count`) |
| `proof_versions` | Immutable `v1, v2...` proofs per `order_item_id` (`status`, `proof_file_path`, `source_snapshot` JSONB, `customer_comment`, `created_by`, `created_at`) |
| `proof_approval_logs` | Append-only audit log (`proof_version_id`, `order_id`, `action`, `actor_user_id`, `actor_email`, `comment`, `acted_at`) |
| `production_files` | Private print outputs (`order_id`, `order_item_id`, `proof_version_id`, `file_type`, `storage_path`, `file_name`, `checksum_sha256`, `dpi`, `bleed_mm`, `row_index`, `generated_at`) |
| `payment_events` | Webhook idempotency log (`stripe_event_id` UNIQUE, `event_type`, `order_id`, `payload` JSONB, `processed_at`) |
| `notification_logs` | Email delivery intent, status, provider message ID, and error tracking |
| `app_settings` | Runtime-configurable settings (`vat_rate`, `currency_code`, company metadata) |

### Storage buckets (all 3 private)
- `artwork-uploads`: customer raw uploads (`PDF`, `SVG`, `AI`, `PNG`); owning customer/org + admin via short-lived signed URLs.
- `proofs`: versioned `v1, v2...` screen-resolution proofs; owning customer/org + admin via short-lived signed URLs.
- `production-files`: **ADMIN-ONLY** high-res 300/600 DPI print PDFs/PNGs and CSV batch ZIPs; zero customer SELECT/URL access; unlocked strictly after proof approval.

### Data integrity requirements
- Store all monetary columns as fixed-precision **`numeric(12,2)`** (and `vat_rate` as `numeric(5,4)`)—never IEEE-754 floats.
- Every customer-owned record links to `customer_id` and `organization_id` with enforced backend checks + Postgres RLS.
- Every order retains immutable pricing, VAT, and `xero_payload` snapshots from checkout.
- Every proof approval identifies one exact `proof_versions` row (`version_number`) and writes to `proof_approval_logs`.
- Payment status is derived strictly from verified Stripe webhook events (`payment_events`), never client redirects.
- Search filters (`stage`, `customer_id`, `division_slug`, `created_at`, `is_archived`) have appropriate indexes.

### Exit criteria
- Schema and relationships are documented in ordered migrations (`supabase/migrations/0001_*.sql`–`0004_*.sql`).
- Migrations build the database cleanly from an empty Supabase project.
- RLS and ownership policies pass automated isolation tests.

---

# 5. Authentication, roles, and security foundation

**Goal:** Establish safe access before building customer/admin workflows.

### Build steps
1. Implement secure signup and login (`/api/v1/auth/signup`, `/login`, `/refresh`, `/logout`, `/me`).
2. Implement Bearer-token JWT handling (`Authorization: Bearer <jwt>`) compatible with both `web-to-print-frontend` and future mobile clients.
3. Establish the three canonical roles: `public`, `customer`, `admin` (signup always assigns `customer`).
4. Add server-side authorization middleware (`optionalAuth`, `requireAuth`, `requireRole`) resolving identity and `organization_id` from DB (never trusting client role/user headers).
5. Add database Row-Level Security (RLS) policies on all application tables and private storage buckets.
6. Protect customer routes (`/dashboard`, `/orders/...`, `/designer/...`) and admin routes (`/admin/...`).
7. Ensure customer APIs scope records strictly to the authenticated `customer_id` / `organization_id`.
8. Ensure production file access checks `admin` role AND proof approval status (`approval_status === 'approved'`).
9. Add logout/session expiry and safe JSON error handling (`{ error: { code, message, details? } }`).
10. Test direct API access, not just visible navigation.

### Acceptance tests
- A visitor (`public`) cannot call customer/admin protected APIs (`401`).
- A customer can only read/write their own permitted records.
- Customer A cannot access Customer B's order, proof, design, invoice, or file by changing an ID (`403`/`404`).
- A customer cannot view, list, or download `production_files` (`403`).
- An administrator (`admin`) can access the internal functions allowed by `PRD.MD`.
- Secrets and `SUPABASE_SERVICE_ROLE_KEY` are never sent to the browser or `NEXT_PUBLIC_*` env vars.

---

# 6. Design system and global UI shell

**Goal:** Establish a consistent Boutique-Industrial interface before implementing every page (`PRD.MD` §12, `AGENT.MD` §3.2).

### Visual direction from `PRD.MD` & `AGENT.MD` §3.2
- Boutique-industrial, clean, technical, fast — warm enough for makers and small businesses, never a generic SaaS/Shopify print-store template.
- Neutral architectural base (`#F7F6F2` warm bone canvas, `#FFFFFF` card surface, `#E4E2DC` hairline borders, `#141413` charcoal ink, `#57554F` muted spec text) with **one single confident accent colour** (`#E84A27` safety vermilion) driving every primary CTA.
- Geometric display headings (`Space Grotesk`), high-legibility dense-spec body (`IBM Plex Sans`), and **`tabular-nums`** (`JetBrains Mono`) for product specs, dimensions, and pricing tables on small mobile screens.
- Subtle transitions and microinteractions honoring **`prefers-reduced-motion`**.
- Mobile-first responsive layout (`375px` mobile first, scaling cleanly to `768px` tablet and `1280px`–`1440px+` desktop).

### Build steps
1. Define design tokens: colours, typography (`next/font`), `tabular-nums`, spacing, radius, shadows, borders, focus states.
2. Create reusable buttons, inputs, selects, quantity controls, cards, dialogs, status indicators, spec tables, alerts, loaders, empty states.
3. Create global header/navigation/footer, mobile drawer, and authenticated customer/admin shell layouts.
4. Establish accessible keyboard/focus behaviour, ARIA landmarks, `prefers-reduced-motion` guards, and WCAG AA contrast.
5. Create responsive breakpoints and verify `375px` and `1280px+` viewports early.
6. Ensure all interactive controls have loading, disabled, success, and error states.

### Required public surfaces
- **Product Hub** with **six equal-weight division tiles** (`Labels & Stickers`, `Race & Event Numbers`, `MTB Boards`, `Stamps`, `Trophies`, `Laser-Cut Work`).
- **Live Work Gallery** organized and filterable by product family.
- **Product detail / configurator** surface.
- **Instant price calculator** accessible to public visitors.

---

# 7. Product catalogue and configurable product engine

**Goal:** Model six divisions without SKU duplication (`PRD.MD` §04).

### Build steps
1. Create the six canonical division records (`labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work`) with default DPI, bleed, and safe-margin metadata.
2. Build admin-managed, strictly **SKU-less** parameter-driven product records (`xero_account_code`, `xero_tax_type`, `pricing_formula_type`) under each division.
3. Define product parameters as configuration data:
   - Size/dimensions (`min_width_mm`, `max_width_mm`, `min_height_mm`, `max_height_mm`)
   - Material (`materials` JSONB with rate/multiplier)
   - Orientation (`portrait`, `landscape`, `square`, `custom`) & finishing options
   - Quantity & volume discount tiers (`pricing_tiers`)
4. Define validation rules and allowed values/ranges for each product.
5. Build a reusable configuration UI that renders from product metadata.
6. Ensure a single product represents many valid configurations without creating per-dimension SKUs.
7. Add template groups (`product_templates`) and connect templates to products/divisions.
8. Add per-placeholder fitting metadata (`design_placeholders`): `shrink_to_fit`, `tracking_min_em`/`tracking_max_em`, `min_font_size_pt`/`max_font_size_pt`, `max_lines`.
9. Build product-family gallery content (`gallery_items`) and examples of real work.

### Acceptance tests
- All six divisions are visible and navigable with equal hub weight.
- A product can be configured with valid parameter combinations.
- Invalid combinations (e.g., out-of-range dimensions) are rejected (`400`).
- Adding another size does not require creating a duplicate SKU.
- Admin can manage divisions, products, and templates via `/api/v1/admin/*` without code changes (§14).
- Product data can be extended without rewriting the catalogue UI.

---

# 8. Server-side pricing engine and instant calculator

**Goal:** Provide a trustworthy instant price for product, size, and quantity (`PRD.MD` §05).

### Build steps
1. Define a versioned/configurable pricing rule format (`pricing_formula_type`: `area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`).
2. Implement a pure, deterministic server-side pricing service (`POST /api/v1/pricing/calculate`).
3. Include product, dimensions, material, orientation, finishing, and quantity using only server-persisted product rules.
4. Apply automatic volume discounts from configured quantity floors (`pricing_tiers`).
5. Return per-unit price, discount savings, net subtotal, VAT amount, and VAT-inclusive total in consistent `numeric(12,2)` / integer-penny rounded format.
6. Show **VAT-inclusive totals clearly at a glance** alongside unit price and discount breakdown.
7. Recalculate in the UI as options change (light `150ms` debounce so the calculator feels instant).
8. Recompute and enforce exact pricing on the server at checkout (ignoring/rejecting client-supplied totals).
9. Snapshot `vat_rate`, `subtotal_net`, `discount_total`, `vat_amount`, `total_gross`, and configuration onto `orders` / `order_items`.
10. Add test fixtures for quantity thresholds (`99` vs `100`), boundary dimensions, invalid options, and penny rounding.

### Acceptance tests
- Changing size/quantity/options updates the displayed price immediately.
- Volume discount activates at the configured floor and not below it.
- Per-unit, net, VAT, and VAT-inclusive total values are consistent.
- Client-side tampering cannot alter the checkout amount.
- Historic orders retain the exact price and `vat_rate` snapshotted at purchase.

**Locked defaults (configurable in `app_settings` / DB):** `app_settings.currency_code = 'GBP'`, `app_settings.vat_rate = 0.20`, default `pricing_tiers` (`1–24: 0%`, `25–99: 10%`, `100–249: 18%`, `250–999: 28%`, `1000+: 35%`), `pricing_formula_type` per product, and `numeric(12,2)` / integer-penny rounding.

---

# 9. Web-to-print designer and artwork upload

**Goal:** Let customers create artwork strictly inside producible print zones (with a pre-checkout real-time proof preview) or upload finished files (`PRD.MD` §06).

### Designer capabilities
1. Load a `product_templates` record and its printable-zone geometry (`trim`, `bleed`, `safe_zone`).
2. Add/edit text using allowed bundled fonts and sizes.
3. Choose font family and colours.
4. Upload logos (`PNG`/`SVG`) into private storage.
5. Reposition, resize, and rotate elements (with both pointer drag and accessible keyboard controls).
6. **Hard print-area constraints:** clamp drag, resize, and rotation strictly inside printable bounds so unprintable artwork cannot be created.
7. Execute the **deterministic per-placeholder fitting solver** (`shrink_to_fit`, `tracking_min_em`/`tracking_max_em`, `min_font_size_pt`/`max_font_size_pt`, `max_lines`) identically in both the browser designer preview and the server print-file engine.
8. Show a **pre-checkout real-time proof preview** (`POST /api/v1/designs/preview-proof`) matching the selected configuration and dieline guides before checkout.
9. Save editable `design_json` + configuration to `saved_designs` in the customer's account.
10. Re-validate all bounds and fitting constraints on the server before saving or ordering.

### Upload capabilities
- Accept `PRD.MD`-listed formats: `PDF`, `SVG`, `AI`, `PNG` (up to `50 MB`).
- Validate **MIME type AND magic-byte/header integrity** (never rely on filename extension alone).
- Perform strict **SVG sanitization** before storage and rendering: strip `<script>`, inline event handlers (`onload`, `onclick`, etc.), external `href`/`xlink:href` entities, and unsafe `<foreignObject>` elements.
- Store uploaded files in private `artwork-uploads/{userId}/{uuid}.{ext}` and associate them with the customer/design/order.
- Record and return actionable validation/processing errors.

### Acceptance tests
- Elements cannot be placed, resized, or rotated outside the printable zone in UI or API (`400`).
- Placeholder text fitting follows configured `shrink_to_fit`, tracking, and min/max font bounds identically on client and server.
- Upload validator accepts valid `PDF`, `SVG`, `AI`, `PNG` and rejects spoofed binaries (`.exe`/`.html`) and unsafe SVG scripts.
- Pre-checkout preview reflects the saved design state accurately.
- Customer can save and reload `saved_designs` identically (`/designer?designId=...`).

**Locked defaults (configurable via `product_templates` / `design_placeholders`):** Template geometry and placeholder rules persisted in DB; bundled `.ttf`/`.otf` fonts (`@fontsource`/asset bundle); `50 MB` upload cap with magic-byte verification and SVG sanitization; shared TypeScript fitting solver across frontend and backend.

---

# 10. Proof versioning, change requests, and approval gate

**Goal:** Distinguish pre-checkout designer previews (§9) from **post-payment formal order proofs (`v1, v2...`)**, keep every revision auditable, and prevent unapproved files from entering production (`PRD.MD` §08).

### Build steps
1. After checkout payment is verified (§11), create the initial formal proof version (`v1`) in `proof_versions` from the frozen design/configuration snapshot (`source_snapshot`).
2. Store the rendered proof preview in the private `proofs` bucket and link it to `order_id` / `order_item_id`.
3. Allow the owning customer (or admin) to review the active proof version (`GET /api/v1/orders/:orderId/proofs`) with dimensions, bleed, and DPI specs.
4. Provide explicit actions to **Approve Proof** or **Request Changes** (or upload/attach CSV variable data on supported products, which generates a new pending proof revision with sample fitted rows).
5. On a change request, require a non-empty comment, set status to `'changes_requested'`, and create an immutable next version (`v2`, `v3`, ...) upon revision—marking prior unapproved versions `'superseded'`.
6. Never overwrite or delete earlier proof versions or files.
7. Record an append-only entry in `proof_approval_logs` capturing `order_id`, `proof_version_id`, `version_number`, `action`, `actor_user_id`, `comment`, and UTC timestamp.
8. Show active proofs and version state (`v1, v2...`) in the Customer Dashboard (§14).
9. Show proof approval state and `Ready-for-Production` status in the Admin Production Dashboard (§15).
10. **Hard Server-Side Approval Gate:** Lock `production_files` generation and downloads (`403`/`409 PROOF_NOT_APPROVED`) until the active `proof_versions` record has `status === 'approved'`. Customer proof approval unlocks `production_files` (`ready_for_production = true`) while **keeping `orders.stage = 'proof'`** until an Administrator explicitly advances `PROOF → PRODUCTION → COMPLETED`.
11. **Post-Approval Edit Invalidation:** If approved artwork, configuration, or CSV data is modified, automatically invalidate the prior proof approval for that item and generate a new pending proof version (`v(n+1)`), re-locking `production_files` until the new version is approved.

### Acceptance tests
- Proof versions increment (`v1 -> v2`) and remain retrievable.
- `proof_approval_logs` points to one exact `proof_version_id` and `version_number`.
- Change requests never overwrite history.
- No production output is generated or downloadable while proof is unapproved (`409`).
- Approval of `v1` never approves a subsequent `v2`; post-approval edits automatically invalidate prior approval and re-lock production files.
- Customer approval unlocks `ready_for_production = true` while keeping `stage = 'proof'` until Admin advances to `production`.

---

# 11. Order, payment, and checkout

**Goal:** Turn a configured and designed customer job into a paid, Xero-ready persisted order (`PRD.MD` §05, §14).

### Build steps
1. Implement `POST /api/v1/orders/checkout` creating an order in `stage = 'quote'`, `payment_status = 'unpaid'` using **server-recomputed** configuration, pricing, volume discount, and VAT.
2. Capture customer, `organization_id`, configuration, `saved_design_id` / `uploaded_artwork_path`, immutable price/VAT snapshot (`numeric(12,2)`), and sequential `order_number` + `invoice_number`.
3. Integrate **Stripe** (`Checkout Sessions` / `PaymentIntents`, `mode: 'payment'`, zero subscriptions/recurring billing) with per-attempt `idempotencyKey`.
4. Verify payment strictly via trusted server-side Stripe webhook (`POST /api/v1/webhooks/stripe`) using raw-body `stripe-signature` verification and idempotent `payment_events` (`stripe_event_id UNIQUE`).
5. Persist `stripe_session_id`, `stripe_payment_intent_id`, `payment_status` (`'unpaid' | 'paid' | 'failed' | 'refunded'`), `currency`, and verified amounts.
6. On `checkout.session.completed` / `payment_intent.succeeded`, atomically set `payment_status = 'paid'`, advance `stage` from `'quote'` through `'order' → 'artwork' → 'proof'`, and create the initial `v1` `proof_versions` snapshot (**without** unlocking `production_files`, which still require §10 proof approval).
7. Link order and invoice records to `customer_id` and `organization_id`.
8. Provide customer-scoped VAT invoice/receipt data (`GET /api/v1/orders/:id/invoice`, zero production file links).
9. Persist Xero-ready columns on `orders` (`invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, `xero_sync_status`) and `products`/`order_items` (`xero_account_code`, `xero_tax_type`).
10. Trigger `sendOrderConfirmed` and `sendProofReady` via `EmailService` (§16).

### Acceptance tests
- Final checkout amount matches authoritative server calculation (client price tampering ignored).
- Failed/cancelled payment stays `'unpaid'` / `'failed'`.
- Browser redirect alone cannot mark an order `'paid'`.
- Duplicate Stripe webhook delivery is safely ignored (`payment_events` idempotency).
- Verified payment transitions order to `'proof'` with `v1` proof created while keeping `production_files` locked until approval.
- Zero subscription or recurring billing objects are created.

**Locked defaults (configurable in `app_settings`):** Stripe Checkout (`mode: 'payment'`), idempotent `payment_events`, `currency = 'GBP'`, `vat_rate = 0.20`, `numeric(12,2)` precision, sequential `ORD-YYYYMMDD-NNNN` / `INV-YYYYMMDD-NNNN`, and Xero-ready `xero_payload` JSONB.

---

# 12. Server-side print-file generation engine

**Goal:** Produce actual high-resolution production-ready files exclusively on the server (`PRD.MD` §07, §13).

### Build steps
1. Enforce division-specific output specifications from DB (`divisions` / `products`):
   - `labels_stickers`: `300 DPI`, `3 mm` bleed, `2 mm` safe margin (High-res PDF + PNG)
   - `race_event_numbers`: `300 DPI`, `3 mm` bleed, `5 mm` safe margin (High-res PDF + PNG per row)
   - `mtb_boards`: `300 DPI`, `5 mm` bleed, `8 mm` safe margin (High-res PDF + PNG per row)
   - `stamps`: `600 DPI`, `0 mm` bleed, `2 mm` safe margin (Monochrome/high-res PDF + PNG)
   - `trophies`: `300 DPI`, `2 mm` bleed, `4 mm` safe margin (High-res PDF + PNG)
   - `laser_cut_work`: `300 DPI`, `2 mm` bleed, `3 mm` safe margin (Vector-path PDF + PNG preview)
2. Implement server-side Node.js rendering service using **`@resvg/resvg-js`** (exact 300/600 DPI PNG) and **`pdfkit` (`svg-to-pdfkit`) / `pdf-lib`** (vector PDF with exact physical dimensions + `2 * bleed_mm` and crop/trim marks) — zero headless browser dependency.
3. Bundle deterministic **`.ttf`/`.otf` font files** inside the API deployment artifact (never rely on OS-installed fonts) and configure **Vercel serverless `maxDuration` and memory limits** for batch PDF/PNG rendering.
4. Take the immutable approved proof snapshot (`source_snapshot`) as input and run the shared fitting solver.
5. Store generated outputs in the **private, admin-only `production-files` bucket** and record metadata + **`checksum_sha256`** in `production_files`.
6. Record generation status, timestamps, output metadata, and structured errors.
7. Enforce the canonical naming convention and order-based directory structure:
   `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`
   (mapping directly to `OrderID_ProductType_Date_Output`, e.g., `orders/ORD-20260315-0042/ORD-20260315-0042_labels_stickers_20260315_print.pdf`).
8. Provide authorized admin-only signed URL download (`<= 300s` TTL) from the order record.
9. Enforce the hard proof approval gate (`assertProofApproved`) on the server before every generation and download call.

### Acceptance tests
- Approved Stamp order generates 600 DPI / 0 mm bleed PDF + PNG; approved 300 DPI orders include exact configured bleed.
- Unapproved order cannot generate or download production files (`409`).
- Generated files record `checksum_sha256` and follow `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`.
- Generation errors are logged cleanly and retries are idempotent/safe.

**Locked defaults (stored in `divisions` / `products` DB tables):** `@resvg/resvg-js` + `pdfkit`/`pdf-lib`, bundled `.ttf`/`.otf` fonts, Vercel `maxDuration`/memory sizing, `300`/`600 DPI` & bleed specs per `division_slug`, and `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` naming.

---

# 13. CSV variable-data merge for race numbers and bulk jobs

**Goal:** Generate one personalized production-ready artwork file per CSV row on the server (`PRD.MD` §07).

### Build steps
1. Add CSV upload/import (`POST /api/v1/orders/:orderId/items/:itemId/csv`) for variable-data divisions (`race_event_numbers`, `mtb_boards`, `trophies`, etc.).
2. Parse RFC 4180 CSVs server-side via **`csv-parse`** and validate headers against template variable placeholder keys and ordered quantity/batch rules.
3. **CSV formula-injection sanitization:** neutralize/sanitize leading formula prefixes (`=`, `+`, `-`, `@`) on all imported cells before storage, preview, or rendering.
4. **CSV-to-proof revision hook:** attaching or replacing a CSV on an unapproved order item automatically generates/updates a pending `proof_versions` revision (e.g., `v2`, superseding prior unapproved versions) with sample fitted row previews (e.g., rows 1–3) so the customer reviews and approves the actual merged layout before `production_files` unlock (and modifying a CSV after approval invalidates prior approval per §10).
5. Apply the shared **per-placeholder fitting solver** (`shrink_to_fit`, `tracking_min_em`/`tracking_max_em`, `min_font_size_pt`/`max_font_size_pt`) individually to every row's values.
6. Generate **one high-res PDF & PNG per valid CSV row** server-side upon proof approval.
7. **Row-level validation & error reporting:** report invalid rows (missing required values or text still exceeding bounds at `min_font_size_pt` + `tracking_min_em`) with exact row numbers and field errors without silently corrupting valid outputs.
8. Store per-row files using **4-digit zero-padded row naming**:
   `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_row0001_print.pdf` (and `.png`), and bundle all row outputs into `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_batch.zip` via **`archiver`**.
9. Expose individual and ZIP outputs strictly to authenticated `admin` users after proof approval.

### Acceptance tests
- Attaching a CSV creates/updates a pending proof revision with sample fitted rows before production files unlock.
- A valid 10-row CSV produces 10 distinct PDF+PNG outputs (`row0001`..`row0010`) + 1 `batch.zip` under `orders/{OrderID}/`.
- Long variable text (e.g., long rider/runner name) shrinks and tracks within placeholder bounds without clipping.
- Formula-injection payloads (`=CMD|...`) are safely neutralized; invalid rows return exact row-number errors.
- Processing runs 100% server-side and outputs remain inaccessible to customers.

**Locked defaults:** `csv-parse` + `archiver`, `=`, `+`, `-`, `@` formula sanitization, 4-digit zero-padded `row0001_print.pdf` + `batch.zip` naming, row-level error reporting, and mandatory CSV-to-proof revision before production unlock.

---

# 14. Customer account and dashboard

**Goal:** Give customers a complete view of their own jobs and make repeat ordering simple (`PRD.MD` §09, §10).

### Required modules (all 6 mandatory per `PRD.MD` §10)
1. **Account and profile status** (manage profile, organization/billing info, settings).
2. **Active proofs and their version status** (`v1, v2...`, review proof preview, approve proof, or submit change requests).
3. **One-click reorder of past jobs** (`POST /api/v1/orders/:id/reorder` cloning `saved_design_id`/config into a new order with fresh server-recalculated pricing & current product rules).
4. **Order history with current status** (`Quote → Order → Artwork → Proof → Production → Completed` stepper).
5. **Saved designs and their configuration** (inspect specs/dimensions/material and reload into `/designer` or reorder).
6. **Downloadable invoices / receipts** (VAT-inclusive invoice/receipt view & download).

### Build steps
- Implement profile/organization settings pages (`GET`/`PATCH /api/v1/me`).
- Implement customer-scoped dashboard summary (`GET /api/v1/customer/dashboard`), order list, and order detail (`GET /api/v1/customer/orders`, `/orders/:id`).
- Implement proof review, CSV upload/preview, approval, and change request (`/orders/[id]/proofs`).
- Implement saved design list/detail and designer hydration (`/designer?designId=...`).
- Implement one-click reorder from past orders with current validated server pricing (never stale historical prices).
- Implement customer-scoped VAT invoice/receipt views (`/orders/[id]/invoice`).
- **HARD EXCLUSION:** Explicitly exclude `production_files` records, storage paths, signed URLs, and internal production notes from all customer API payloads and UI components, and isolate every query to `req.user.id` / `req.user.organizationId`.

### Acceptance tests
- All 6 required §10 modules are present, responsive (`375px` & `1440px`), and functional.
- Customer A cannot see Customer B's orders, designs, proofs, or invoices.
- Customer API responses and UI never contain `production_files` paths or signed URLs.
- Reorder reuses saved artwork/configuration and applies current validated pricing and volume discounts.

---

# 15. Production dashboard and job pipeline

**Goal:** Give staff one internal source of truth from quote through completion (`PRD.MD` §11).

### Required pipeline

`QUOTE → ORDER → ARTWORK → PROOF → PRODUCTION → COMPLETED`

### Required dashboard capabilities
1. Searchable job database (`GET /api/v1/admin/orders`).
2. Filters by status (`stage`), customer (name/email), date range (`dateFrom`/`dateTo`), product division (`division_slug`), and archived status.
3. **`Ready-for-Production` indicator** per order: computed strictly as **`payment_status === 'paid' AND latest_proof.status === 'approved'`** (green unlocked badge vs. amber awaiting proof approval).
4. Download high-resolution PDFs/PNGs and per-row CSV batch ZIPs from the order record (`GET /api/v1/admin/orders/:id/files/:fileId/download` — disabled/blocked with `409` until proof is approved).
5. Advance jobs through the validated pipeline state machine (`PATCH /api/v1/admin/orders/:id/stage`). Customer proof approval unlocks `production_files` (`ready_for_production = true`) while keeping `stage = 'proof'`; Admin explicitly advances `PROOF → PRODUCTION → COMPLETED` (triggering status/completion emails).
6. Reports & analytics (`/admin/analytics`, `GET /api/v1/admin/analytics`) for order totals, revenue, and product-family throughput, plus **Xero export (`GET /api/v1/admin/export/xero`)**.
7. Archive completed work (`POST /api/v1/admin/orders/:id/archive`) for fast retrieval on repeat and event orders.
8. Admin catalog/template management (`/admin/catalog`) and user role management (`/admin/users`).

### Build steps
- Create role-guarded `/admin` layout and navigation (never exposed to `customer` or `public` users).
- Build searchable/filterable pipeline board & table with `Ready-for-Production` badges.
- Build order detail (`/admin/orders/[id]`) with customer, configuration, artwork, proof revisions/audit trail, payment, and production file downloads.
- Add validated stage-transition actions (blocking `proof -> production` unless proof is approved).
- Add reporting queries, date/division filters, Xero CSV/JSON export button, and archive toggle.

### Acceptance tests
- Admin can search and filter jobs using every required filter.
- `Ready-for-Production` badge turns unlocked only when `payment_status === 'paid'` AND `latest_proof.status === 'approved'`.
- Stage transitions are validated (`409` on invalid or unapproved `proof -> production`) and auditable.
- Admin can generate and download high-res PDF, PNG, and CSV batch ZIPs after approval.
- Reports calculate order totals, revenue, and division throughput consistently; Xero export produces valid CSV/JSON.
- Archived completed work remains searchable and retrievable.

---

# 16. Email notifications and operational feedback

**Goal:** Notify customers reliably about the events required by `PRD.MD` §13.

Required notification categories:
- Order updates.
- Proof status.
- Completion alerts.

### Build steps
1. Implement the `EmailService` abstraction (`src/modules/notifications/email.service.ts`) with **Resend HTTP API** (`RESEND_API_KEY`) for production and **`ConsoleAndDbEmailAdapter`** for local/test execution.
2. Define the 6 canonical event templates and triggers: `sendOrderConfirmed`, `sendProofReady`, `sendChangeRequested`, `sendProofApproved`, `sendStatusChanged`, `sendOrderCompleted`.
3. Deliver notifications non-blockingly on the server.
4. Record every delivery attempt, status, provider message ID, and error in `notification_logs`.
5. Enforce idempotency on webhook/job retries so duplicate events never spam customers.
6. Ensure email links point to authenticated, role-scoped pages (never exposing `production_files`).

### Acceptance tests
- All 6 required events trigger the expected notification and log to `notification_logs`.
- Failed delivery is recorded clearly without crashing order/webhook transactions.
- Duplicate Stripe webhook or job retry does not send duplicate emails.
- Email payloads and links never expose private `production_files`.

**Locked defaults:** `EmailService` interface with Resend HTTP adapter (`RESEND_API_KEY` + configured sender identity) and `ConsoleAndDbEmailAdapter` writing to `notification_logs`, non-blocking delivery, and webhook/job idempotency guards.

---

# 17. Reports, archive, and accounting-ready data

**Goal:** Meet internal reporting, archive retrieval, and Xero-ready accounting requirements (`PRD.MD` §05, §11, §14).

### Required reports & exports
- Order totals (by period and pipeline stage).
- Revenue (ex-VAT net and VAT-inclusive gross).
- Product-family throughput across the 6 `division_slug` families.
- **Xero-ready accounting export (`GET /api/v1/admin/export/xero`)** in CSV and JSON formats.

### Build steps
1. Define UTC metric formulas and date-range query boundaries (`dateFrom`/`dateTo`).
2. Implement admin-only analytics (`GET /api/v1/admin/analytics`).
3. **Payment & refund state revenue rules:** filter revenue metrics cleanly by `payment_status` — include `'paid'` orders, exclude `'unpaid'` and `'failed'` quotes/abandoned checkouts, and track/net `'refunded'` orders explicitly so reported net/gross revenue stays accurate.
4. Archive completed work (`is_archived` via `POST /api/v1/admin/orders/:id/archive`) while preserving immutable specs, proof history, and design links for repeat/event retrieval.
5. Structure `orders` (`invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, `xero_sync_status`) and `products`/`order_items` (`xero_account_code`, `xero_tax_type`) in `numeric(12,2)` for clean Xero export.
6. Implement `GET /api/v1/admin/export/xero` behind a `XeroSyncAdapter` interface so full Xero OAuth2 API sync can be switched on later without schema changes (§14).

Do not implement full Xero OAuth2 API synchronization as mandatory scope; `PRD.MD` asks for a Xero-ready data shape and future-ready integration path.

---

# 18. Quality assurance and PRD acceptance testing

Run these tests as a minimum release gate (`PRD.MD` §16 Testing Checklist).

| PRD §16 test | Expected result |
|---|---|
| Signup & login | Visitor can register/login securely via Bearer JWT; RBAC `401`/`403` enforced |
| Product configuration & live pricing | Valid parameter combinations configure product and live price updates across all 6 divisions |
| Volume-discount calculation | Configured quantity floors (e.g., `99` vs `100`) apply discount automatically and VAT-inclusive totals match |
| Designer — print-area constraints | Artwork cannot escape trim/bleed/safe printable zones in UI or API; shared fitting solver clamps text |
| Proof versioning & approval gate | `v1 -> changes_requested -> v2 -> approved` retained; audit logs recorded; unapproved download blocked (`409`); post-approval edits invalidate prior approval |
| Print-file & CSV merge output | Server creates 300/600 DPI PDF+PNG (`orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}`) and per-row CSV `row0001_print.pdf` + `batch.zip` |
| Reorder flow | Saved artwork/configuration reused cleanly (`POST /api/v1/orders/:id/reorder`) with current validated pricing |
| Admin pipeline & file download | Search/filter, `Ready-for-Production` indicator, `Quote -> Completed` transitions, PDF/ZIP download, analytics, Xero export, and archive work end-to-end |
| Responsive mobile & desktop | All required flows pass cleanly at `375px` mobile, `768px` tablet, and `1280px`–`1440px` desktop |
| Error handling & edge cases | Invalid dimensions, bad MIME/magic-byte uploads, unsafe SVG, CSV formula injection/row errors, overflow text, duplicate webhooks, and unauthorized access handled cleanly |

### Additional security tests
- Customer-to-customer isolation (`Customer A` cannot read `Customer B` orders, designs, proofs, or invoices).
- Customer-to-admin boundary (`customer` calling `/api/v1/admin/*` receives `403`).
- Customer `production_files` exclusion (never returned in customer APIs, signed URLs, or UI).
- Direct Bearer API authorization (`401` without valid JWT).
- Invalid Stripe webhook signature rejection (`400`) and duplicate webhook idempotency (`payment_events`).
- Forged client price/discount ignored on checkout.
- Proof-version mismatch and post-approval edit invalidation.
- File upload magic-byte spoofing rejection, SVG sanitization (`<script>`, `on*`, external `href`, `<foreignObject>`), and CSV formula-injection sanitization (`=`, `+`, `-`, `@`).
- Expired/invalid session handling.

### Release gate
Do not mark a feature or `artifact.md` step complete just because a page renders or tests are mocked/skipped. Verify the complete flow, backend persistence, role restrictions, error handling, and real passing tests after the final edit.

---

# 19. Performance, responsive validation, and polish

### Performance
- Optimize image and artwork previews (`next/image`, minimal blocking scripts, fast LCP on `/` and `/products/[slug]`).
- Paginate/search large order and gallery datasets.
- Run heavy print/CSV work server-side with configured Vercel `maxDuration` and memory limits.
- Show progress/status for long-running jobs.
- Avoid loading production assets into customer pages.

### Responsive validation
Test at least:
- Narrow mobile viewport (`375px`).
- Typical mobile viewport (`390px`–`430px`).
- Tablet (`768px`).
- Desktop (`1280px`–`1440px+`).

Check:
- Navigation and 6-division product hub.
- Product configuration and instant calculator (`tabular-nums`).
- Designer controls and pre-checkout proof preview.
- Checkout and post-order proof review/approval.
- Customer dashboard (all 6 modules).
- Admin searchable table, order detail, analytics, and Xero export.

### UX states
Every async operation should have:
- Loading/progress.
- Success confirmation.
- Recoverable error.
- Empty state.
- Disabled/ineligible state with explanation.

---

# 20. Deployment and handover

### Deployment requirements
1. Create/use a **new Vercel account** for this assignment (`web-to-print-frontend` and `web-to-print-api`).
2. Create/use a **new Supabase project** (Postgres, Auth, Storage).
3. Configure environment variables in deployment settings (`.env.example` committed only).
4. Never commit `.env` files, `SUPABASE_SERVICE_ROLE_KEY`, Stripe secrets, or Resend keys.
5. Configure HTTPS, strict `ALLOWED_ORIGINS` CORS, and production auth callback URLs.
6. Configure private cloud storage (`artwork-uploads`, `proofs`, `production-files`) and RLS access policies.
7. Configure Stripe payment webhooks against the deployed API URL.
8. Configure Resend email provider.
9. Run ordered SQL migrations and idempotent seed script against the new Supabase project.
10. Deploy and verify public/customer/admin flows in the live environment.

### Mandatory handover (§15)
- Public deployed URL (Frontend & API health URL).
- Customer test credentials.
- Admin test credentials.
- Database/schema documentation.
- Clean, commented source code (`web-to-print-api` and `web-to-print-frontend`).
- Environment variable names/documentation (never secret values).
- Deployment/setup instructions.
- Test summary and known limitations.
- Decision log for any `PRD.MD` ambiguity.

---

# 21. Recommended implementation order and milestone gates

Build in small vertical slices strictly following `artifact.md` Phases 0–9 (Steps 0.1–9.3). Do not build all screens first and postpone the backend.

| Milestone | `artifact.md` Phase / Steps | Scope | Must be working before moving on |
|---|---|---|---|
| M0 | Phase 0 (Steps 0.1–0.3) | Repository audit (§1), `web-to-print-api` + `web-to-print-frontend` scaffolds, fresh Supabase project, shared domain contracts, decision log | Both repos typecheck/build; Supabase & 3 private buckets verified |
| M1 | Phase 1 (Steps 1.1–1.4) | Ordered SQL migrations, RLS, seed data, Bearer-token auth, roles (`public`/`customer`/`admin`), RBAC & mobile-first auth shell | Secure visitor/customer/admin boundaries and RLS isolation verified |
| M2 | Phase 2 (Steps 2.1–2.2) | Boutique-Industrial design system (`tabular-nums`, `prefers-reduced-motion`), public shell, 6-division catalogue & live work gallery | Responsive public browsing across 6 equal-weight division tiles |
| M3 | Phase 3 (Steps 3.1–3.2) | SKU-less product configuration, authoritative server pricing, volume discounts, VAT display & instant live calculator | Valid configuration and accurate server-calculated live price |
| M4 | Phase 4 (Steps 4.1–4.2) | In-browser designer, printable-zone constraints, shared fitting solver, magic-byte/SVG-sanitized uploads & **pre-checkout real-time proof preview** | Editable/uploaded artwork constrained to print area; preview matches fitting math |
| M5 | Phase 5 (Steps 5.1–5.2) | Transactional Stripe checkout, idempotent `payment_events` webhooks, Xero-ready order capture, **initial `v1` order proof creation**, VAT receipts & emails | Verified payment transitions `quote -> order -> artwork -> proof (v1)`; zero subscriptions |
| M6 | Phase 6 (Step 6.1) | **Post-order proof versioning (`v1, v2...`)**, change requests, audit logs, edit invalidation & **hard approval gate** | Auditable approval unlocks `ready_for_production = true` (keeping `stage = 'proof'`) while unapproved blocks `409` |
| M7 | Phase 6 (Steps 6.2–6.3) | Server-side print-file generation (`@resvg/resvg-js` + `pdfkit`/`pdf-lib`, bundled fonts, 300/600 DPI + bleed), CSV merge (`row0001_print.pdf` + `batch.zip`) + CSV-to-proof revision hook, and **Frontend proof review / CSV upload / approval UX** | Server-generated PDF/PNG & per-row CSV outputs under `orders/{OrderID}/` and customer proof/CSV/approval UI verified |
| M8 | Phase 7 (Steps 7.1–7.2) | Customer dashboard (all 6 mandatory §10 modules) and one-click reorder with live price recalculation | All 6 customer modules functional; `production_files` completely excluded |
| M9 | Phase 8 (Steps 8.1–8.2) | Admin production console, `Ready-for-Production` badge, `PROOF → PRODUCTION → COMPLETED` transitions, secure downloads, analytics, Xero export & archive | Full staff pipeline, payment/refund-accurate reports, Xero export, and secure downloads |
| M10 | Phase 9 (Steps 9.1–9.3) | §16 QA checklist, security & responsive audit (`375px`/`768px`/`1440px`), fresh Vercel/Supabase deployment & §15 handover | All §16 tests pass on live URLs and §15 deliverables complete |

Milestones may overlap only when dependencies in `artifact.md` are satisfied. In particular, checkout (M5) cannot complete before authoritative pricing (M3), and production file generation/unlocking (M7/M9) cannot bypass post-order proof approval (M6).

---

# 22. Feature status tracker

Update this section and `docs/progress-log.md` only after the corresponding `artifact.md` step passes its Verification / Done Gate. Never mark an item Done without meeting its acceptance criteria and tests.

| Feature | PRD section | Status | Evidence / notes |
|---|---|---|---|
| Six-division catalogue | §04 | Done | 6 canonical divisions & 12 gallery items seeded (`npm run seed`), served via `GET /api/v1/divisions` & `GET /api/v1/gallery` (`tests/catalog.test.ts`), and rendered via equal-weight `/` Product Hub, `/divisions/[slug]`, and filterable `/gallery` + zoom modal (`tests/catalog-storefront.test.ts` + live Chrome `375px`/`1440px` pass) |
| Parameter-driven product configuration | §04 | Done | 12 SKU-less products, 60 tiers, 6 templates, and 21 placeholder rules exposed via `/api/v1/products/:slug` (`tests/catalog.test.ts`) and configurable live on `/products/[slug]` & `/calculator` (`tests/pricing-configurator.test.ts` + live Chrome) |
| Instant pricing | §02, §05 | Done | Authoritative server pricing (`POST /api/v1/pricing/calculate`, `tests/pricing.test.ts`) + `150ms` debounced `/calculator` & `/products/[slug]` UI displaying ex/inc VAT totals, Net/VAT breakdown, inline server errors, and mobile sticky price bar |
| Automatic volume discounts | §05 | Done | Tier-floor discount calculation (`25+`, `100+`, `250+`, `1000+`), `next_tier` hints (`tests/pricing.test.ts`), and interactive unlock progress meter + clickable tiers verified live |
| VAT-inclusive checkout totals | §05 | Done | `POST /api/v1/orders/checkout`, `GET /api/v1/orders/:id/invoice`, `/checkout` authoritative breakdown (`tabular-nums`), `/checkout/success`, `/checkout/cancel`, and printable `/orders/[id]/invoice` verified (`tests/checkout-webhook.test.ts` 5/5 + `tests/checkout-receipt.test.ts` 4/4 + live Chrome `375px`/`1440px`) |
| PCI-compliant payment integration | §05 | Done | Transactional Stripe Checkout Session (`mode: 'payment'`) + raw-body HMAC `POST /api/v1/webhooks/stripe` (`payment_events` replay guard, `stage = 'proof'`, `v1` proof creation, 0 `production_files`) + frontend `/checkout` & live webhook-driven `UNPAID -> PAID` confirmation verified (`tests/checkout-webhook.test.ts` + live Chrome) |
| Xero-ready export & accounting shape | §05, §14 | Done | `buildXeroSalesInvoicePayload` (`xero-payload.ts`) snapshots ACCREC Sales Invoice JSONB onto `orders`/`order_items`, and `GET /api/v1/admin/export/xero` (`XeroSyncAdapter` / `LocalXeroExportAdapter`, `xero-export.service.ts`) exports paid/refunded CSV & JSON accounting lines excluding unpaid/failed orders with OWASP CSV formula neutralization (`tests/checkout-webhook.test.ts` + `tests/admin-pipeline.test.ts`) |
| In-browser designer | §06 | Done | Interactive `/designer` scaled millimetre SVG workspace (`designer-canvas.tsx`, `designer-inspector.tsx`, `proof-preview-modal.tsx`) + pure client-side `fitPlaceholderText`/`clampElementInsideSafeBounds` matching backend `fitting.service.ts`/`bounds-validator.ts`, saved design reload (`/designer?designId=...`), and finished artwork uploader verified (`tests/designer-studio.test.ts` 5/5 + live Chrome `375x812`/`1440x900`) |
| Printable-zone constraints | §06 | Done | Pure `validateDesignerDocumentBounds` (`bounds-validator.ts`) enforces bleed/trim/`safe_margin_mm` rotated bounding boxes, required placeholders, and shrink-to-fit text limits (`tests/designer.test.ts` 11/11 passed) |
| Finished artwork uploads | §06 | Done | `POST /api/v1/designs/upload-artwork` validates MIME + magic bytes + 50 MB limit for `PDF`/`SVG`/`AI`/`PNG`, sanitizes SVG (`<script>`, `<!DOCTYPE>`, `on*`, `<foreignObject>`, external refs), and stores privately in `artwork-uploads/{userId}/{uuid}.{ext}` (`tests/designer.test.ts`) |
| Server PDF/PNG generation | §07 | Done | 100% server-side vector PDF (`pdfkit` + `svg-to-pdfkit`) and 300/600 DPI PNG (`@resvg/resvg-js`) generator (`src/modules/production/print-engine.service.ts`) with bundled `.ttf` assets (`assets/fonts/*.ttf`), Vercel runtime config (`vercel.json`), strict `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` naming, `checksum_sha256`, and `assertProofApproved` (`tests/print-csv-engine.test.ts`) |
| CSV variable-data merge | §07 | Done | `POST /api/v1/orders/:orderId/items/:itemId/csv` (`csv-merge.service.ts`) enforces RFC 4180 parsing (`csv-parse`), `=`, `+`, `-`, `@` formula sanitization, row-level `422` validation errors, `fitPlaceholderText` shrink/tracking per row, CSV-to-proof revision hook, and approved per-row PDF/PNG + `archiver` `batch.zip` (`tests/print-csv-engine.test.ts`) |
| Proof versioning and approval logs | §08 | Done | Backend `GET/POST /api/v1/orders/:orderId/proofs*`, `0005_proof_audit_actions.sql`, post-approval edit invalidation (`tests/proof-gate.test.ts` 5/5) + Frontend `/orders/[id]/proofs` (`ProofReviewWorkspace`, `proofsApi`, version tabs `v1..vn`, signed preview, CSV merge preview rows 1-3 + row-level validation UI, change-request & designer `v(n+1)` flow, confirmation checkbox gate, audit timeline; `tests/proof-review.test.ts` 5/5 + `next build` + live HTTP/SSR E2E) |
| Approval gate for production files | §08 | Done | Hard server-side gate (`src/modules/production/approval-gate.ts`: `getOrderApprovalGateStatus`, `assertProofApproved`) enforces `payment_status === 'paid'`, latest active proof `status === 'approved'`, and matching `proof_approval_logs` entry, throwing `409 PROOF_NOT_APPROVED` when unapproved or invalidated after edits (`tests/proof-gate.test.ts`) |
| Authentication and customer accounts | §09 | Done | Backend auth (`/api/v1/auth/*`, `/api/v1/me`) & DB-resolved RBAC verified (`tests/auth-rbac.test.ts`); frontend `AuthProvider`, `HttpOnly` `/api/auth/session` BFF, Edge middleware, `/login`, `/signup`, `/forgot-password`, and `/dashboard`/`/admin` role guards verified (`tests/auth-shell.test.ts` + live HTTP E2E) |
| One-click reorder | §09, §10 | Done | Backend `POST /api/v1/orders/:id/reorder` clones items/saved design/artwork into a fresh `'quote'` order (`reordered_from_order_id`) with live server repricing & tier recalculation (`tests/customer-isolation.test.ts` 6/6); Frontend `/dashboard` reorder UI with optional quantity adjustment, live repricing, and Stripe Checkout redirect (`tests/customer-dashboard.test.ts`, `npm run build`) |
| Customer dashboard modules | §10 | Done | Backend `GET /api/v1/customer/dashboard`, `GET /api/v1/customer/orders`, and `GET /api/v1/customer/orders/:id` aggregate all 6 §10 modules with strict owner/org isolation and hard `production_files` exclusion (`tests/customer-isolation.test.ts` 6/6); Frontend `/dashboard` UI with all 6 modules (Account, Active Proofs, Reorder, Orders, Saved Designs, Invoices) verified passing TypeScript, ESLint, tests (37/37), and production build |
| Production dashboard and pipeline | §11 | Done | Backend `/api/v1/admin/orders`, `/orders/:id`, `PATCH /orders/:id/stage` (`evaluatePipelineStageTransition`), `GET /orders/:id/files/:fileId/download` (`<= 300s` signed URLs behind `assertProofApproved`), and `GET/PATCH /users*` (`tests/admin-pipeline.test.ts` 7/7) + Frontend `/admin` (`AdminPipelineWorkspace`), `/admin/orders/[id]` (`AdminOrderDossier`), `/admin/catalog` (`AdminCatalogManager`), and `/admin/users` (`AdminUsersManager`) verified (`tests/admin-console.test.ts` 5/5 + `next build` + live Chrome `375px`/`1440px`) |
| Reports and analytics | §11 | Done | Backend `GET /api/v1/admin/analytics` (`tests/admin-pipeline.test.ts` 7/7) + Frontend `/admin/analytics` (`AdminAnalyticsView`) displaying paid/refunded revenue, excluded non-paid totals, pipeline stage counts, division throughput, and Xero CSV/JSON export controls verified live |
| Archive | §11 | Done | Backend `POST /api/v1/admin/orders/:id/archive` & `?archived=true\|false` filtering (`tests/admin-pipeline.test.ts` 7/7) + Frontend `/admin` Active/Archive toggle & `/admin/orders/[id]` Archive Completed controls verified in live Chrome |
| Email notifications | §13 | Done | `EmailService` (`src/modules/notifications/email.service.ts`) wires all 6 canonical triggers (`order_confirmed`, `proof_ready`, `change_requested`, `proof_approved`, `status_changed`, `order_completed`) via Resend HTTP API + `ConsoleAndDbEmailTransport` + idempotent `notification_logs` persistence (`tests/checkout-webhook.test.ts`, `tests/proof-gate.test.ts`, `tests/admin-pipeline.test.ts`) |
| Responsive mobile/desktop UI | §12–13 | Done | Public storefront (`/`), `/divisions/[slug]`, `/gallery`, `/calculator`, `/products/[slug]`, `/designer`, `/checkout*`, `/orders/[id]/invoice`, `/admin*`, `/login`, `/signup`, and fixed mobile `Navbar` slide-over drawer verified in live Chrome across `375x812`, `768x1024`, and `1440x900` (`0` console/network errors); full build & `42/42` unit suite passed |
| New Vercel/Supabase deployment | §15 | In Progress | Phase 0.3 & 1.1 fresh Supabase project connected, 3 private buckets verified, and 0001–0005 schema + RLS applied cleanly; Step 9.2 verified zero `.env` or secret leaks across git history and `.next/static`; Vercel deployment scheduled in Step 9.3 |
| Documentation and handover | §15 | Done | Phase 9 Step 9.2 completed: both `web-to-print-api/README.md` & `web-to-print-frontend/README.md` updated (architecture, `/api/v1/*` API inventory, Bearer-JWT mobile-app readiness, `XeroSyncAdapter` switch-on path, env reference, local setup), plus `docs/architecture-decisions.md`, `docs/decisions.md`, `docs/prd-traceability.md`, and `docs/progress-log.md` |

---

# 23. Session handoff template (use at the end of every long chat)

Append/update a short entry in `docs/progress-log.md` using this format:

```md
## Session YYYY-MM-DD — [short task name]

### PRD scope
- Sections:
- artifact.md step(s):

### Repository state checked
- Existing implementation:

### Completed
- [ ] Feature/task:
- Files changed:

### Validation
- Commands run:
- Results:

### Decisions
- Approved:
- Pending:
- Assumptions documented:

### Known issues / risks
- 

### Next exact task
- 

### Do not redo
- Existing completed work and its locations:
```

At the start of the next session, the agent must read `docs/progress-log.md`, `AGENT.MD`, and the active step in `artifact.md` before continuing. The log is a handoff aid; `PRD.MD` remains the product source of truth.
