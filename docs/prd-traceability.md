# PRD Traceability Matrix — Digital Heroes Web-to-Print Platform

Maps `PRD.MD` (§01–§16 + §FIN) requirements to `artifact.md` phases and verified implementation evidence.

| PRD Section | Requirement Summary | Target Phase(s) | Status | Implementation & Verification Evidence |
| :--- | :--- | :--- | :--- | :--- |
| §01–§02 | Six divisions, owned transactional platform | Phase 0–2 | In Progress | Shared `DIVISION_SLUGS` contracts & architectural baseline in `web-to-print-api` & `web-to-print-frontend` |
| §03 | Three roles (`public`, `customer`, `admin`) | Phase 0–1 | In Progress | `USER_ROLES` / `ORG_ROLES` contracts defined in Phase 0; DB RLS & auth endpoints in Phase 1 |
| §04 | Parameter-driven, SKU-less catalogue & placeholder rules | Phase 0–2 | In Progress | `PlaceholderRule`, `ProductOrientation`, `PricingFormulaType` contracts defined in Phase 0 |
| §05 | Instant pricing, volume discounts, VAT, Stripe, Xero-ready | Phase 0, 3, 5 | In Progress | `PricingRequest` & `PricingBreakdown` contracts defined in Phase 0; raw-body Stripe webhook middleware wired in `src/app.ts` |
| §06 | Web-to-print designer, constraints, artwork upload | Phase 0, 4 | In Progress | `DesignerDocument` & `DesignerElement` contracts defined in Phase 0 |
| §07 | Server-side print files & CSV variable-data merge | Phase 6 | Not Started | — |
| §08 | Versioned proofs (`v1, v2...`), audit logs, approval gate | Phase 0, 6 | In Progress | `PROOF_STATUSES` & `ORDER_STAGES` contracts defined in Phase 0 |
| §09–§10 | Customer accounts, 6 dashboard modules, 1-click reorder | Phase 1, 7 | Not Started | — |
| §11 | Production dashboard pipeline, downloads, analytics, archive | Phase 8 | Not Started | — |
| §12 | Boutique-Industrial UI/UX (`375px` & `1280px+`, accent `#E84A27`) | Phase 0, 2 | In Progress | Design tokens (`src/styles/tokens.css`, `tailwind.config.ts`), `next/font`, primitives (`Button`, `Badge`, `Card`, `SpecTable`) in `web-to-print-frontend` |
| §13 | Technical stack, Bearer JWT, security, notifications | Phase 0–9 | In Progress | Express 5 + Zod + Pino + Helmet + CORS + Vitest + Next.js 15 App Router scaffolded |
| §14 | Extensible divisions, corporate accounts, mobile API, Xero | Phase 0–8 | In Progress | Versioned `/api/v1/...` API architecture + `ORG_ROLES` contract readiness |
| §15 | New Vercel + new Supabase, zero committed secrets | Phase 0, 9 | In Progress | `.gitignore` & `.env.example` in both repos; `verify-supabase.ts` ready for fresh Supabase verification |
| §16 | Full evaluation & testing checklist | Phase 9 | Not Started | Health, env, and contract tests passing (`tests/health.test.ts`) |
