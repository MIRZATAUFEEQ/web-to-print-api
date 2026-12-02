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
