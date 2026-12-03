import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "../config/env";
import type { DivisionSlug } from "../contracts/domain";
import { getSupabaseAdminClient } from "../lib/supabase";
import {
  SEED_APP_SETTINGS,
  SEED_DIVISIONS,
  SEED_GALLERY_ITEMS,
  SEED_PRODUCTS,
  SEED_TEMPLATES,
  SEED_VOLUME_TIERS,
} from "./seed-data";

interface DivisionIdSlugRow {
  id: string;
  slug: DivisionSlug;
}

interface ProductIdSlugRow {
  id: string;
  slug: string;
}

interface TemplateIdRow {
  id: string;
}

interface ProfileLookupRow {
  id: string;
  email: string;
  role: "customer" | "admin";
}

interface OrgMemberLookupRow {
  organization_id: string;
}

interface OrganizationInsertRow {
  id: string;
}

type DemoAccountRole = "customer" | "admin";

interface DemoAccountSpec {
  role: DemoAccountRole;
  email: string;
  explicitPassword: string | undefined;
  fullName: string;
  orgName: string;
  envPasswordKey: string;
}

interface DemoAccountSummary {
  role: DemoAccountRole;
  email: string;
  userId: string;
  status: "created" | "existing_updated" | "existing_unchanged";
}

interface SeedVerificationCounts {
  appSettings: number;
  divisions: number;
  products: number;
  pricingTiers: number;
  productTemplates: number;
  designPlaceholders: number;
  galleryItems: number;
}

function generateDevPassword(): string {
  return crypto.randomBytes(16).toString("base64url").slice(0, 20);
}

function buildDemoAccountSpecs(): DemoAccountSpec[] {
  const customerEmail = (env.SEED_CUSTOMER_EMAIL ?? "customer.demo@example.com")
    .trim()
    .toLowerCase();
  const adminEmail = (env.SEED_ADMIN_EMAIL ?? "admin.demo@example.com")
    .trim()
    .toLowerCase();

  if (customerEmail === adminEmail) {
    throw new Error(
      `Demo customer email and admin email must be distinct (both resolved to '${customerEmail}').`
    );
  }

  const specs: DemoAccountSpec[] = [
    {
      role: "customer",
      email: customerEmail,
      explicitPassword: env.SEED_CUSTOMER_PASSWORD,
      fullName: "Demo Customer",
      orgName: "Demo Customer Personal",
      envPasswordKey: "SEED_CUSTOMER_PASSWORD",
    },
    {
      role: "admin",
      email: adminEmail,
      explicitPassword: env.SEED_ADMIN_PASSWORD,
      fullName: "Digital Heroes Admin",
      orgName: "Digital Heroes Print House",
      envPasswordKey: "SEED_ADMIN_PASSWORD",
    },
  ];

  if (env.NODE_ENV === "production") {
    const missing = specs
      .filter((spec) => !spec.explicitPassword)
      .map((spec) => spec.envPasswordKey);
    if (missing.length > 0) {
      throw new Error(
        `Production seed requires explicit demo account passwords: ${missing.join(", ")}`
      );
    }
  }

  return specs;
}

async function seedAppSettings(adminClient: SupabaseClient): Promise<void> {
  const rows = SEED_APP_SETTINGS.map((setting) => ({
    key: setting.key,
    value: setting.value,
  }));

  const { error } = await adminClient
    .from("app_settings")
    .upsert(rows, { onConflict: "key" });

  if (error) {
    throw new Error(`Failed to upsert app_settings: ${error.message}`);
  }
}

async function seedDivisions(
  adminClient: SupabaseClient
): Promise<Map<DivisionSlug, string>> {
  const rows = SEED_DIVISIONS.map((division) => ({ ...division }));

  const { data, error } = await adminClient
    .from("divisions")
    .upsert(rows, { onConflict: "slug" })
    .select("id, slug")
    .returns<DivisionIdSlugRow[]>();

  if (error || !data) {
    throw new Error(
      `Failed to upsert divisions: ${error?.message ?? "no rows returned"}`
    );
  }

  const divisionIdBySlug = new Map<DivisionSlug, string>(
    data.map((row) => [row.slug, row.id])
  );

  for (const division of SEED_DIVISIONS) {
    if (!divisionIdBySlug.has(division.slug)) {
      throw new Error(
        `Division '${division.slug}' missing from upsert result.`
      );
    }
  }

  return divisionIdBySlug;
}

async function seedProducts(
  adminClient: SupabaseClient,
  divisionIdBySlug: Map<DivisionSlug, string>
): Promise<Map<string, string>> {
  const rows = SEED_PRODUCTS.map((product) => {
    const divisionId = divisionIdBySlug.get(product.division_slug);
    if (!divisionId) {
      throw new Error(
        `Missing division_id for product '${product.slug}' (division '${product.division_slug}').`
      );
    }

    return {
      division_id: divisionId,
      slug: product.slug,
      name: product.name,
      summary: product.summary,
      pricing_formula_type: product.pricing_formula_type,
      min_width_mm: product.min_width_mm,
      max_width_mm: product.max_width_mm,
      min_height_mm: product.min_height_mm,
      max_height_mm: product.max_height_mm,
      default_width_mm: product.default_width_mm,
      default_height_mm: product.default_height_mm,
      allowed_orientations: [...product.allowed_orientations],
      materials: product.materials.map((material) => ({ ...material })),
      finishing_options: product.finishing_options.map((option) => ({
        ...option,
      })),
      base_setup_fee: product.base_setup_fee,
      base_unit_rate: product.base_unit_rate,
      xero_account_code: product.xero_account_code,
      xero_tax_type: product.xero_tax_type,
      is_active: product.is_active,
    };
  });

  const { data, error } = await adminClient
    .from("products")
    .upsert(rows, { onConflict: "slug" })
    .select("id, slug")
    .returns<ProductIdSlugRow[]>();

  if (error || !data) {
    throw new Error(
      `Failed to upsert products: ${error?.message ?? "no rows returned"}`
    );
  }

  const productIdBySlug = new Map<string, string>(
    data.map((row) => [row.slug, row.id])
  );

  for (const product of SEED_PRODUCTS) {
    if (!productIdBySlug.has(product.slug)) {
      throw new Error(`Product '${product.slug}' missing from upsert result.`);
    }
  }

  return productIdBySlug;
}

async function seedPricingTiers(
  adminClient: SupabaseClient,
  productIdBySlug: Map<string, string>
): Promise<void> {
  const rows = SEED_PRODUCTS.flatMap((product) => {
    const productId = productIdBySlug.get(product.slug);
    if (!productId) {
      throw new Error(
        `Missing product_id for pricing_tiers on product '${product.slug}'.`
      );
    }

    return SEED_VOLUME_TIERS.map((tier) => ({
      product_id: productId,
      min_qty: tier.min_qty,
      max_qty: tier.max_qty,
      discount_percent: tier.discount_percent,
    }));
  });

  const { error } = await adminClient
    .from("pricing_tiers")
    .upsert(rows, { onConflict: "product_id,min_qty" });

  if (error) {
    throw new Error(`Failed to upsert pricing_tiers: ${error.message}`);
  }
}

async function seedProductTemplates(
  adminClient: SupabaseClient,
  productIdBySlug: Map<string, string>
): Promise<Map<string, string>> {
  const rows = SEED_TEMPLATES.map((template) => {
    const productId = productIdBySlug.get(template.product_slug);
    if (!productId) {
      throw new Error(
        `Missing product_id for template '${template.name}' (product '${template.product_slug}').`
      );
    }

    return {
      id: template.id,
      product_id: productId,
      name: template.name,
      preview_image_url: template.preview_image_url,
      canvas_config: { ...template.canvas_config },
      is_active: template.is_active,
    };
  });

  const { data, error } = await adminClient
    .from("product_templates")
    .upsert(rows, { onConflict: "id" })
    .select("id")
    .returns<TemplateIdRow[]>();

  if (error || !data) {
    throw new Error(
      `Failed to upsert product_templates: ${error?.message ?? "no rows returned"}`
    );
  }

  const templateIdByKey = new Map<string, string>(
    data.map((row) => [row.id, row.id])
  );

  for (const template of SEED_TEMPLATES) {
    if (!templateIdByKey.has(template.id)) {
      throw new Error(
        `Template '${template.id}' (${template.name}) missing from upsert result.`
      );
    }
  }

  return templateIdByKey;
}

async function seedDesignPlaceholders(
  adminClient: SupabaseClient,
  templateIdByKey: Map<string, string>
): Promise<void> {
  const rows = SEED_TEMPLATES.flatMap((template) => {
    const templateId = templateIdByKey.get(template.id);
    if (!templateId) {
      throw new Error(
        `Missing template_id for design_placeholders on template '${template.id}'.`
      );
    }

    return template.placeholders.map((placeholder) => ({
      template_id: templateId,
      key: placeholder.key,
      label: placeholder.label,
      field_type: placeholder.field_type,
      x_mm: placeholder.x_mm,
      y_mm: placeholder.y_mm,
      width_mm: placeholder.width_mm,
      height_mm: placeholder.height_mm,
      rotation_deg: placeholder.rotation_deg,
      shrink_to_fit: placeholder.shrink_to_fit,
      min_font_size_pt: placeholder.min_font_size_pt,
      max_font_size_pt: placeholder.max_font_size_pt,
      tracking_min_em: placeholder.tracking_min_em,
      tracking_max_em: placeholder.tracking_max_em,
      max_lines: placeholder.max_lines,
      align: placeholder.align,
      font_family: placeholder.font_family,
      default_color: placeholder.default_color,
      required: placeholder.required,
    }));
  });

  const { error } = await adminClient
    .from("design_placeholders")
    .upsert(rows, { onConflict: "template_id,key" });

  if (error) {
    throw new Error(`Failed to upsert design_placeholders: ${error.message}`);
  }
}

async function seedGalleryItems(
  adminClient: SupabaseClient,
  divisionIdBySlug: Map<DivisionSlug, string>
): Promise<void> {
  const rows = SEED_GALLERY_ITEMS.map((item) => {
    const divisionId = divisionIdBySlug.get(item.division_slug);
    if (!divisionId) {
      throw new Error(
        `Missing division_id for gallery item '${item.title}' (division '${item.division_slug}').`
      );
    }

    return {
      id: item.id,
      division_id: divisionId,
      title: item.title,
      spec_caption: item.spec_caption,
      image_url: item.image_url,
      sort_order: item.sort_order,
      is_published: item.is_published,
    };
  });

  const { error } = await adminClient
    .from("gallery_items")
    .upsert(rows, { onConflict: "id" });

  if (error) {
    throw new Error(`Failed to upsert gallery_items: ${error.message}`);
  }
}

async function findExistingUserByEmail(
  adminClient: SupabaseClient,
  email: string
): Promise<{ userId: string; profile: ProfileLookupRow | null } | null> {
  const { data: profileRow, error: profileErr } = await adminClient
    .from("profiles")
    .select("id, email, role")
    .eq("email", email)
    .maybeSingle<ProfileLookupRow>();

  if (profileErr) {
    throw new Error(
      `Failed to query profiles for '${email}': ${profileErr.message}`
    );
  }

  if (profileRow) {
    return { userId: profileRow.id, profile: profileRow };
  }

  const perPage = 200;
  for (let page = 1; ; page += 1) {
    const { data: listData, error: listErr } =
      await adminClient.auth.admin.listUsers({ page, perPage });

    if (listErr) {
      throw new Error(
        `Failed to list auth users (page ${page}) while looking up '${email}': ${listErr.message}`
      );
    }

    const matched = listData.users.find(
      (user) => user.email?.trim().toLowerCase() === email
    );
    if (matched) {
      return { userId: matched.id, profile: null };
    }

    if (listData.users.length < perPage) {
      break;
    }
  }

  return null;
}

async function ensureProfileAndOrganization(
  adminClient: SupabaseClient,
  userId: string,
  spec: DemoAccountSpec,
  knownProfile: ProfileLookupRow | null
): Promise<void> {
  let profile = knownProfile;
  if (!profile) {
    const { data: fetchedProfile, error: fetchErr } = await adminClient
      .from("profiles")
      .select("id, email, role")
      .eq("id", userId)
      .maybeSingle<ProfileLookupRow>();

    if (fetchErr) {
      throw new Error(
        `Failed to fetch profile for '${spec.email}': ${fetchErr.message}`
      );
    }
    profile = fetchedProfile;
  }

  if (!profile) {
    const { error: insertProfileErr } = await adminClient
      .from("profiles")
      .insert({
        id: userId,
        email: spec.email,
        full_name: spec.fullName,
        role: spec.role,
      });

    if (insertProfileErr) {
      throw new Error(
        `Failed to create missing profile for '${spec.email}': ${insertProfileErr.message}`
      );
    }
  } else if (profile.role !== spec.role) {
    const { error: updateRoleErr } = await adminClient
      .from("profiles")
      .update({ role: spec.role })
      .eq("id", userId);

    if (updateRoleErr) {
      throw new Error(
        `Failed to update profile role for '${spec.email}' to '${spec.role}': ${updateRoleErr.message}`
      );
    }
  }

  const { data: memberships, error: memberErr } = await adminClient
    .from("organization_members")
    .select("organization_id")
    .eq("user_id", userId)
    .limit(1)
    .returns<OrgMemberLookupRow[]>();

  if (memberErr) {
    throw new Error(
      `Failed to check organization_members for '${spec.email}': ${memberErr.message}`
    );
  }

  if (!memberships || memberships.length === 0) {
    const { data: orgRow, error: orgErr } = await adminClient
      .from("organizations")
      .insert({
        name: spec.orgName,
        billing_email: spec.email,
        is_corporate: false,
      })
      .select("id")
      .single<OrganizationInsertRow>();

    if (orgErr || !orgRow) {
      throw new Error(
        `Failed to create personal organization for '${spec.email}': ${orgErr?.message ?? "no row returned"}`
      );
    }

    const { error: linkErr } = await adminClient
      .from("organization_members")
      .upsert(
        {
          organization_id: orgRow.id,
          user_id: userId,
          org_role: "owner",
        },
        { onConflict: "organization_id,user_id" }
      );

    if (linkErr) {
      throw new Error(
        `Failed to link personal organization for '${spec.email}': ${linkErr.message}`
      );
    }
  }
}

async function seedDemoAccount(
  adminClient: SupabaseClient,
  spec: DemoAccountSpec
): Promise<DemoAccountSummary> {
  const existing = await findExistingUserByEmail(adminClient, spec.email);

  if (!existing) {
    if (env.NODE_ENV === "production" && !spec.explicitPassword) {
      throw new Error(
        `Cannot create demo user '${spec.email}' in production without ${spec.envPasswordKey}.`
      );
    }

    const generatedPassword = spec.explicitPassword
      ? undefined
      : generateDevPassword();
    const initialPassword = spec.explicitPassword ?? generatedPassword;
    if (!initialPassword) {
      throw new Error(`Missing initial password for '${spec.email}'.`);
    }

    const { data: created, error: createErr } =
      await adminClient.auth.admin.createUser({
        email: spec.email,
        password: initialPassword,
        email_confirm: true,
        user_metadata: {
          full_name: spec.fullName,
          organization_name: spec.orgName,
        },
      });

    if (createErr || !created.user) {
      throw new Error(
        `Failed to create demo user '${spec.email}': ${createErr?.message ?? "missing user"}`
      );
    }

    if (generatedPassword) {
      console.log(
        `[DEV SETUP] Created ${spec.role} demo user '${spec.email}' with generated password: ${generatedPassword}`
      );
    }

    await ensureProfileAndOrganization(adminClient, created.user.id, spec, null);

    return {
      role: spec.role,
      email: spec.email,
      userId: created.user.id,
      status: "created",
    };
  }

  await ensureProfileAndOrganization(
    adminClient,
    existing.userId,
    spec,
    existing.profile
  );

  if (spec.explicitPassword) {
    const { error: updateErr } = await adminClient.auth.admin.updateUserById(
      existing.userId,
      {
        password: spec.explicitPassword,
        email_confirm: true,
      }
    );

    if (updateErr) {
      throw new Error(
        `Failed to update password for existing demo user '${spec.email}': ${updateErr.message}`
      );
    }

    return {
      role: spec.role,
      email: spec.email,
      userId: existing.userId,
      status: "existing_updated",
    };
  }

  return {
    role: spec.role,
    email: spec.email,
    userId: existing.userId,
    status: "existing_unchanged",
  };
}

async function countTableRows(
  adminClient: SupabaseClient,
  table: string,
  countColumn = "id"
): Promise<number> {
  const { count, error } = await adminClient
    .from(table)
    .select(countColumn, { count: "exact", head: true });

  if (error) {
    throw new Error(`Failed to count rows in '${table}': ${error.message}`);
  }

  return count ?? 0;
}

async function fetchVerificationCounts(
  adminClient: SupabaseClient
): Promise<SeedVerificationCounts> {
  const [
    appSettings,
    divisions,
    products,
    pricingTiers,
    productTemplates,
    designPlaceholders,
    galleryItems,
  ] = await Promise.all([
    countTableRows(adminClient, "app_settings", "key"),
    countTableRows(adminClient, "divisions"),
    countTableRows(adminClient, "products"),
    countTableRows(adminClient, "pricing_tiers"),
    countTableRows(adminClient, "product_templates"),
    countTableRows(adminClient, "design_placeholders"),
    countTableRows(adminClient, "gallery_items"),
  ]);

  return {
    appSettings,
    divisions,
    products,
    pricingTiers,
    productTemplates,
    designPlaceholders,
    galleryItems,
  };
}

function printVerificationSummary(
  counts: SeedVerificationCounts,
  demoAccounts: readonly DemoAccountSummary[]
): void {
  console.log("\n=== Seed Verification Summary ===");
  console.log(`app_settings:        ${counts.appSettings}`);
  console.log(`divisions:           ${counts.divisions}`);
  console.log(`products:            ${counts.products}`);
  console.log(`pricing_tiers:       ${counts.pricingTiers}`);
  console.log(`product_templates:   ${counts.productTemplates}`);
  console.log(`design_placeholders: ${counts.designPlaceholders}`);
  console.log(`gallery_items:       ${counts.galleryItems}`);
  console.log("demo_accounts:");
  for (const account of demoAccounts) {
    console.log(
      `  - [${account.role}] ${account.email} (id=${account.userId}, status=${account.status})`
    );
  }
  console.log("[PASS] Database seed completed idempotently.");
}

async function main(): Promise<void> {
  const demoAccountSpecs = buildDemoAccountSpecs();
  const adminClient = getSupabaseAdminClient();

  console.log("[INFO] Seeding app_settings...");
  await seedAppSettings(adminClient);

  console.log("[INFO] Seeding divisions...");
  const divisionIdBySlug = await seedDivisions(adminClient);

  console.log("[INFO] Seeding parameter-driven products...");
  const productIdBySlug = await seedProducts(adminClient, divisionIdBySlug);

  console.log("[INFO] Seeding volume pricing_tiers...");
  await seedPricingTiers(adminClient, productIdBySlug);

  console.log("[INFO] Seeding product_templates...");
  const templateIdByKey = await seedProductTemplates(
    adminClient,
    productIdBySlug
  );

  console.log("[INFO] Seeding design_placeholders...");
  await seedDesignPlaceholders(adminClient, templateIdByKey);

  console.log("[INFO] Seeding gallery_items...");
  await seedGalleryItems(adminClient, divisionIdBySlug);

  console.log("[INFO] Seeding demo evaluation accounts...");
  const demoAccountSummaries: DemoAccountSummary[] = [];
  for (const spec of demoAccountSpecs) {
    demoAccountSummaries.push(await seedDemoAccount(adminClient, spec));
  }

  const counts = await fetchVerificationCounts(adminClient);
  printVerificationSummary(counts, demoAccountSummaries);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[FAIL] ${message}`);
  process.exit(1);
});
