import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env";
import {
  DIVISION_SLUGS,
  PLACEHOLDER_ALIGNMENTS,
  PLACEHOLDER_FIELD_TYPES,
  PRICING_FORMULA_TYPES,
  PRODUCT_ORIENTATIONS,
  type DivisionSlug,
} from "../src/contracts/domain";
import {
  SEED_APP_SETTINGS,
  SEED_DIVISIONS,
  SEED_GALLERY_ITEMS,
  SEED_PRODUCTS,
  SEED_TEMPLATES,
  SEED_VOLUME_TIERS,
  deterministicSeedUuid,
} from "../src/scripts/seed-data";

const UUID_V5_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const EXPECTED_FIN_DIVISION_SPECS: Record<
  DivisionSlug,
  {
    default_dpi: number;
    default_bleed_mm: number;
    default_safe_margin_mm: number;
    supports_csv_merge: boolean;
    sort_order: number;
  }
> = {
  labels_stickers: {
    default_dpi: 300,
    default_bleed_mm: 3.0,
    default_safe_margin_mm: 2.0,
    supports_csv_merge: false,
    sort_order: 1,
  },
  race_event_numbers: {
    default_dpi: 300,
    default_bleed_mm: 3.0,
    default_safe_margin_mm: 5.0,
    supports_csv_merge: true,
    sort_order: 2,
  },
  mtb_boards: {
    default_dpi: 300,
    default_bleed_mm: 5.0,
    default_safe_margin_mm: 8.0,
    supports_csv_merge: true,
    sort_order: 3,
  },
  stamps: {
    default_dpi: 600,
    default_bleed_mm: 0.0,
    default_safe_margin_mm: 2.0,
    supports_csv_merge: false,
    sort_order: 4,
  },
  trophies: {
    default_dpi: 300,
    default_bleed_mm: 2.0,
    default_safe_margin_mm: 4.0,
    supports_csv_merge: true,
    sort_order: 5,
  },
  laser_cut_work: {
    default_dpi: 300,
    default_bleed_mm: 2.0,
    default_safe_margin_mm: 3.0,
    supports_csv_merge: false,
    sort_order: 6,
  },
};

describe("Seed catalog data & runner integrity (Step 1.2)", () => {
  it("defines public app_settings defaults matching RLS public-read keys", () => {
    const settingsMap = new Map(
      SEED_APP_SETTINGS.map((setting) => [setting.key, setting.value])
    );

    expect(settingsMap.get("currency_code")).toBe("GBP");
    expect(settingsMap.get("vat_rate")).toBe(0.2);
    expect(settingsMap.get("company_name")).toBe("Digital Heroes Print House");
  });

  it("includes all 6 DIVISION_SLUGS with exact §FIN DPI, bleed, and safe-margin specs", () => {
    expect(SEED_DIVISIONS).toHaveLength(DIVISION_SLUGS.length);

    const divisionMap = new Map(
      SEED_DIVISIONS.map((division) => [division.slug, division])
    );

    for (const slug of DIVISION_SLUGS) {
      const division = divisionMap.get(slug);
      expect(division, `Missing division '${slug}'`).toBeDefined();
      if (!division) continue;

      const expectedSpec = EXPECTED_FIN_DIVISION_SPECS[slug];
      expect(division.default_dpi).toBe(expectedSpec.default_dpi);
      expect(division.default_bleed_mm).toBe(expectedSpec.default_bleed_mm);
      expect(division.default_safe_margin_mm).toBe(
        expectedSpec.default_safe_margin_mm
      );
      expect(division.supports_csv_merge).toBe(expectedSpec.supports_csv_merge);
      expect(division.sort_order).toBe(expectedSpec.sort_order);
      expect(division.is_active).toBe(true);
    }
  });

  it("defines >= 12 SKU-less products (>= 2 per division) with valid bounds, materials, finishing, and 5 volume tiers", () => {
    expect(SEED_PRODUCTS.length).toBeGreaterThanOrEqual(12);

    const slugs = new Set<string>();
    const countByDivision = new Map<DivisionSlug, number>();

    for (const product of SEED_PRODUCTS) {
      expect(slugs.has(product.slug)).toBe(false);
      slugs.add(product.slug);

      countByDivision.set(
        product.division_slug,
        (countByDivision.get(product.division_slug) ?? 0) + 1
      );

      expect(PRICING_FORMULA_TYPES).toContain(product.pricing_formula_type);

      // Dimension bounds matching 0002_catalog_and_pricing.sql CHECK constraints
      expect(product.min_width_mm).toBeGreaterThan(0);
      expect(product.max_width_mm).toBeGreaterThanOrEqual(product.min_width_mm);
      expect(product.default_width_mm).toBeGreaterThanOrEqual(
        product.min_width_mm
      );
      expect(product.default_width_mm).toBeLessThanOrEqual(
        product.max_width_mm
      );

      expect(product.min_height_mm).toBeGreaterThan(0);
      expect(product.max_height_mm).toBeGreaterThanOrEqual(
        product.min_height_mm
      );
      expect(product.default_height_mm).toBeGreaterThanOrEqual(
        product.min_height_mm
      );
      expect(product.default_height_mm).toBeLessThanOrEqual(
        product.max_height_mm
      );

      expect(product.allowed_orientations.length).toBeGreaterThan(0);
      for (const orientation of product.allowed_orientations) {
        expect(PRODUCT_ORIENTATIONS).toContain(orientation);
      }

      // Materials validation
      expect(product.materials.length).toBeGreaterThanOrEqual(2);
      const materialKeys = new Set<string>();
      for (const material of product.materials) {
        expect(material.key.length).toBeGreaterThan(0);
        expect(materialKeys.has(material.key)).toBe(false);
        materialKeys.add(material.key);
        expect(material.label.length).toBeGreaterThan(0);
        expect(material.multiplier).toBeGreaterThan(0);
        expect(material.rate_per_100cm2).toBeGreaterThanOrEqual(0);
      }

      // Finishing options validation
      expect(product.finishing_options.length).toBeGreaterThanOrEqual(2);
      const finishingKeys = new Set<string>();
      for (const option of product.finishing_options) {
        expect(option.key.length).toBeGreaterThan(0);
        expect(finishingKeys.has(option.key)).toBe(false);
        finishingKeys.add(option.key);
        expect(option.label.length).toBeGreaterThan(0);
        expect(option.unit_add).toBeGreaterThanOrEqual(0);
        expect(option.setup_add).toBeGreaterThanOrEqual(0);
      }

      expect(product.base_setup_fee).toBeGreaterThanOrEqual(0);
      expect(product.base_unit_rate).toBeGreaterThanOrEqual(0);
    }

    for (const slug of DIVISION_SLUGS) {
      expect(countByDivision.get(slug) ?? 0).toBeGreaterThanOrEqual(2);
    }

    // Standard 5 volume discount tiers per product
    expect(SEED_VOLUME_TIERS.map((tier) => tier.min_qty)).toEqual([
      1, 25, 100, 250, 1000,
    ]);
    for (let i = 0; i < SEED_VOLUME_TIERS.length; i += 1) {
      const tier = SEED_VOLUME_TIERS[i];
      expect(tier).toBeDefined();
      if (!tier) continue;

      expect(tier.discount_percent).toBeGreaterThanOrEqual(0);
      expect(tier.discount_percent).toBeLessThan(100);
      if (tier.max_qty !== null) {
        expect(tier.max_qty).toBeGreaterThanOrEqual(tier.min_qty);
      }
      if (i > 0) {
        const prev = SEED_VOLUME_TIERS[i - 1];
        if (prev) {
          expect(tier.discount_percent).toBeGreaterThan(prev.discount_percent);
          expect(prev.max_qty).toBe(tier.min_qty - 1);
        }
      }
    }
    expect(SEED_VOLUME_TIERS[SEED_VOLUME_TIERS.length - 1]?.max_qty).toBeNull();
  });

  it("defines >= 6 templates (>= 1 per division) with valid placeholder fitting bounds inside product trim & safe area", () => {
    expect(SEED_TEMPLATES.length).toBeGreaterThanOrEqual(6);

    const divisionMap = new Map(
      SEED_DIVISIONS.map((division) => [division.slug, division])
    );
    const productMap = new Map(
      SEED_PRODUCTS.map((product) => [product.slug, product])
    );

    const templateIds = new Set<string>();
    const countByDivision = new Map<DivisionSlug, number>();

    for (const template of SEED_TEMPLATES) {
      expect(templateIds.has(template.id)).toBe(false);
      templateIds.add(template.id);
      expect(template.id).toMatch(UUID_V5_REGEX);

      countByDivision.set(
        template.division_slug,
        (countByDivision.get(template.division_slug) ?? 0) + 1
      );

      const division = divisionMap.get(template.division_slug);
      const product = productMap.get(template.product_slug);
      expect(division).toBeDefined();
      expect(product).toBeDefined();
      if (!division || !product) continue;

      expect(product.division_slug).toBe(template.division_slug);
      expect(template.canvas_config.dpi).toBe(division.default_dpi);
      expect(template.canvas_config.bleed_mm).toBe(division.default_bleed_mm);
      expect(template.canvas_config.safe_margin_mm).toBe(
        division.default_safe_margin_mm
      );

      expect(template.placeholders.length).toBeGreaterThan(0);
      const placeholderKeys = new Set<string>();

      for (const ph of template.placeholders) {
        expect(placeholderKeys.has(ph.key)).toBe(false);
        placeholderKeys.add(ph.key);

        expect(PLACEHOLDER_FIELD_TYPES).toContain(ph.field_type);
        expect(PLACEHOLDER_ALIGNMENTS).toContain(ph.align);

        expect(ph.width_mm).toBeGreaterThan(0);
        expect(ph.height_mm).toBeGreaterThan(0);
        expect(ph.max_lines).toBeGreaterThanOrEqual(1);

        expect(ph.min_font_size_pt).toBeGreaterThan(0);
        expect(ph.max_font_size_pt).toBeGreaterThanOrEqual(ph.min_font_size_pt);
        expect(ph.tracking_max_em).toBeGreaterThanOrEqual(ph.tracking_min_em);

        // Inside product trim area
        expect(ph.x_mm).toBeGreaterThanOrEqual(0);
        expect(ph.y_mm).toBeGreaterThanOrEqual(0);
        expect(ph.x_mm + ph.width_mm).toBeLessThanOrEqual(
          product.default_width_mm
        );
        expect(ph.y_mm + ph.height_mm).toBeLessThanOrEqual(
          product.default_height_mm
        );

        // Inside division safe margin
        const safeMargin = division.default_safe_margin_mm;
        expect(ph.x_mm).toBeGreaterThanOrEqual(safeMargin);
        expect(ph.y_mm).toBeGreaterThanOrEqual(safeMargin);
        expect(ph.x_mm + ph.width_mm).toBeLessThanOrEqual(
          product.default_width_mm - safeMargin
        );
        expect(ph.y_mm + ph.height_mm).toBeLessThanOrEqual(
          product.default_height_mm - safeMargin
        );
      }
    }

    for (const slug of DIVISION_SLUGS) {
      expect(countByDivision.get(slug) ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  it("defines >= 12 published gallery items (>= 2 per division) with deterministic IDs", () => {
    expect(SEED_GALLERY_ITEMS.length).toBeGreaterThanOrEqual(12);

    const galleryIds = new Set<string>();
    const countByDivision = new Map<DivisionSlug, number>();

    for (const item of SEED_GALLERY_ITEMS) {
      expect(galleryIds.has(item.id)).toBe(false);
      galleryIds.add(item.id);
      expect(item.id).toMatch(UUID_V5_REGEX);
      expect(item.is_published).toBe(true);
      expect(item.image_url).toMatch(/^\/images\/gallery\/[a-z0-9-]+\.svg$/);

      countByDivision.set(
        item.division_slug,
        (countByDivision.get(item.division_slug) ?? 0) + 1
      );
    }

    for (const slug of DIVISION_SLUGS) {
      expect(countByDivision.get(slug) ?? 0).toBeGreaterThanOrEqual(2);
    }
  });

  it("generates stable and unique RFC-4122 v5 UUIDs via deterministicSeedUuid()", () => {
    const a1 = deterministicSeedUuid("template:labels_stickers:square-brand-badge");
    const a2 = deterministicSeedUuid("template:labels_stickers:square-brand-badge");
    const b = deterministicSeedUuid("template:stamps:business-return-stamp");

    expect(a1).toMatch(UUID_V5_REGEX);
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);

    const allGenerated = new Set<string>();
    for (const tpl of SEED_TEMPLATES) {
      expect(allGenerated.has(tpl.id)).toBe(false);
      allGenerated.add(tpl.id);
    }
    for (const item of SEED_GALLERY_ITEMS) {
      expect(allGenerated.has(item.id)).toBe(false);
      allGenerated.add(item.id);
    }
  });

  it("contains zero hardcoded password literals in seed.ts and seed-data.ts", () => {
    const seedTsPath = path.resolve(__dirname, "../src/scripts/seed.ts");
    const seedDataTsPath = path.resolve(__dirname, "../src/scripts/seed-data.ts");

    const seedSource = fs.readFileSync(seedTsPath, "utf8");
    const seedDataSource = fs.readFileSync(seedDataTsPath, "utf8");

    // Must not assign or default any literal string to a password field/variable
    const forbiddenPasswordLiteralPatterns = [
      /\bpassword\s*[:=]\s*["'`][^"'`]+["'`]/i,
      /SEED_(?:CUSTOMER|ADMIN)_PASSWORD\s*(?:\?\?|\|\|)\s*["'`][^"'`]+["'`]/,
      /\b(?:demo|admin|customer)[._-]?(?:pass|password|pwd)\s*[:=]\s*["'`]/i,
    ];

    for (const source of [seedSource, seedDataSource]) {
      for (const pattern of forbiddenPasswordLiteralPatterns) {
        expect(source).not.toMatch(pattern);
      }
    }

    // Must enforce runtime random generation and production fail-fast
    expect(seedSource).toContain("crypto.randomBytes(16).toString(\"base64url\")");
    expect(seedSource).toContain("env.NODE_ENV === \"production\"");
    expect(seedSource).toContain("getSupabaseAdminClient()");
  });

  it("parses optional SEED_* environment overrides in parseEnv()", () => {
    const parsed = parseEnv({
      NODE_ENV: "development",
      SEED_CUSTOMER_EMAIL: "buyer@acme.test",
      SEED_CUSTOMER_PASSWORD: "dev-only-override-value",
      SEED_ADMIN_EMAIL: "ops@acme.test",
      SEED_ADMIN_PASSWORD: "dev-only-admin-override",
    });

    expect(parsed.SEED_CUSTOMER_EMAIL).toBe("buyer@acme.test");
    expect(parsed.SEED_CUSTOMER_PASSWORD).toBe("dev-only-override-value");
    expect(parsed.SEED_ADMIN_EMAIL).toBe("ops@acme.test");
    expect(parsed.SEED_ADMIN_PASSWORD).toBe("dev-only-admin-override");

    expect(() =>
      parseEnv({
        NODE_ENV: "development",
        SEED_CUSTOMER_EMAIL: "not-an-email",
      })
    ).toThrow(/Invalid environment configuration/);
  });
});
