import crypto from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { DIVISION_SLUGS, type ApiErrorBody } from "../src/contracts/domain";
import { getSupabaseAdminClient } from "../src/lib/supabase";
import type { AuthSessionResponse } from "../src/modules/auth/auth.types";
import {
  createDivisionSchema,
  createProductSchema,
  createTemplateSchema,
} from "../src/modules/catalog/catalog.schemas";
import type {
  AdminDivisionView,
  AdminProductView,
  CatalogProductTemplate,
  GetProductDetailResponse,
  ListDivisionsResponse,
  ListGalleryResponse,
  ListProductsResponse,
} from "../src/modules/catalog/catalog.types";

const TEST_TIMEOUT_MS = 60_000;

interface AdminDivisionEnvelope {
  division: AdminDivisionView;
}

interface AdminProductEnvelope {
  product: AdminProductView;
}

interface AdminTemplateEnvelope {
  template: CatalogProductTemplate;
}

describe("Catalog, Divisions, Templates & Live Gallery API (Step 2.1)", () => {
  const app = createApp();
  const adminClient = getSupabaseAdminClient();

  const runSuffix = crypto.randomBytes(4).toString("hex");
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const createdDivisionIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdTemplateIds: string[] = [];

  let customerAccessToken = "";
  let adminAccessToken = "";

  async function createVerifiedUser(
    role: "customer" | "admin",
    label: string
  ): Promise<string> {
    const email = `cat-${label}-${runSuffix}@example.com`;
    const password = `CatPass!${crypto.randomBytes(6).toString("hex")}`;

    const createdRes = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: `Catalog ${label}`,
      },
    });

    if (createdRes.error || !createdRes.data.user) {
      throw new Error(
        `Failed to create ephemeral ${role} user: ${createdRes.error?.message ?? "unknown"}`
      );
    }

    const userId = createdRes.data.user.id;
    createdUserIds.push(userId);

    const orgLinkRes = await adminClient
      .from("organization_members")
      .select("organization_id")
      .eq("user_id", userId)
      .limit(1)
      .maybeSingle<{ organization_id: string }>();

    if (orgLinkRes.data?.organization_id) {
      createdOrgIds.push(orgLinkRes.data.organization_id);
    }

    if (role === "admin") {
      const promoteRes = await adminClient
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", userId);
      if (promoteRes.error) {
        throw new Error(`Failed to promote ephemeral admin: ${promoteRes.error.message}`);
      }
    }

    const loginRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email, password });

    if (loginRes.status !== 200) {
      throw new Error(`Failed to log in ephemeral ${role} user (${loginRes.status})`);
    }

    return (loginRes.body as AuthSessionResponse).session.access_token;
  }

  beforeAll(async () => {
    const [customerToken, adminToken] = await Promise.all([
      createVerifiedUser("customer", "cust"),
      createVerifiedUser("admin", "adm"),
    ]);
    customerAccessToken = customerToken;
    adminAccessToken = adminToken;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    for (const templateId of createdTemplateIds) {
      await adminClient.from("product_templates").delete().eq("id", templateId);
    }
    for (const productId of createdProductIds) {
      await adminClient.from("products").delete().eq("id", productId);
    }
    for (const divisionId of createdDivisionIds) {
      await adminClient.from("divisions").delete().eq("id", divisionId);
    }
    for (const userId of createdUserIds) {
      await adminClient.auth.admin.deleteUser(userId);
    }
    for (const orgId of createdOrgIds) {
      await adminClient.from("organizations").delete().eq("id", orgId);
    }
  }, TEST_TIMEOUT_MS);

  describe("SKU-less schema & fitting-rule validation", () => {
    it("rejects sku field and invalid dimension bounds in createProductSchema", () => {
      const skuPayload = {
        division_slug: "labels_stickers",
        slug: "test-invalid-sku-product",
        name: "Invalid SKU Product",
        sku: "LBL-100X100",
        pricing_formula_type: "area_tiered",
        min_width_mm: 50,
        max_width_mm: 300,
        min_height_mm: 50,
        max_height_mm: 300,
        default_width_mm: 100,
        default_height_mm: 100,
        allowed_orientations: ["landscape"],
        materials: [
          {
            key: "vinyl",
            label: "Vinyl",
            multiplier: 1,
            rate_per_100cm2: 1,
          },
        ],
        base_setup_fee: 10,
        base_unit_rate: 0.5,
      };
      expect(createProductSchema.safeParse(skuPayload).success).toBe(false);

      const outOfRangeDefault = {
        division_slug: "labels_stickers",
        slug: "test-bad-default-bounds",
        name: "Bad Bounds Product",
        pricing_formula_type: "area_tiered",
        min_width_mm: 50,
        max_width_mm: 300,
        min_height_mm: 50,
        max_height_mm: 300,
        default_width_mm: 400,
        default_height_mm: 100,
        allowed_orientations: ["landscape"],
        materials: [
          {
            key: "vinyl",
            label: "Vinyl",
            multiplier: 1,
            rate_per_100cm2: 1,
          },
        ],
        base_setup_fee: 10,
        base_unit_rate: 0.5,
      };
      expect(createProductSchema.safeParse(outOfRangeDefault).success).toBe(false);
    });

    it("rejects overlapping pricing_tiers and inverted font/tracking bounds on templates", () => {
      const overlappingTiers = createProductSchema.safeParse({
        division_slug: "stamps",
        slug: "test-overlap-tiers",
        name: "Overlap Tiers Product",
        pricing_formula_type: "engraving_plate",
        min_width_mm: 20,
        max_width_mm: 120,
        min_height_mm: 20,
        max_height_mm: 120,
        default_width_mm: 50,
        default_height_mm: 30,
        allowed_orientations: ["landscape"],
        materials: [
          {
            key: "rubber",
            label: "Rubber",
            multiplier: 1,
            rate_per_100cm2: 2,
          },
        ],
        pricing_tiers: [
          { min_qty: 1, max_qty: 50, discount_percent: 0 },
          { min_qty: 40, max_qty: 100, discount_percent: 10 },
        ],
        base_setup_fee: 8,
        base_unit_rate: 5,
      });
      expect(overlappingTiers.success).toBe(false);

      const badTemplate = createTemplateSchema.safeParse({
        product_slug: "custom-die-cut-vinyl-labels",
        name: "Bad Placeholder Template",
        placeholders: [
          {
            key: "headline",
            label: "Headline",
            field_type: "text",
            x_mm: 5,
            y_mm: 5,
            width_mm: 80,
            height_mm: 20,
            min_font_size_pt: 24,
            max_font_size_pt: 12,
          },
        ],
      });
      expect(badTemplate.success).toBe(false);

      expect(
        createDivisionSchema.safeParse({
          slug: "Invalid-Slug",
          name: "Bad Division",
          default_dpi: 300,
          default_bleed_mm: 3,
          default_safe_margin_mm: 2,
        }).success
      ).toBe(false);
    });
  });

  describe("Public catalog & gallery endpoints", () => {
    it(
      "GET /api/v1/divisions returns all 6 canonical divisions with DPI, bleed, CSV capability, and product counts",
      async () => {
        const res = await request(app).get("/api/v1/divisions");
        expect(res.status).toBe(200);

        const body = res.body as ListDivisionsResponse;
        expect(body.total).toBeGreaterThanOrEqual(6);
        const slugs = body.items.map((item) => item.slug);

        for (const canonicalSlug of DIVISION_SLUGS) {
          expect(slugs).toContain(canonicalSlug);
        }

        const stamps = body.items.find((item) => item.slug === "stamps");
        expect(stamps).toBeDefined();
        expect(stamps?.default_dpi).toBe(600);
        expect(stamps?.default_bleed_mm).toBe(0);
        expect(stamps?.supports_csv_merge).toBe(false);
        expect(stamps?.product_count).toBeGreaterThanOrEqual(2);

        const race = body.items.find(
          (item) => item.slug === "race_event_numbers"
        );
        expect(race?.supports_csv_merge).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      "GET /api/v1/products lists SKU-less products and filters cleanly by ?division=",
      async () => {
        const allRes = await request(app).get("/api/v1/products");
        expect(allRes.status).toBe(200);

        const allBody = allRes.body as ListProductsResponse;
        expect(allBody.total).toBeGreaterThanOrEqual(12);

        const filteredRes = await request(app).get(
          "/api/v1/products?division=race_event_numbers"
        );
        expect(filteredRes.status).toBe(200);

        const filteredBody = filteredRes.body as ListProductsResponse;
        expect(filteredBody.total).toBeGreaterThanOrEqual(2);
        for (const product of filteredBody.items) {
          expect(product.division.slug).toBe("race_event_numbers");
          expect(product.max_width_mm).toBeGreaterThanOrEqual(
            product.min_width_mm
          );
          expect(product.materials.length).toBeGreaterThan(0);
          expect(product.pricing_tiers.length).toBeGreaterThan(0);
        }

        const badQueryRes = await request(app).get(
          "/api/v1/products?division=BAD-SLUG!"
        );
        expect(badQueryRes.status).toBe(400);
        expect((badQueryRes.body as ApiErrorBody).error.code).toBe(
          "VALIDATION_ERROR"
        );
      },
      TEST_TIMEOUT_MS
    );

    it(
      "GET /api/v1/products/:slug returns full parameter bounds, templates, and placeholder fitting rules",
      async () => {
        const res = await request(app).get(
          "/api/v1/products/custom-die-cut-vinyl-labels"
        );
        expect(res.status).toBe(200);

        const body = res.body as GetProductDetailResponse;
        expect(body.product.slug).toBe("custom-die-cut-vinyl-labels");
        expect(body.product.division.slug).toBe("labels_stickers");
        expect(body.product.templates.length).toBeGreaterThanOrEqual(1);

        const firstTemplate = body.product.templates[0];
        expect(firstTemplate?.placeholders.length).toBeGreaterThanOrEqual(1);
        const firstPlaceholder = firstTemplate?.placeholders[0];
        expect(typeof firstPlaceholder?.shrink_to_fit).toBe("boolean");
        expect(firstPlaceholder?.max_font_size_pt).toBeGreaterThanOrEqual(
          firstPlaceholder?.min_font_size_pt ?? 0
        );

        const missingRes = await request(app).get(
          "/api/v1/products/nonexistent-product-slug"
        );
        expect(missingRes.status).toBe(404);
        expect((missingRes.body as ApiErrorBody).error.code).toBe(
          "PRODUCT_NOT_FOUND"
        );
      },
      TEST_TIMEOUT_MS
    );

    it(
      "GET /api/v1/gallery lists published showcase work and filters cleanly by ?division=",
      async () => {
        const allRes = await request(app).get("/api/v1/gallery");
        expect(allRes.status).toBe(200);
        const allBody = allRes.body as ListGalleryResponse;
        expect(allBody.total).toBeGreaterThanOrEqual(12);

        const mtbRes = await request(app).get(
          "/api/v1/gallery?division=mtb_boards"
        );
        expect(mtbRes.status).toBe(200);
        const mtbBody = mtbRes.body as ListGalleryResponse;
        expect(mtbBody.total).toBeGreaterThanOrEqual(2);
        for (const item of mtbBody.items) {
          expect(item.division_slug).toBe("mtb_boards");
        }
      },
      TEST_TIMEOUT_MS
    );
  });

  describe("Admin RBAC guards & §14 catalog extensibility", () => {
    it(
      "rejects unauthenticated (401) and customer (403) mutations on /api/v1/admin/*",
      async () => {
        const anonRes = await request(app).post("/api/v1/admin/products").send({});
        expect(anonRes.status).toBe(401);
        expect((anonRes.body as ApiErrorBody).error.code).toBe("UNAUTHORIZED");

        const customerDivRes = await request(app)
          .post("/api/v1/admin/divisions")
          .set("Authorization", `Bearer ${customerAccessToken}`)
          .send({
            slug: `cust_div_${runSuffix}`,
            name: "Blocked Division",
            default_dpi: 300,
            default_bleed_mm: 2,
            default_safe_margin_mm: 3,
          });
        expect(customerDivRes.status).toBe(403);
        expect((customerDivRes.body as ApiErrorBody).error.code).toBe("FORBIDDEN");

        const customerProdRes = await request(app)
          .post("/api/v1/admin/products")
          .set("Authorization", `Bearer ${customerAccessToken}`)
          .send({ name: "Blocked Product" });
        expect(customerProdRes.status).toBe(403);

        const customerTplRes = await request(app)
          .post("/api/v1/admin/templates")
          .set("Authorization", `Bearer ${customerAccessToken}`)
          .send({ name: "Blocked Template" });
        expect(customerTplRes.status).toBe(403);
      },
      TEST_TIMEOUT_MS
    );

    it(
      "allows admin to add & update a new division, SKU-less product, and template without code changes",
      async () => {
        const divSlug = `custom_tags_${runSuffix}`;
        const createDivRes = await request(app)
          .post("/api/v1/admin/divisions")
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            slug: divSlug,
            name: "Custom Swing Tags",
            tagline: "Variable size kraft & cotton swing tags",
            default_dpi: 300,
            default_bleed_mm: 3,
            default_safe_margin_mm: 4,
            supports_csv_merge: true,
            sort_order: 99,
          });

        expect(createDivRes.status).toBe(201);
        const createdDiv = (createDivRes.body as AdminDivisionEnvelope).division;
        createdDivisionIds.push(createdDiv.id);
        expect(createdDiv.slug).toBe(divSlug);

        // Duplicate slug must return 409
        const dupDivRes = await request(app)
          .post("/api/v1/admin/divisions")
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            slug: divSlug,
            name: "Duplicate Swing Tags",
            default_dpi: 300,
            default_bleed_mm: 3,
            default_safe_margin_mm: 4,
          });
        expect(dupDivRes.status).toBe(409);
        expect((dupDivRes.body as ApiErrorBody).error.code).toBe(
          "SLUG_ALREADY_EXISTS"
        );

        const patchDivRes = await request(app)
          .patch(`/api/v1/admin/divisions/${createdDiv.id}`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            tagline: "Updated heavy cotton & kraft swing tags",
            default_dpi: 600,
          });
        expect(patchDivRes.status).toBe(200);
        expect((patchDivRes.body as AdminDivisionEnvelope).division.default_dpi).toBe(
          600
        );

        // Admin cannot send a SKU field on product creation
        const prodSlug = `heavyweight-swing-tag-${runSuffix}`;
        const rejectedSkuRes = await request(app)
          .post("/api/v1/admin/products")
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            division_id: createdDiv.id,
            slug: prodSlug,
            name: "Heavyweight Swing Tag",
            sku: "FORBIDDEN-SKU-1",
            pricing_formula_type: "area_tiered",
            min_width_mm: 30,
            max_width_mm: 200,
            min_height_mm: 30,
            max_height_mm: 250,
            default_width_mm: 55,
            default_height_mm: 85,
            allowed_orientations: ["portrait", "landscape"],
            materials: [
              {
                key: "cotton_500gsm",
                label: "500gsm Uncoated Cotton",
                multiplier: 1.2,
                rate_per_100cm2: 0.9,
              },
            ],
            base_setup_fee: 10,
            base_unit_rate: 0.4,
          });
        expect(rejectedSkuRes.status).toBe(400);
        expect((rejectedSkuRes.body as ApiErrorBody).error.code).toBe(
          "VALIDATION_ERROR"
        );

        // Create valid SKU-less product with pricing tiers
        const createProdRes = await request(app)
          .post("/api/v1/admin/products")
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            division_id: createdDiv.id,
            slug: prodSlug,
            name: "Heavyweight Parameter Swing Tag",
            summary: "SKU-less dynamic size hang tags with brass eyelets.",
            pricing_formula_type: "area_tiered",
            min_width_mm: 30,
            max_width_mm: 200,
            min_height_mm: 30,
            max_height_mm: 250,
            default_width_mm: 55,
            default_height_mm: 85,
            allowed_orientations: ["portrait", "landscape"],
            materials: [
              {
                key: "cotton_500gsm",
                label: "500gsm Uncoated Cotton",
                multiplier: 1.2,
                rate_per_100cm2: 0.9,
              },
            ],
            finishing_options: [
              {
                key: "brass_eyelet",
                label: "Brass Reinforcement Eyelet",
                unit_add: 0.05,
                setup_add: 4,
              },
            ],
            pricing_tiers: [
              { min_qty: 1, max_qty: 99, discount_percent: 0 },
              { min_qty: 100, max_qty: null, discount_percent: 18 },
            ],
            base_setup_fee: 10,
            base_unit_rate: 0.4,
          });

        expect(createProdRes.status).toBe(201);
        const createdProd = (createProdRes.body as AdminProductEnvelope).product;
        createdProductIds.push(createdProd.id);
        expect(createdProd.pricing_tiers).toHaveLength(2);
        expect(createdProd.division.slug).toBe(divSlug);

        // Partial PATCH breaking merged bounds must return 400 VALIDATION_ERROR
        const badPatchProdRes = await request(app)
          .patch(`/api/v1/admin/products/${createdProd.id}`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({ min_width_mm: 150 });
        expect(badPatchProdRes.status).toBe(400);
        expect((badPatchProdRes.body as ApiErrorBody).error.code).toBe(
          "VALIDATION_ERROR"
        );

        const goodPatchProdRes = await request(app)
          .patch(`/api/v1/admin/products/${createdProd.id}`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            name: "Updated Heavyweight Swing Tag",
            default_width_mm: 65,
          });
        expect(goodPatchProdRes.status).toBe(200);
        expect((goodPatchProdRes.body as AdminProductEnvelope).product.default_width_mm).toBe(
          65
        );

        // Create template + placeholder fitting rules for the new product
        const createTplRes = await request(app)
          .post("/api/v1/admin/templates")
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({
            product_id: createdProd.id,
            name: "Retail Price & Serial Swing Tag",
            canvas_config: {
              bleed_mm: 3,
              safe_margin_mm: 4,
              dpi: 300,
              background_color: "#F7F6F2",
            },
            placeholders: [
              {
                key: "brand_title",
                label: "Brand Heading",
                field_type: "text",
                x_mm: 6,
                y_mm: 8,
                width_mm: 43,
                height_mm: 16,
                shrink_to_fit: true,
                min_font_size_pt: 8,
                max_font_size_pt: 18,
                tracking_min_em: -0.04,
                tracking_max_em: 0.08,
                max_lines: 2,
                required: true,
              },
              {
                key: "batch_code",
                label: "CSV Batch Serial",
                field_type: "variable_text",
                x_mm: 6,
                y_mm: 62,
                width_mm: 43,
                height_mm: 10,
                shrink_to_fit: true,
                min_font_size_pt: 7,
                max_font_size_pt: 12,
                required: false,
              },
            ],
          });

        expect(createTplRes.status).toBe(201);
        const createdTpl = (createTplRes.body as AdminTemplateEnvelope).template;
        createdTemplateIds.push(createdTpl.id);
        expect(createdTpl.placeholders).toHaveLength(2);

        // Verify newly created division + product + template appear in public API
        const publicDivRes = await request(app).get("/api/v1/divisions");
        expect(publicDivRes.status).toBe(200);
        const matchingDiv = (publicDivRes.body as ListDivisionsResponse).items.find(
          (item) => item.id === createdDiv.id
        );
        expect(matchingDiv?.product_count).toBe(1);

        const publicProdRes = await request(app).get(
          `/api/v1/products/${prodSlug}`
        );
        expect(publicProdRes.status).toBe(200);
        const detail = (publicProdRes.body as GetProductDetailResponse).product;
        expect(detail.templates).toHaveLength(1);
        expect(detail.templates[0]?.placeholders).toHaveLength(2);

        // Deactivate division and confirm public endpoint hides it
        const hideDivRes = await request(app)
          .patch(`/api/v1/admin/divisions/${createdDiv.id}`)
          .set("Authorization", `Bearer ${adminAccessToken}`)
          .send({ is_active: false });
        expect(hideDivRes.status).toBe(200);

        const hiddenProdRes = await request(app).get(
          `/api/v1/products/${prodSlug}`
        );
        expect(hiddenProdRes.status).toBe(404);
      },
      TEST_TIMEOUT_MS
    );
  });
});
