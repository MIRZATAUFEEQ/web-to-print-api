import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = path.resolve(__dirname, "../supabase/migrations");

const EXPECTED_MIGRATION_FILES = [
  "0001_identity_and_accounts.sql",
  "0002_catalog_and_pricing.sql",
  "0003_orders_designs_proofs_production.sql",
  "0004_rls_policies.sql",
  "0005_proof_audit_actions.sql",
] as const;

const ALL_18_TABLES = [
  "profiles",
  "organizations",
  "organization_members",
  "divisions",
  "products",
  "pricing_tiers",
  "product_templates",
  "design_placeholders",
  "gallery_items",
  "saved_designs",
  "orders",
  "order_items",
  "proof_versions",
  "proof_approval_logs",
  "production_files",
  "payment_events",
  "notification_logs",
  "app_settings",
] as const;

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--.*$/gm, "");
}

function readMigration(filename: string): string {
  const fullPath = path.join(MIGRATIONS_DIR, filename);
  return fs.readFileSync(fullPath, "utf8");
}

function extractPolicies(sql: string): Array<{
  name: string;
  table: string;
  body: string;
}> {
  const cleaned = stripSqlComments(sql);
  const policyRegex =
    /CREATE\s+POLICY\s+([a-zA-Z0-9_]+)\s+ON\s+([a-zA-Z0-9_.]+)([\s\S]*?);/gi;
  const policies: Array<{ name: string; table: string; body: string }> = [];

  let match: RegExpExecArray | null = policyRegex.exec(cleaned);
  while (match !== null) {
    const name = match[1];
    const table = match[2];
    const body = match[3];
    if (name && table && body !== undefined) {
      policies.push({
        name: name.toLowerCase(),
        table: table.toLowerCase(),
        body,
      });
    }
    match = policyRegex.exec(cleaned);
  }

  return policies;
}

describe("Supabase SQL migrations (0001-0005)", () => {
  it("keeps deterministic lexicographical migration ordering for 0001-0005", () => {
    expect(fs.existsSync(MIGRATIONS_DIR)).toBe(true);

    const files = fs
      .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
      .map((entry) => entry.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    expect(files).toEqual([...EXPECTED_MIGRATION_FILES]);
  });

  it("defines all 18 core application tables across 0001-0003 and enables RLS on all 18 in 0004", () => {
    const schemaSql = [
      readMigration("0001_identity_and_accounts.sql"),
      readMigration("0002_catalog_and_pricing.sql"),
      readMigration("0003_orders_designs_proofs_production.sql"),
    ]
      .map(stripSqlComments)
      .join("\n");

    const rlsSql = stripSqlComments(readMigration("0004_rls_policies.sql"));

    for (const table of ALL_18_TABLES) {
      const createTablePattern = new RegExp(
        `CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?public\\.${table}\\b`,
        "i"
      );
      expect(schemaSql, `Missing CREATE TABLE for public.${table}`).toMatch(
        createTablePattern
      );

      const enableRlsPattern = new RegExp(
        `ALTER\\s+TABLE\\s+public\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`,
        "i"
      );
      expect(rlsSql, `Missing ENABLE ROW LEVEL SECURITY for public.${table}`).toMatch(
        enableRlsPattern
      );
    }
  });

  it("uses numeric(12,2) for all monetary columns with zero float or real types", () => {
    const allSql = EXPECTED_MIGRATION_FILES.map((file) =>
      stripSqlComments(readMigration(file))
    ).join("\n");

    expect(allSql).not.toMatch(
      /\b(float|float4|float8|real|double\s+precision)\b/i
    );

    const catalogSql = stripSqlComments(
      readMigration("0002_catalog_and_pricing.sql")
    );
    expect(catalogSql).toMatch(/\bbase_setup_fee\s+numeric\(12,\s*2\)/i);
    expect(catalogSql).toMatch(/\bbase_unit_rate\s+numeric\(12,\s*2\)/i);

    const ordersSql = stripSqlComments(
      readMigration("0003_orders_designs_proofs_production.sql")
    );
    const requiredMoneyColumns = [
      "subtotal_net",
      "discount_total",
      "vat_amount",
      "total_gross",
      "unit_price_net",
      "line_total_net",
      "line_vat",
      "line_total_gross",
    ];

    for (const col of requiredMoneyColumns) {
      const colPattern = new RegExp(`\\b${col}\\s+numeric\\(12,\\s*2\\)`, "i");
      expect(ordersSql, `Column ${col} must use numeric(12,2)`).toMatch(
        colPattern
      );
    }

    expect(ordersSql).toMatch(/\bvat_rate\s+numeric\(5,\s*4\)/i);
  });

  it("enforces zero customer or anon policies on production_files and payment_events", () => {
    const rlsSql = readMigration("0004_rls_policies.sql");
    const policies = extractPolicies(rlsSql);

    const prodFilePolicies = policies.filter(
      (policy) => policy.table === "public.production_files"
    );
    expect(prodFilePolicies.length).toBeGreaterThan(0);
    for (const policy of prodFilePolicies) {
      expect(policy.body).toMatch(/\bTO\s+authenticated\b/i);
      expect(policy.body).toMatch(/\bpublic\.is_admin\(\)/i);
      expect(policy.body).not.toMatch(/\banon\b/i);
      expect(policy.body).not.toMatch(/\bcustomer_id\b/i);
      expect(policy.body).not.toMatch(/\bis_org_member\b/i);
    }

    const paymentEventPolicies = policies.filter(
      (policy) => policy.table === "public.payment_events"
    );
    expect(paymentEventPolicies).toHaveLength(0);
  });

  it("restricts the production-files storage bucket strictly to public.is_admin()", () => {
    const rlsSql = readMigration("0004_rls_policies.sql");
    const policies = extractPolicies(rlsSql);

    const storageProdPolicies = policies.filter(
      (policy) =>
        policy.table === "storage.objects" &&
        policy.body.includes("'production-files'")
    );

    expect(storageProdPolicies.length).toBeGreaterThanOrEqual(4);

    for (const policy of storageProdPolicies) {
      expect(policy.body).toMatch(/\bTO\s+authenticated\b/i);
      expect(policy.body).toMatch(/\bpublic\.is_admin\(\)/i);
      expect(policy.body).not.toMatch(/\banon\b/i);
      expect(policy.body).not.toMatch(/\bcustomer_id\b/i);
      expect(policy.body).not.toMatch(/\bis_org_member\b/i);
    }

    const combinedOps = storageProdPolicies.map((p) => p.body).join("\n");
    expect(combinedOps).toMatch(/\bFOR\s+SELECT\b/i);
    expect(combinedOps).toMatch(/\bFOR\s+INSERT\b/i);
    expect(combinedOps).toMatch(/\bFOR\s+UPDATE\b/i);
    expect(combinedOps).toMatch(/\bFOR\s+DELETE\b/i);
  });

  it("enforces secure signup trigger defaults and immutable proof approval logs", () => {
    const identitySql = stripSqlComments(
      readMigration("0001_identity_and_accounts.sql")
    );
    expect(identitySql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.handle_new_user\b/i);
    expect(identitySql).toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(identitySql).toMatch(/\bSET\s+search_path\s*=\s*public,\s*auth\b/i);
    expect(identitySql).toMatch(/'customer'/i);
    expect(identitySql).toMatch(/\bAFTER\s+INSERT\s+ON\s+auth\.users\b/i);

    const rlsSql = readMigration("0004_rls_policies.sql");
    const policies = extractPolicies(rlsSql);
    const logPolicies = policies.filter(
      (policy) => policy.table === "public.proof_approval_logs"
    );
    expect(logPolicies.length).toBeGreaterThan(0);
    for (const policy of logPolicies) {
      expect(policy.body).not.toMatch(/\bFOR\s+(UPDATE|DELETE|ALL)\b/i);
    }
  });
});
