import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { ApiErrorBody } from "../src/contracts/domain";
import { AppError } from "../src/lib/errors";
import {
  calculatePricingFromRules,
  type PricingCalculationResult,
} from "../src/modules/pricing/pricing.service";
import type { CatalogPricingTier } from "../src/modules/catalog/catalog.types";
import { SEED_PRODUCTS, SEED_VOLUME_TIERS } from "../src/scripts/seed-data";

const TEST_TIMEOUT_MS = 25_000;

const TEST_TIERS: CatalogPricingTier[] = SEED_VOLUME_TIERS.map((tier, idx) => ({
  id: `tier-${idx}`,
  min_qty: tier.min_qty,
  max_qty: tier.max_qty,
  discount_percent: tier.discount_percent,
}));

function getSeedProduct(slug: string) {
  const found = SEED_PRODUCTS.find((product) => product.slug === slug);
  if (!found) {
    throw new Error(`Missing seed product '${slug}'`);
  }
  return {
    ...found,
    allowed_orientations: [...found.allowed_orientations],
    materials: [...found.materials],
    finishing_options: [...found.finishing_options],
    pricing_tiers: TEST_TIERS,
  };
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function assertArithmeticInvariants(result: {
  pricing: PricingCalculationResult["pricing"];
}): void {
  const p = result.pricing;
  expect(p.subtotal_net).toBe(round2(p.unit_price_net * p.quantity));
  expect(p.net_after_discount).toBe(round2(p.subtotal_net - p.discount_amount));
  expect(p.total_gross).toBe(round2(p.net_after_discount + p.vat_amount));
  expect(p.total_gross).toBeGreaterThanOrEqual(p.net_after_discount);
}

describe("Authoritative Pricing Engine & Volume Calculator (Step 3.1)", () => {
  describe("Pure formula calculations across all 6 divisions", () => {
    const divisionProductCases = [
      {
        slug: "custom-die-cut-vinyl-labels",
        material: "gloss_white_vinyl",
        finishing: ["contour_die_cut"],
      },
      {
        slug: "tyvek-race-bib-numbers",
        material: "tyvek_105gsm",
        finishing: ["four_corner_punch"],
      },
      {
        slug: "rigid-correx-mtb-number-plates",
        material: "correx_4mm",
        finishing: ["cnc_contour_plate"],
      },
      {
        slug: "self-inking-business-logo-stamps",
        material: "eco_rubber_abs",
        finishing: ["coloured_ink_pad"],
      },
      {
        slug: "uv-printed-engraved-acrylic-trophies",
        material: "clear_acrylic_15mm",
        finishing: ["uv_reverse_white"],
      },
      {
        slug: "precision-laser-cut-cast-acrylic-panels",
        material: "matte_black_acrylic_3mm",
        finishing: ["flame_polished_edges"],
      },
    ] as const;

    it("computes penny-exact VAT-inclusive totals across all 6 divisions and preserves accounting identities", () => {
      for (const testCase of divisionProductCases) {
        const product = getSeedProduct(testCase.slug);
        const firstOrientation = product.allowed_orientations[0];
        if (!firstOrientation) {
          throw new Error(`No allowed orientations for ${testCase.slug}`);
        }

        for (const quantity of [1, 7, 25, 100, 250, 1000]) {
          const calc = calculatePricingFromRules({
            product,
            width_mm: product.default_width_mm,
            height_mm: product.default_height_mm,
            orientation: firstOrientation,
            material_key: testCase.material,
            finishing_keys: [...testCase.finishing],
            quantity,
            vat_rate: 0.2,
            currency: "GBP",
          });

          assertArithmeticInvariants(calc);
          expect(calc.pricing.currency).toBe("GBP");
          expect(calc.pricing.vat_rate).toBe(0.2);
          expect(calc.pricing.effective_unit_gross).toBeGreaterThan(0);
        }
      }
    });

    it("activates automatic volume discounts strictly at quantity tier floors (24 vs 25, 99 vs 100, 249 vs 250, 999 vs 1000)", () => {
      const product = getSeedProduct("custom-die-cut-vinyl-labels");
      const baseInput = {
        product,
        width_mm: 100,
        height_mm: 100,
        orientation: "square" as const,
        material_key: "gloss_white_vinyl",
        finishing_keys: [],
        vat_rate: 0.2,
        currency: "GBP",
      };

      const q24 = calculatePricingFromRules({ ...baseInput, quantity: 24 });
      expect(q24.pricing.discount_percent).toBe(0);
      expect(q24.pricing.discount_amount).toBe(0);
      expect(q24.next_tier).toEqual({
        min_qty: 25,
        max_qty: 99,
        discount_percent: 10,
        units_needed: 1,
      });

      const q25 = calculatePricingFromRules({ ...baseInput, quantity: 25 });
      expect(q25.pricing.discount_percent).toBe(10);
      expect(q25.next_tier).toEqual({
        min_qty: 100,
        max_qty: 249,
        discount_percent: 18,
        units_needed: 75,
      });

      const q99 = calculatePricingFromRules({ ...baseInput, quantity: 99 });
      expect(q99.pricing.discount_percent).toBe(10);
      expect(q99.next_tier).toEqual({
        min_qty: 100,
        max_qty: 249,
        discount_percent: 18,
        units_needed: 1,
      });

      const q100 = calculatePricingFromRules({ ...baseInput, quantity: 100 });
      expect(q100.pricing.discount_percent).toBe(18);
      expect(q100.pricing.applied_tier).toEqual({
        min_qty: 100,
        max_qty: 249,
        discount_percent: 18,
      });
      // Exact calculation: setup 12/100 = 0.12 + 1.0*0.85 = 0.97 -> subtotal 97.00, 18% off = 17.46 -> 79.54 net -> 15.91 VAT -> 95.45 gross
      expect(q100.pricing.unit_price_net).toBe(0.97);
      expect(q100.pricing.subtotal_net).toBe(97);
      expect(q100.pricing.discount_amount).toBe(17.46);
      expect(q100.pricing.net_after_discount).toBe(79.54);
      expect(q100.pricing.vat_amount).toBe(15.91);
      expect(q100.pricing.total_gross).toBe(95.45);
      assertArithmeticInvariants(q100);

      const q250 = calculatePricingFromRules({ ...baseInput, quantity: 250 });
      expect(q250.pricing.discount_percent).toBe(28);

      const q1000 = calculatePricingFromRules({ ...baseInput, quantity: 1000 });
      expect(q1000.pricing.discount_percent).toBe(35);
      expect(q1000.next_tier).toBeNull();
    });

    it("scales price accurately by dimension area, cut perimeter, material multiplier, finishing options, and VAT rate", () => {
      const acrylic = getSeedProduct("precision-laser-cut-cast-acrylic-panels");

      const small = calculatePricingFromRules({
        product: acrylic,
        width_mm: 150,
        height_mm: 100,
        orientation: "landscape",
        material_key: "matte_black_acrylic_3mm",
        finishing_keys: [],
        quantity: 10,
        vat_rate: 0.2,
        currency: "GBP",
      });

      const largeWithFinish = calculatePricingFromRules({
        product: acrylic,
        width_mm: 300,
        height_mm: 200,
        orientation: "landscape",
        material_key: "frosted_clear_acrylic_5mm",
        finishing_keys: ["flame_polished_edges", "countersunk_m4_holes"],
        quantity: 10,
        vat_rate: 0.25,
        currency: "GBP",
      });

      expect(largeWithFinish.pricing.unit_price_net).toBeGreaterThan(
        small.pricing.unit_price_net
      );
      expect(largeWithFinish.pricing.vat_rate).toBe(0.25);
      assertArithmeticInvariants(small);
      assertArithmeticInvariants(largeWithFinish);
    });

    it("throws structured 400 validation errors for out-of-range dimensions, disallowed orientation, and invalid material/finishing keys", () => {
      const bibs = getSeedProduct("tyvek-race-bib-numbers");

      try {
        calculatePricingFromRules({
          product: bibs,
          width_mm: 50,
          height_mm: 500,
          orientation: "square",
          material_key: "nonexistent_material",
          finishing_keys: ["nonexistent_finish"],
          quantity: 10,
          vat_rate: 0.2,
          currency: "GBP",
        });
        expect.fail("Expected out-of-range configuration to throw AppError");
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.statusCode).toBe(400);
        expect(appErr.code).toBe("PRICING_CONFIGURATION_INVALID");
        const details = appErr.details as Array<{ path: string; message: string }>;
        const paths = details.map((d) => d.path);
        expect(paths).toContain("width_mm");
        expect(paths).toContain("height_mm");
        expect(paths).toContain("orientation");
        expect(paths).toContain("material_key");
        expect(paths).toContain("finishing_keys");
      }
    });
  });

  describe("Live HTTP POST /api/v1/pricing/calculate endpoint", () => {
    const app = createApp();

    it(
      "calculates public visitor quote from persisted Postgres product rules, tiers, and app_settings VAT",
      async () => {
        const res99 = await request(app).post("/api/v1/pricing/calculate").send({
          product_slug: "custom-die-cut-vinyl-labels",
          width_mm: 100,
          height_mm: 100,
          orientation: "square",
          material_key: "gloss_white_vinyl",
          finishing_keys: [],
          quantity: 99,
        });

        expect(res99.status).toBe(200);
        const body99 = res99.body as PricingCalculationResult;
        expect(body99.product.slug).toBe("custom-die-cut-vinyl-labels");
        expect(body99.product.division_slug).toBe("labels_stickers");
        expect(body99.pricing.discount_percent).toBe(10);
        expect(body99.next_tier?.min_qty).toBe(100);
        expect(body99.next_tier?.units_needed).toBe(1);
        assertArithmeticInvariants(body99);

        const res100 = await request(app).post("/api/v1/pricing/calculate").send({
          product_slug: "custom-die-cut-vinyl-labels",
          width_mm: 100,
          height_mm: 100,
          orientation: "square",
          material_key: "gloss_white_vinyl",
          finishing_keys: [],
          quantity: 100,
        });

        expect(res100.status).toBe(200);
        const body100 = res100.body as PricingCalculationResult;
        expect(body100.pricing.discount_percent).toBe(18);
        expect(body100.pricing.total_gross).toBe(95.45);
        assertArithmeticInvariants(body100);
      },
      TEST_TIMEOUT_MS
    );

    it(
      "rejects out-of-range dimensions, tampered pricing fields, and unknown products",
      async () => {
        const badDimRes = await request(app)
          .post("/api/v1/pricing/calculate")
          .send({
            product_slug: "self-inking-business-logo-stamps",
            width_mm: 5,
            height_mm: 22,
            orientation: "landscape",
            material_key: "eco_rubber_abs",
            finishing_keys: [],
            quantity: 10,
          });
        expect(badDimRes.status).toBe(400);
        expect((badDimRes.body as ApiErrorBody).error.code).toBe(
          "PRICING_CONFIGURATION_INVALID"
        );

        const tamperedRes = await request(app)
          .post("/api/v1/pricing/calculate")
          .send({
            product_slug: "custom-die-cut-vinyl-labels",
            width_mm: 100,
            height_mm: 100,
            orientation: "square",
            material_key: "gloss_white_vinyl",
            finishing_keys: [],
            quantity: 10,
            total_gross: 0.01,
            discount_percent: 95,
          });
        expect(tamperedRes.status).toBe(400);
        expect((tamperedRes.body as ApiErrorBody).error.code).toBe(
          "VALIDATION_ERROR"
        );

        const dupFinishingRes = await request(app)
          .post("/api/v1/pricing/calculate")
          .send({
            product_slug: "custom-die-cut-vinyl-labels",
            width_mm: 100,
            height_mm: 100,
            orientation: "square",
            material_key: "gloss_white_vinyl",
            finishing_keys: ["contour_die_cut", "contour_die_cut"],
            quantity: 10,
          });
        expect(dupFinishingRes.status).toBe(400);
        expect((dupFinishingRes.body as ApiErrorBody).error.code).toBe(
          "VALIDATION_ERROR"
        );

        const missingRes = await request(app)
          .post("/api/v1/pricing/calculate")
          .send({
            product_slug: "missing-product-slug",
            width_mm: 100,
            height_mm: 100,
            orientation: "square",
            material_key: "gloss_white_vinyl",
            finishing_keys: [],
            quantity: 10,
          });
        expect(missingRes.status).toBe(404);
        expect((missingRes.body as ApiErrorBody).error.code).toBe(
          "PRODUCT_NOT_FOUND"
        );
      },
      TEST_TIMEOUT_MS
    );
  });
});
