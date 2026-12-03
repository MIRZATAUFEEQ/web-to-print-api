import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { assertSupabaseEnvPresent, env } from "../config/env";
import { getSupabaseAdminClient } from "../lib/supabase";

interface CreatedRecords {
  userIds: string[];
  organizationIds: string[];
  divisionId: string | null;
  productId: string | null;
  savedDesignBId: string | null;
  orderIds: string[];
  orderItemBId: string | null;
  proofVersionBId: string | null;
  productionFileBId: string | null;
  paymentEventId: string | null;
  storageObjectPath: string | null;
}

interface IdRow {
  id: string;
}

interface ProfileRoleRow {
  id: string;
  role: string;
}

interface OrgMemberRow {
  organization_id: string;
}

interface DynamicTable {
  Row: Record<string, unknown>;
  Insert: Record<string, unknown>;
  Update: Record<string, unknown>;
  Relationships: [];
}

interface DynamicDatabase {
  public: {
    Tables: Record<string, DynamicTable>;
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
}

type RlsSupabaseClient = SupabaseClient<DynamicDatabase>;

/**
 * Creates an ephemeral per-user Supabase client using only the public anon key.
 * Never uses `service_role`, ensuring all queries execute under Postgres RLS.
 */
function createAnonClient(
  supabaseUrl: string,
  anonKey: string
): RlsSupabaseClient {
  return createClient<DynamicDatabase>(supabaseUrl, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * Signs in an ephemeral test user on a fresh anon-key Supabase client and
 * returns that authenticated client.
 */
async function signInTestUser(
  supabaseUrl: string,
  anonKey: string,
  email: string,
  password: string
): Promise<RlsSupabaseClient> {
  const client = createAnonClient(supabaseUrl, anonKey);
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (error || !data.session) {
    throw new Error(
      `Failed to sign in ephemeral user '${email}': ${error?.message ?? "no session returned"}`
    );
  }
  return client;
}

/**
 * Creates a confirmed ephemeral auth user via the Admin API and returns its ID
 * along with the personal organization ID provisioned by `handle_new_user()`.
 */
async function createEphemeralUser(
  adminClient: SupabaseClient,
  email: string,
  password: string,
  fullName: string,
  records: CreatedRecords
): Promise<{ userId: string; organizationId: string }> {
  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });

  if (error || !data.user) {
    throw new Error(
      `Failed to create ephemeral user '${email}': ${error?.message ?? "missing user"}`
    );
  }

  const userId = data.user.id;
  records.userIds.push(userId);

  const { data: memberData, error: memberError } = await adminClient
    .from("organization_members")
    .select("organization_id")
    .eq("user_id", userId)
    .limit(1)
    .single<OrgMemberRow>();

  if (memberError || !memberData) {
    throw new Error(
      `Expected handle_new_user() trigger to create organization_members for '${email}': ${memberError?.message ?? "not found"}`
    );
  }

  records.organizationIds.push(memberData.organization_id);
  return { userId, organizationId: memberData.organization_id };
}

/**
 * Asserts that a query returns zero rows (either empty result set or RLS/permission error).
 */
function assertBlockedOrEmpty(
  label: string,
  result: { data: unknown[] | null; error: { message: string } | null }
): void {
  const rowCount = result.data?.length ?? 0;
  if (rowCount > 0) {
    throw new Error(
      `[RLS VIOLATION] ${label}: expected 0 rows or denial, but received ${rowCount} row(s)`
    );
  }
  console.log(
    `[OK] ${label} -> blocked/empty (${result.error ? `error: ${result.error.message}` : "0 rows"})`
  );
}

/**
 * Runs end-to-end Row-Level Security (RLS) isolation checks against the live
 * Supabase Postgres & Storage instance using per-user JWT clients.
 */
async function main(): Promise<void> {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = assertSupabaseEnvPresent(env);
  const adminClient = getSupabaseAdminClient();

  const ts = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const password = `RlsTest!${crypto.randomBytes(12).toString("hex")}`;

  const records: CreatedRecords = {
    userIds: [],
    organizationIds: [],
    divisionId: null,
    productId: null,
    savedDesignBId: null,
    orderIds: [],
    orderItemBId: null,
    proofVersionBId: null,
    productionFileBId: null,
    paymentEventId: null,
    storageObjectPath: null,
  };

  try {
    console.log("[INFO] Creating 3 ephemeral users for RLS verification...");
    const custA = await createEphemeralUser(
      adminClient,
      `rls-cust-a-${ts}@example.com`,
      password,
      "RLS Customer A",
      records
    );
    const custB = await createEphemeralUser(
      adminClient,
      `rls-cust-b-${ts}@example.com`,
      password,
      "RLS Customer B",
      records
    );
    const adminUser = await createEphemeralUser(
      adminClient,
      `rls-admin-${ts}@example.com`,
      password,
      "RLS Admin",
      records
    );

    // Promote ephemeral admin user in public.profiles
    const { error: promoteError } = await adminClient
      .from("profiles")
      .update({ role: "admin" })
      .eq("id", adminUser.userId);
    if (promoteError) {
      throw new Error(`Failed to promote ephemeral admin user: ${promoteError.message}`);
    }

    // Seed 1 division + 1 parameter-driven product
    const divisionSlug = `rls_div_${ts.replace(/-/g, "_")}`;
    const { data: divisionRow, error: divisionError } = await adminClient
      .from("divisions")
      .insert({
        slug: divisionSlug,
        name: `RLS Test Division ${ts}`,
        default_dpi: 300,
        default_bleed_mm: 3.0,
        default_safe_margin_mm: 2.0,
        is_active: true,
      })
      .select("id")
      .single<IdRow>();
    if (divisionError || !divisionRow) {
      throw new Error(`Failed to seed division: ${divisionError?.message ?? "no row"}`);
    }
    records.divisionId = divisionRow.id;

    const { data: productRow, error: productError } = await adminClient
      .from("products")
      .insert({
        division_id: divisionRow.id,
        slug: `rls-prod-${ts}`,
        name: "RLS Test Sticker",
        pricing_formula_type: "area_tiered",
        min_width_mm: 20,
        max_width_mm: 500,
        min_height_mm: 20,
        max_height_mm: 500,
        default_width_mm: 100,
        default_height_mm: 100,
        base_setup_fee: 5.0,
        base_unit_rate: 0.5,
        is_active: true,
      })
      .select("id")
      .single<IdRow>();
    if (productError || !productRow) {
      throw new Error(`Failed to seed product: ${productError?.message ?? "no row"}`);
    }
    records.productId = productRow.id;

    // Seed saved_design for Customer B
    const { data: designBRow, error: designBError } = await adminClient
      .from("saved_designs")
      .insert({
        customer_id: custB.userId,
        organization_id: custB.organizationId,
        product_id: productRow.id,
        name: `RLS Design B ${ts}`,
      })
      .select("id")
      .single<IdRow>();
    if (designBError || !designBRow) {
      throw new Error(`Failed to seed saved_design for Customer B: ${designBError?.message ?? "no row"}`);
    }
    records.savedDesignBId = designBRow.id;

    // Seed order for Customer B
    const { data: orderBRow, error: orderBError } = await adminClient
      .from("orders")
      .insert({
        order_number: `ORD-RLSB-${ts}`,
        invoice_number: `INV-RLSB-${ts}`,
        customer_id: custB.userId,
        organization_id: custB.organizationId,
        stage: "proof",
        payment_status: "paid",
        currency: "GBP",
        subtotal_net: 50.0,
        discount_total: 0.0,
        vat_rate: 0.2,
        vat_amount: 10.0,
        total_gross: 60.0,
      })
      .select("id")
      .single<IdRow>();
    if (orderBError || !orderBRow) {
      throw new Error(`Failed to seed order for Customer B: ${orderBError?.message ?? "no row"}`);
    }
    const orderBId = orderBRow.id;
    records.orderIds.push(orderBId);

    // Seed order for Customer A
    const { data: orderARow, error: orderAError } = await adminClient
      .from("orders")
      .insert({
        order_number: `ORD-RLSA-${ts}`,
        invoice_number: `INV-RLSA-${ts}`,
        customer_id: custA.userId,
        organization_id: custA.organizationId,
        stage: "order",
        payment_status: "paid",
        currency: "GBP",
        subtotal_net: 25.0,
        discount_total: 0.0,
        vat_rate: 0.2,
        vat_amount: 5.0,
        total_gross: 30.0,
      })
      .select("id")
      .single<IdRow>();
    if (orderAError || !orderARow) {
      throw new Error(`Failed to seed order for Customer A: ${orderAError?.message ?? "no row"}`);
    }
    const orderAId = orderARow.id;
    records.orderIds.push(orderAId);

    // Seed order_item for Customer B
    const { data: itemBRow, error: itemBError } = await adminClient
      .from("order_items")
      .insert({
        order_id: orderBId,
        product_id: productRow.id,
        saved_design_id: designBRow.id,
        division_slug: divisionSlug,
        product_name: "RLS Test Sticker",
        quantity: 100,
        unit_price_net: 0.5,
        discount_percent: 0,
        line_total_net: 50.0,
        line_vat: 10.0,
        line_total_gross: 60.0,
      })
      .select("id")
      .single<IdRow>();
    if (itemBError || !itemBRow) {
      throw new Error(`Failed to seed order_item for Customer B: ${itemBError?.message ?? "no row"}`);
    }
    records.orderItemBId = itemBRow.id;

    // Seed proof_version for Customer B
    const { data: proofBRow, error: proofBError } = await adminClient
      .from("proof_versions")
      .insert({
        order_id: orderBId,
        order_item_id: itemBRow.id,
        version_number: 1,
        status: "approved",
        proof_file_path: `orders/${orderBId}/proof_v1.png`,
        created_by: adminUser.userId,
      })
      .select("id")
      .single<IdRow>();
    if (proofBError || !proofBRow) {
      throw new Error(`Failed to seed proof_version for Customer B: ${proofBError?.message ?? "no row"}`);
    }
    records.proofVersionBId = proofBRow.id;

    // Seed production_file for Customer B
    const storagePath = `orders/ORD-RLSB-${ts}/ORD-RLSB-${ts}_rls_test_print.pdf`;
    const { data: prodFileRow, error: prodFileError } = await adminClient
      .from("production_files")
      .insert({
        order_id: orderBId,
        order_item_id: itemBRow.id,
        proof_version_id: proofBRow.id,
        file_type: "pdf",
        storage_path: storagePath,
        file_name: `ORD-RLSB-${ts}_rls_test_print.pdf`,
        checksum_sha256: "0".repeat(64),
        dpi: 300,
        bleed_mm: 3.0,
      })
      .select("id")
      .single<IdRow>();
    if (prodFileError || !prodFileRow) {
      throw new Error(`Failed to seed production_file: ${prodFileError?.message ?? "no row"}`);
    }
    records.productionFileBId = prodFileRow.id;

    // Seed payment_event for Customer B's order
    const { data: payEvtRow, error: payEvtError } = await adminClient
      .from("payment_events")
      .insert({
        stripe_event_id: `evt_rls_test_${ts}`,
        event_type: "checkout.session.completed",
        order_id: orderBId,
      })
      .select("id")
      .single<IdRow>();
    if (payEvtError || !payEvtRow) {
      throw new Error(`Failed to seed payment_event: ${payEvtError?.message ?? "no row"}`);
    }
    records.paymentEventId = payEvtRow.id;

    // Upload ephemeral file to private `production-files` bucket for Storage RLS check
    const { error: uploadError } = await adminClient.storage
      .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
      .upload(storagePath, Buffer.from("%PDF-1.4\n%RLS-TEST\n", "utf8"), {
        contentType: "application/pdf",
        upsert: true,
      });
    if (uploadError) {
      throw new Error(
        `Failed to seed storage object in '${env.SUPABASE_BUCKET_PRODUCTION_FILES}': ${uploadError.message}. Run 'npm run verify:supabase -- --ensure-buckets' first.`
      );
    }
    records.storageObjectPath = storagePath;

    // Authenticate per-user clients (NEVER service_role!)
    const anonClient = createAnonClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const custAClient = await signInTestUser(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      `rls-cust-a-${ts}@example.com`,
      password
    );
    const custBClient = await signInTestUser(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      `rls-cust-b-${ts}@example.com`,
      password
    );
    const adminSessionClient = await signInTestUser(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      `rls-admin-${ts}@example.com`,
      password
    );

    // 1. Anon cannot read orders, saved_designs, profiles, production_files, payment_events
    assertBlockedOrEmpty("Anon SELECT orders", await anonClient.from("orders").select("id"));
    assertBlockedOrEmpty(
      "Anon SELECT saved_designs",
      await anonClient.from("saved_designs").select("id")
    );
    assertBlockedOrEmpty(
      "Anon SELECT profiles",
      await anonClient.from("profiles").select("id")
    );
    assertBlockedOrEmpty(
      "Anon SELECT production_files",
      await anonClient.from("production_files").select("id")
    );
    assertBlockedOrEmpty(
      "Anon SELECT payment_events",
      await anonClient.from("payment_events").select("id")
    );

    // 2. Customer A can read own orders, CANNOT read Customer B's orders or saved_designs
    const { data: custAOwnOrders, error: custAOwnOrdersErr } = await custAClient
      .from("orders")
      .select("id")
      .eq("id", orderAId);
    if (custAOwnOrdersErr || !custAOwnOrders || custAOwnOrders.length !== 1) {
      throw new Error(
        `[RLS FAILURE] Customer A could not read own order '${orderAId}': ${custAOwnOrdersErr?.message ?? "0 rows"}`
      );
    }
    console.log("[OK] Customer A SELECT own order -> 1 row");

    const { data: custBOwnDesigns, error: custBOwnDesignsErr } = await custBClient
      .from("saved_designs")
      .select("id")
      .eq("id", designBRow.id);
    if (custBOwnDesignsErr || !custBOwnDesigns || custBOwnDesigns.length !== 1) {
      throw new Error(
        `[RLS FAILURE] Customer B could not read own saved_design '${designBRow.id}': ${custBOwnDesignsErr?.message ?? "0 rows"}`
      );
    }
    console.log("[OK] Customer B SELECT own saved_design -> 1 row");

    assertBlockedOrEmpty(
      "Customer A SELECT Customer B orders",
      await custAClient.from("orders").select("id").eq("id", orderBId)
    );
    assertBlockedOrEmpty(
      "Customer A SELECT Customer B saved_designs",
      await custAClient.from("saved_designs").select("id").eq("id", designBRow.id)
    );

    // 3. Customer A CANNOT read production_files or payment_events
    assertBlockedOrEmpty(
      "Customer A SELECT production_files",
      await custAClient.from("production_files").select("id")
    );
    assertBlockedOrEmpty(
      "Customer A SELECT payment_events",
      await custAClient.from("payment_events").select("id")
    );

    // Storage RLS: Customer A CANNOT download or sign URL from production-files
    const { data: custASigned, error: custASignedErr } = await custAClient.storage
      .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
      .createSignedUrl(storagePath, 60);
    if (!custASignedErr && custASigned?.signedUrl) {
      throw new Error(
        "[RLS VIOLATION] Customer A was able to create a signed URL in private bucket 'production-files'"
      );
    }
    console.log(
      `[OK] Customer A storage.createSignedUrl('production-files') blocked (${custASignedErr?.message ?? "denied"})`
    );

    // 4. Customer A CANNOT update own profiles.role to 'admin'
    const { data: escalateData, error: escalateErr } = await custAClient
      .from("profiles")
      .update({ role: "admin" })
      .eq("id", custA.userId)
      .select("id, role");

    const { data: verifyRoleRow, error: verifyRoleErr } = await adminClient
      .from("profiles")
      .select("id, role")
      .eq("id", custA.userId)
      .single<ProfileRoleRow>();

    if (verifyRoleErr || !verifyRoleRow) {
      throw new Error(
        `Failed to inspect Customer A profile role after escalation check: ${verifyRoleErr?.message ?? "missing"}`
      );
    }

    if (verifyRoleRow.role !== "customer" || (escalateData && escalateData.length > 0 && !escalateErr)) {
      throw new Error(
        `[RLS VIOLATION] Customer A escalated profiles.role to '${verifyRoleRow.role}'`
      );
    }
    console.log(
      `[OK] Customer A self-escalation profiles.role='admin' blocked (${escalateErr?.message ?? "0 rows updated"}, role remains '${verifyRoleRow.role}')`
    );

    // 5. Admin CAN read orders and production_files (and access production-files storage)
    const { data: adminOrders, error: adminOrdersErr } = await adminSessionClient
      .from("orders")
      .select("id")
      .in("id", [orderAId, orderBId]);
    if (adminOrdersErr || !adminOrders || adminOrders.length !== 2) {
      throw new Error(
        `[RLS FAILURE] Admin could not read both seeded orders: ${adminOrdersErr?.message ?? `got ${adminOrders?.length ?? 0} rows`}`
      );
    }
    console.log("[OK] Admin SELECT orders -> 2 seeded orders visible");

    const { data: adminProdFiles, error: adminProdFilesErr } = await adminSessionClient
      .from("production_files")
      .select("id")
      .eq("id", prodFileRow.id);
    if (adminProdFilesErr || !adminProdFiles || adminProdFiles.length !== 1) {
      throw new Error(
        `[RLS FAILURE] Admin could not read production_files '${prodFileRow.id}': ${adminProdFilesErr?.message ?? "0 rows"}`
      );
    }
    console.log("[OK] Admin SELECT production_files -> 1 row visible");

    const { data: adminSigned, error: adminSignedErr } = await adminSessionClient.storage
      .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
      .createSignedUrl(storagePath, 60);
    if (adminSignedErr || !adminSigned?.signedUrl) {
      throw new Error(
        `[RLS FAILURE] Admin could not create signed URL in 'production-files': ${adminSignedErr?.message ?? "no signedUrl"}`
      );
    }
    console.log("[OK] Admin storage.createSignedUrl('production-files') -> signed URL issued");

    console.log("[PASS] All live RLS isolation and Storage policy checks succeeded.");
  } finally {
    // 6. Clean up all ephemeral test records & auth users in strict FK order
    console.log("[INFO] Cleaning up ephemeral RLS test records...");
    if (records.storageObjectPath) {
      await adminClient.storage
        .from(env.SUPABASE_BUCKET_PRODUCTION_FILES)
        .remove([records.storageObjectPath])
        .catch(() => undefined);
    }
    if (records.paymentEventId) {
      await adminClient.from("payment_events").delete().eq("id", records.paymentEventId);
    }
    if (records.productionFileBId) {
      await adminClient.from("production_files").delete().eq("id", records.productionFileBId);
    }
    if (records.orderIds.length > 0) {
      await adminClient.from("proof_approval_logs").delete().in("order_id", records.orderIds);
    }
    if (records.proofVersionBId) {
      await adminClient.from("proof_versions").delete().eq("id", records.proofVersionBId);
    }
    if (records.orderItemBId) {
      await adminClient.from("order_items").delete().eq("id", records.orderItemBId);
    }
    if (records.orderIds.length > 0) {
      await adminClient.from("orders").delete().in("id", records.orderIds);
    }
    if (records.savedDesignBId) {
      await adminClient.from("saved_designs").delete().eq("id", records.savedDesignBId);
    }
    if (records.productId) {
      await adminClient.from("products").delete().eq("id", records.productId);
    }
    if (records.divisionId) {
      await adminClient.from("divisions").delete().eq("id", records.divisionId);
    }
    for (const userId of records.userIds) {
      await adminClient.auth.admin.deleteUser(userId).catch(() => undefined);
    }
    if (records.organizationIds.length > 0) {
      await adminClient
        .from("organizations")
        .delete()
        .in("id", records.organizationIds);
    }
    console.log("[OK] Ephemeral RLS test cleanup completed.");
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${message}`);
  process.exit(1);
});
