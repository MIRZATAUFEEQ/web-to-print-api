# Supabase Database Schema & ERD Summary

Authoritative schema reference for **`web-to-print-api`** derived directly from ordered SQL migrations in `supabase/migrations/`:

1. `0001_identity_and_accounts.sql` — `profiles`, `organizations`, `organization_members`, `set_updated_at()`, `handle_new_user()` trigger
2. `0002_catalog_and_pricing.sql` — `divisions`, `products`, `pricing_tiers`, `product_templates`, `design_placeholders`, `gallery_items`
3. `0003_orders_designs_proofs_production.sql` — `saved_designs`, `orders`, `order_items`, `proof_versions`, `proof_approval_logs`, `production_files`, `payment_events`, `notification_logs`, `app_settings`
4. `0004_rls_policies.sql` — Postgres Row-Level Security (RLS) policies for all 18 application tables plus Storage bucket RLS (`artwork-uploads`, `proofs`, `production-files`)
5. `0005_proof_audit_actions.sql` — expands `proof_approval_logs.action` check constraint to `('approved', 'changes_requested', 'generated', 'invalidated')` and adds lookup indexes

## Entity-Relationship Diagram

```mermaid
erDiagram
    profiles ||--o{ organization_members : joins
    organizations ||--o{ organization_members : contains
    profiles ||--o{ saved_designs : owns
    organizations ||--o{ saved_designs : scopes
    profiles ||--o{ orders : places
    organizations ||--o{ orders : bills
    orders ||--o{ orders : reordered_from

    divisions ||--o{ products : groups
    divisions ||--o{ gallery_items : showcases
    products ||--o{ pricing_tiers : discounts
    products ||--o{ product_templates : defines
    product_templates ||--o{ design_placeholders : constrains
    products ||--o{ saved_designs : configures
    product_templates ||--o{ saved_designs : bases

    orders ||--o{ order_items : contains
    products ||--o{ order_items : models
    saved_designs ||--o{ order_items : references

    orders ||--o{ proof_versions : tracks
    order_items ||--o{ proof_versions : versions
    proof_versions ||--o{ proof_approval_logs : audits
    orders ||--o{ proof_approval_logs : logs

    orders ||--o{ production_files : produces
    order_items ||--o{ production_files : outputs
    proof_versions ||--o{ production_files : unlocks

    orders ||--o{ payment_events : reconciles
    orders ||--o{ notification_logs : notifies
```

## Key Schema & Security Invariants

- **SKU-Less Configuration (`0002`):** A single `products` row models continuous width/height bounds (`min_width_mm`/`max_width_mm`, `min_height_mm`/`max_height_mm`), `allowed_orientations`, `materials` JSONB, `finishing_options` JSONB, and `pricing_formula_type` (`area_tiered`, `unit_tiered`, `engraving_plate`, `cut_perimeter_area`).
- **Fixed-Precision Financial Totals (`0003`):** Monetary columns use `numeric(12,2)`, `vat_rate` uses `numeric(5,4)`, and `discount_percent` uses `numeric(5,2)` — zero IEEE-754 floats. Every `orders` row snapshots `order_number`, `invoice_number`, `subtotal_net`, `discount_total`, `vat_rate`, `vat_amount`, `total_gross`, `currency`, `xero_payload`, and `xero_sync_status` immutably.
- **Role & Ownership Enforcement (`0001`, `0004`):** `handle_new_user()` always assigns `profiles.role = 'customer'` and provisions a personal `organizations` row (`org_role = 'owner'`). RLS policies block anonymous reads on orders/designs/profiles, isolate Customer A from Customer B, deny `production_files` and `payment_events` to customers, and restrict admin mutations and `production-files` storage solely to `role = 'admin'` (or service-role).
- **Private Storage Buckets (all `public = false`, signed URL TTL `<= 300s`):**
  - `artwork-uploads`: customer raw uploads (`PDF`, `SVG`, `AI`, `PNG`); owning customer/org + admin
  - `proofs`: immutable `v1, v2...` preview renders; owning customer/org + admin
  - `production-files`: high-resolution 300/600 DPI PDFs/PNGs and CSV `batch.zip` artifacts; **admin-only** behind `assertProofApproved`
- **Audit & Idempotency (`0003`, `0005`):**
  - `proof_versions` enforces `UNIQUE (order_item_id, version_number)` so historical versions are never overwritten.
  - `proof_approval_logs` records append-only `('approved', 'changes_requested', 'generated', 'invalidated')` events with actor ID/email and UTC timestamp.
  - `payment_events` enforces `stripe_event_id UNIQUE` for idempotent Stripe webhook replay protection.
