import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client, type ClientConfig } from "pg";
import { env } from "../config/env";

interface SchemaMigrationRow {
  filename: string;
  checksum_sha256: string;
}

const SCHEMA_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename TEXT PRIMARY KEY,
  checksum_sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);
`;

/**
 * Determines whether TLS should be enabled for the Postgres connection.
 * Enables `rejectUnauthorized: false` for remote Supabase (`*.supabase.co`,
 * `*.pooler.supabase.com`) and all non-localhost hosts unless `sslmode=disable`.
 */
function resolveSslConfig(
  databaseUrl: string
): { rejectUnauthorized: boolean } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return { rejectUnauthorized: false };
  }

  const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
  if (sslMode === "disable") {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]";

  const isSupabaseHost =
    host.endsWith(".supabase.co") ||
    host.endsWith(".supabase.com") ||
    host.includes("pooler.supabase.com");

  if (!isLocalHost || isSupabaseHost) {
    return { rejectUnauthorized: false };
  }

  return undefined;
}

/**
 * Computes a deterministic SHA-256 hex checksum for a SQL migration file.
 */
function computeSha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Lists all `.sql` files in `supabase/migrations` sorted lexicographically.
 */
function listMigrationFiles(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }

  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Runs all pending SQL migrations against Postgres inside individual transactions
 * and verifies SHA-256 checksums for previously applied migrations.
 */
async function main(): Promise<void> {
  const databaseUrl = (env.DATABASE_URL ?? process.env["DATABASE_URL"])?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run SQL migrations");
  }

  const migrationsDir = path.resolve(__dirname, "../../supabase/migrations");
  const migrationFiles = listMigrationFiles(migrationsDir);

  if (migrationFiles.length === 0) {
    console.log("[INFO] No SQL migration files found in supabase/migrations.");
    return;
  }

  const ssl = resolveSslConfig(databaseUrl);
  const clientConfig: ClientConfig = {
    connectionString: databaseUrl,
    ...(ssl ? { ssl } : {}),
  };

  const client = new Client(clientConfig);
  await client.connect();

  try {
    await client.query(SCHEMA_MIGRATIONS_DDL);

    const appliedResult = await client.query<SchemaMigrationRow>(
      "SELECT filename, checksum_sha256 FROM public.schema_migrations ORDER BY filename ASC"
    );

    const appliedChecksums = new Map<string, string>(
      appliedResult.rows.map((row) => [row.filename, row.checksum_sha256])
    );

    let appliedCount = 0;

    for (const filename of migrationFiles) {
      const filePath = path.join(migrationsDir, filename);
      const sql = fs.readFileSync(filePath, "utf8");
      const checksum = computeSha256(sql);
      const existingChecksum = appliedChecksums.get(filename);

      if (existingChecksum !== undefined) {
        if (existingChecksum !== checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration '${filename}': expected ${existingChecksum}, got ${checksum}. Applied migrations must not be modified.`
          );
        }
        console.log(`[SKIP] ${filename} (checksum verified)`);
        continue;
      }

      console.log(`[APPLY] ${filename}...`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename, checksum_sha256) VALUES ($1, $2)",
          [filename, checksum]
        );
        await client.query("COMMIT");
        appliedCount += 1;
        console.log(`[OK] Applied ${filename}`);
      } catch (err: unknown) {
        await client.query("ROLLBACK").catch(() => undefined);
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Migration '${filename}' failed: ${message}`, {
          cause: err,
        });
      }
    }

    console.log(
      `[PASS] Migrations complete (applied: ${appliedCount}, total files: ${migrationFiles.length}).`
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${message}`);
  process.exit(1);
});
