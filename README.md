# web-to-print-api

Backend REST/JSON service (`/api/v1/...`) for the **Digital Heroes Web-to-Print Platform**.

## Baseline & Architecture
- **Runtime:** Node.js 20+ with TypeScript (`strict: true`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `exactOptionalPropertyTypes`).
- **Framework:** Express 5, Helmet, strict CORS allowlist, Zod validation, Pino structured JSON logging with redaction.
- **Database / Auth / Storage:** Supabase Postgres, Auth, and private Storage buckets (`artwork-uploads`, `proofs`, `production-files`).
- **Audit Baseline (2026-12-02):** Initialized from greenfield repository alongside sibling `../web-to-print-frontend`.

## Local Setup
1. Copy `.env.example` to `.env` and populate credentials from a **brand-new Supabase project** (never commit `.env`).
2. Install dependencies:
   ```bash
   npm install
   ```
3. Verify Supabase connectivity and private buckets:
   ```bash
   npm run verify:supabase -- --ensure-buckets
   ```
4. Run quality gates & local server:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run build
   npm run dev
   ```

## Endpoints (Phase 0)
- `GET /api/v1/health` — Returns `{ status: "ok", version: "v1", timestamp }`.
