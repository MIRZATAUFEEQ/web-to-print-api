# web-to-print-api

Authoritative REST/JSON backend service (`/api/v1/*`) for the **Digital Heroes Web-to-Print Platform**, serving all six manufacturing divisions (`labels_stickers`, `race_event_numbers`, `mtb_boards`, `stamps`, `trophies`, `laser_cut_work`) from one owned backend.

## Architecture Overview

- **Runtime & Type System:** Node.js 20+, Express 5, TypeScript (`strict: true`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `exactOptionalPropertyTypes`).
- **Validation & Security:** Zod request validation (`src/modules/*/*.schemas.ts`), `helmet` security headers (HSTS enabled in production), strict `ALLOWED_ORIGINS` CORS enforcement (wildcards disallowed in production), production `x-forwarded-proto` HTTPS enforcement, and Pino structured JSON logging with secret/PII redaction.
- **Database, Auth & Storage:** Fresh Supabase project with Postgres RLS isolation (`supabase/migrations/0001_identity_and_accounts.sql` through `0005_proof_audit_actions.sql`; see [docs/database-schema.md](./docs/database-schema.md)), Supabase Auth JWT verification (`requireAuth`, `requireAdmin`), and three **private** Storage buckets (`artwork-uploads`, `proofs`, `production-files`) accessed solely via short-lived signed URLs (`TTL <= 300s`).
- **Server-Side Print & Merge Engine:** Deterministic artwork rendering (`@resvg/resvg-js` rasterization + `pdfkit` / `svg-to-pdfkit` PDF assembly), bundled deterministic fonts (`assets/fonts/Inter.ttf`, `JetBrainsMono.ttf`, `SpaceGrotesk.ttf` included via `vercel.json`), CSV variable-data merge with formula-injection neutralization (`csv-parse`), SHA-256 checksums, ZIP batch packaging (`archiver`), and `OrderID_ProductType_Date_Output` naming.
- **Payments & Transactional Email:** Stripe Checkout Session creation + raw-body HMAC webhook processing (`checkout.session.completed`, `charge.refunded`), immutable pricing/VAT snapshot in `orders` & `order_items`, and Resend HTTP transactional email notifications.

## API Endpoints (`/api/v1/*`)

| Domain | Method & Path | Auth | Purpose |
| --- | --- | --- | --- |
| Health | `GET /api/v1/health` | Public | Service status & version heartbeat |
| Auth | `POST /api/v1/auth/signup`, `/login`, `/refresh` | Public | Email/password signup, Bearer token issuance & refresh |
| Auth | `POST /api/v1/auth/logout` | Bearer JWT | Sign out current session |
| Profile | `GET /api/v1/me`, `PATCH /api/v1/me` | Bearer JWT | Current user profile & organization metadata |
| Catalog | `GET /api/v1/divisions`, `GET /api/v1/products`, `GET /api/v1/products/:slug`, `GET /api/v1/gallery` | Public | Divisions, SKU-less configurable products, templates & Live Work Gallery |
| Pricing | `POST /api/v1/pricing/calculate` | Public | Authoritative unit/setup pricing, dimension factor, finishing & volume tiers |
| Designer | `POST /api/v1/designs/upload-artwork` | Bearer JWT | Validate & sanitize PNG/SVG/PDF/AI uploads into private `artwork-uploads` |
| Designer | `POST /api/v1/designs/preview-proof` | Bearer JWT | Server-rendered proof preview image via `@resvg/resvg-js` |
| Designer | `GET`, `POST`, `PATCH`, `DELETE /api/v1/designs`, `/:id` | Bearer JWT | Saved customer design CRUD (`user_id`-isolated) |
| Orders | `POST /api/v1/orders/checkout` | Bearer JWT | Recompute pricing, create pending order, return Stripe Checkout URL |
| Orders | `GET /api/v1/orders/:id/invoice` | Owner / Admin | Immutable order VAT receipt snapshot |
| Webhooks | `POST /api/v1/webhooks/stripe` | Stripe HMAC | Idempotent payment confirmation & refund reconciliation |
| Proofs & CSV | `GET /api/v1/orders/:orderId/proofs`, `POST /api/v1/orders/:orderId/proofs` | Owner / Admin | Proof version timeline (`v1`, `v2`...) & artwork-change regeneration |
| Proofs & CSV | `POST /api/v1/orders/:orderId/proofs/:proofId/request-changes`, `/approve` | Owner / Admin | Revision request or explicit approval gate required before production |
| CSV Merge | `POST /api/v1/orders/:orderId/items/:itemId/csv` | Owner / Admin | Variable-data CSV validation, sanitization & batch persistence |
| Customer | `GET /api/v1/customer/dashboard`, `/orders`, `/orders/:id` | Bearer JWT | Scoped 6-module dashboard summary, orders & tracking |
| Customer | `POST /api/v1/orders/:id/reorder` | Bearer JWT | Clone prior order items into a fresh checkout / design workflow |
| Admin Orders | `GET /api/v1/admin/orders`, `/orders/:id`, `PATCH /orders/:id/stage`, `POST /orders/:id/archive` | Admin | Pipeline board, stage progression & soft archive |
| Production | `POST /api/v1/admin/orders/:orderId/generate-print-files`, `GET /api/v1/admin/orders/:id/files/:fileId/download` | Admin | Trigger print/ZIP artifact generation & 300s signed download URLs |
| Admin Catalog | `POST`/`PATCH /api/v1/admin/divisions`, `/products`, `POST /api/v1/admin/templates` | Admin | Manage divisions, products & template placeholder zones |
| Admin Reports | `GET /api/v1/admin/analytics`, `GET /api/v1/admin/users`, `PATCH /users/:id/role`, `GET /export/xero` | Admin | Revenue/stage analytics, role management & Xero CSV/JSON export |

## Mobile-App Readiness (`PRD.MD` §14)

The API is designed as a stateless HTTP JSON backend ready for native mobile clients (React Native, Expo, iOS, Android) with zero web-session cookie coupling:
- Authentication uses standard `Authorization: Bearer <access_token>` Supabase JWTs across every protected route.
- CORS explicitly permits non-browser clients (requests without an `Origin` header) while enforcing the `ALLOWED_ORIGINS` allowlist for browser origins.
- All inputs and outputs use strict JSON payloads (plus multipart file uploads for `/designs/upload-artwork` and `/csv`) and canonical `{ error: { code, message } }` responses.
- Private files in `artwork-uploads`, `proofs`, and `production-files` are delivered via time-limited HTTPS signed URLs (`<= 300s`).

## Xero OAuth2 Switch-On Path (`PRD.MD` §14)

Accounting export is decoupled behind the `XeroSyncAdapter` interface in `src/modules/admin/xero-export.service.ts`:
- `orders` stores the immutable `xero_payload` JSON snapshot and `xero_export_status` (`pending` / `exported`), while each `order_items` row carries `xero_account_code` and `xero_tax_type`.
- Currently, `LocalXeroExportAdapter` formats sanitized Xero-compatible CSV & JSON payloads for `GET /api/v1/admin/export/xero`.
- To enable direct Xero OAuth2 API synchronization later without schema changes: implement a `XeroOAuth2SyncAdapter` satisfying `XeroSyncAdapter`, pass OAuth2 credentials via environment variables, and inject it via `AdminServiceDeps.xeroAdapter` or replace `defaultXeroSyncAdapter`.

## Environment Variables Reference

Copy `.env.example` to `.env` locally (never commit `.env` or any real secret keys):

| Variable | Scope | Purpose |
| --- | --- | --- |
| `NODE_ENV`, `PORT`, `LOG_LEVEL` | Server | Runtime environment (`development`/`test`/`production`), HTTP port, Pino log level |
| `ALLOWED_ORIGINS` | Security | Comma-separated origin allowlist (wildcards rejected in production) |
| `FRONTEND_BASE_URL` | Checkout / Email | Frontend origin used for Stripe success/cancel redirects and order email links |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase | Fresh Supabase project URL, anon key, and server-only service-role key |
| `DATABASE_URL` | Migrations | Direct/pooler Postgres connection string for `npm run migrate` |
| `SUPABASE_BUCKET_ARTWORK_UPLOADS`, `SUPABASE_BUCKET_PROOFS`, `SUPABASE_BUCKET_PRODUCTION_FILES` | Storage | Private bucket names for uploads, proofs, and production artifacts |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments | Stripe Checkout API key and webhook HMAC signing secret |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email | Resend API credential and verified sender address |
| `SEED_CUSTOMER_EMAIL`, `SEED_CUSTOMER_PASSWORD`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Seeding | Optional demo credentials for `npm run seed` (passwords required in production) |

## Local Setup, Migrations & Testing

1. Install dependencies and configure `.env`:
   ```bash
   npm install
   cp .env.example .env
   ```
2. Verify Supabase connectivity, run SQL migrations, verify RLS isolation, and seed baseline catalog data:
   ```bash
   npm run verify:supabase -- --ensure-buckets
   npm run migrate
   npm run verify:rls
   npm run seed
   ```
3. Run quality gates, build, and integration tests:
   ```bash
   npm run typecheck
   npm run lint
   npm run build
   npx vitest run --no-file-parallelism
   ```
   > On Windows with Node.js v24+, set `NODE_OPTIONS=--no-network-family-autoselection --dns-result-order=ipv4first` when running Supabase-backed tests so TLS handshakes prefer IPv4 cleanly.
4. Start the local API server (`http://localhost:4000`):
   ```bash
   npm run dev
   ```

## Production Deployment (Vercel + Fresh Supabase, `PRD.MD` §15)

1. Deploy `web-to-print-api` to a **brand-new Vercel account/project** (`vercel.json` routes all requests to `api/index.ts`, configures `maxDuration: 60` / `memory: 1024`, and bundles `assets/fonts/**`).
2. Configure all environment variables from the reference table above in **Vercel Project Settings** (with `NODE_ENV=production`, explicit HTTPS `ALLOWED_ORIGINS` matching the deployed `web-to-print-frontend` origin, `FRONTEND_BASE_URL`, fresh Supabase keys, real `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `RESEND_API_KEY`).
3. Register the Stripe webhook endpoint pointing to `https://<api-domain>/api/v1/webhooks/stripe` listening for `checkout.session.completed`, `payment_intent.succeeded`, `payment_intent.payment_failed`, and `charge.refunded`, then save the generated signing secret as `STRIPE_WEBHOOK_SECRET`.
4. Verify `GET https://<api-domain>/api/v1/health` returns `200 OK` and `GET https://<api-domain>/api/v1/divisions` returns all 6 divisions.
5. Deploy `web-to-print-frontend` to the same brand-new Vercel account with `NEXT_PUBLIC_API_BASE_URL=https://<api-domain>`, `NEXT_PUBLIC_SUPABASE_URL`, and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
