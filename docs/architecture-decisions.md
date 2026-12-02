# Architecture Decisions & PRD Ambiguity Resolutions (§FIN)

This document records the canonical architectural and product decisions for the **Digital Heroes Web-to-Print Platform** across `web-to-print-api` (backend) and `web-to-print-frontend` (frontend), resolving ambiguities in `PRD.MD` per §FIN and `AGENT.MD` §1.5.

---

## 1. Repository & Stack Separation

- **Two Sibling Repositories:**
  - `web-to-print-api`: Node.js 20+ / TypeScript (`strict: true`), Express REST/JSON API (`/api/v1/...`), Supabase Postgres + Auth + Storage, server-side print-file & CSV variable-data engine, Stripe transactional checkout + webhooks, `EmailService`, and Xero-ready export.
  - `web-to-print-frontend`: Next.js (App Router) + React + TypeScript (`strict: true`) + Tailwind CSS storefront, Boutique-Industrial UI, Web-to-Print Designer, Customer Dashboard, and Admin Production Console.
- **Mobile-Client Readiness (§14):** All APIs live under `/api/v1/...` and authenticate via `Authorization: Bearer <jwt>` so web and future mobile clients share the exact same backend contracts.
- **Shared Contracts:** `web-to-print-api/src/contracts/domain.ts` and `web-to-print-frontend/src/types/domain.ts` are kept 100% identical.

---

## 2. Canonical Domain & §FIN Resolutions

| Area | Locked Canonical Decision | Rationale |
| :--- | :--- | :--- |
| **Six Divisions (`division_slug`)** | `labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work` | Exact match to PRD §01 & §04; extensible via DB rows without code changes (§14). |
| **User Roles** | `public`, `customer`, `admin` | Strict 3-role boundary (PRD §03); corporate ordering supported via `organizations` + `organization_members`. |
| **Pipeline Stages** | `quote` → `order` → `artwork` → `proof` → `production` → `completed` | Matches PRD §11 pipeline. Customer proof approval unlocks `production_files` while keeping `stage = 'proof'` until Admin advances to `production`. |
| **SKU-Less Catalogue** | Single `products` row per configurable family with `min/max_width_mm`, `min/max_height_mm`, `materials`, `finishing_options`, `orientations`, `pricing_formula_type` | Eliminates duplicate SKUs per dimension (PRD §04). |
| **Per-Division Print Specs** | `labels_stickers` (300 DPI, 3mm bleed, 2mm safe), `race_event_numbers` (300 DPI, 3mm bleed, 5mm safe), `mtb_boards` (300 DPI, 5mm bleed, 8mm safe), `stamps` (600 DPI, 0mm bleed, 2mm safe), `trophies` (300 DPI, 2mm bleed, 4mm safe), `laser_cut_work` (300 DPI, 2mm bleed, 3mm safe) | Stored in `divisions`/`products` DB configuration rather than hardcoded in UI. |
| **Pricing & VAT** | Server-authoritative calculation in integer pennies (`numeric(12,2)` DB columns); default `currency = 'GBP'`, `vat_rate = 0.20` via `app_settings`; volume discount tiers (`1-24: 0%`, `25-99: 10%`, `100-249: 18%`, `250-999: 28%`, `1000+: 35%`); immutable checkout snapshot | Prevents client price tampering and keeps historical invoices immutable. |
| **Payment Gateway** | Stripe Checkout / PaymentIntent (`mode: 'payment'`, zero subscriptions), raw-body `stripe-signature` verification, idempotent `payment_events` (`stripe_event_id UNIQUE`) | PRD §05 explicitly forbids recurring/subscription billing. |
| **Print-File & CSV Engine** | 100% server-side using `@resvg/resvg-js`, `pdfkit`/`pdf-lib`, bundled `.ttf`/`.otf` fonts, `csv-parse`, `archiver`; output path `orders/{OrderID}/{OrderID}_{division_slug}_{YYYYMMDD}_{Output}.{ext}` | Zero headless-browser dependency; predictable order directory and SHA-256 checksums. |
| **Storage Security** | 3 private Supabase Storage buckets: `artwork-uploads`, `proofs`, `production-files` (`production-files` is admin-only; never exposed to customers) | Enforces PRD §10 strict customer/admin separation. |
| **Xero-Ready Accounting** | Immutable financial + `xero_payload` JSONB columns on `orders`, `xero_account_code` & `xero_tax_type` on `products`/`order_items`, `GET /api/v1/admin/export/xero` + `XeroSyncAdapter` path | Ready for full Xero OAuth2 API activation later (PRD §05 & §14). |
| **Deployment (§15)** | Brand-new Supabase project + brand-new Vercel account; zero committed `.env` secrets | Compliance with PRD §15 deployment constraints. |
