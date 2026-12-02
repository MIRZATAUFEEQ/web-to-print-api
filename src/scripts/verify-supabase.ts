import { env } from "../config/env";
import { getSupabaseAdminClient } from "../lib/supabase";

/**
 * Verifies connectivity to the configured fresh Supabase project (Auth/Postgres + Storage)
 * and confirms the 3 private buckets (`artwork-uploads`, `proofs`, `production-files`) exist.
 *
 * Pass `--ensure-buckets` to automatically create any missing private buckets.
 */
async function main(): Promise<void> {
  const ensureBuckets = process.argv.includes("--ensure-buckets");
  const supabase = getSupabaseAdminClient();

  // 1. Verify Postgres/Auth connectivity via GoTrue Admin API.
  const { data: usersData, error: usersError } =
    await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
  if (usersError) {
    throw new Error(`Supabase Auth/Postgres connectivity failed: ${usersError.message}`);
  }
  console.log(
    `[OK] Supabase Auth/Postgres reachable (users sampled: ${usersData.users.length})`
  );

  // 2. Verify private storage buckets.
  const requiredBuckets = [
    env.SUPABASE_BUCKET_ARTWORK_UPLOADS,
    env.SUPABASE_BUCKET_PROOFS,
    env.SUPABASE_BUCKET_PRODUCTION_FILES,
  ];

  const { data: buckets, error: bucketsError } =
    await supabase.storage.listBuckets();
  if (bucketsError) {
    throw new Error(`Supabase Storage listBuckets failed: ${bucketsError.message}`);
  }

  const bucketMap = new Map(buckets.map((bucket) => [bucket.name, bucket]));

  for (const bucketName of requiredBuckets) {
    const existing = bucketMap.get(bucketName);
    if (!existing) {
      if (ensureBuckets) {
        const { error: createError } = await supabase.storage.createBucket(
          bucketName,
          { public: false }
        );
        if (createError) {
          throw new Error(
            `Failed to create private bucket '${bucketName}': ${createError.message}`
          );
        }
        console.log(`[CREATED] Private bucket '${bucketName}'`);
        continue;
      }
      throw new Error(
        `Missing required private storage bucket '${bucketName}'. Create it or run with --ensure-buckets.`
      );
    }

    if (existing.public) {
      throw new Error(
        `Storage bucket '${bucketName}' MUST be private (public=false), but is currently public.`
      );
    }
    console.log(`[OK] Private bucket '${bucketName}' verified (public=false)`);
  }

  console.log("[PASS] Supabase connectivity and private buckets verified.");
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${message}`);
  process.exit(1);
});
