import { createHash } from "node:crypto";
import type {
  DivisionSlug,
  PlaceholderAlign,
  PlaceholderFieldType,
  PricingFormulaType,
  ProductOrientation,
} from "../contracts/domain";

/**
 * Generates a deterministic RFC-4122 v5-formatted UUID from the SHA-256 hash of `seedKey`.
 * Ensures repeated seed runs upsert the exact same primary keys without creating duplicates.
 */
export function deterministicSeedUuid(seedKey: string): string {
  const digest = createHash("sha256").update(seedKey, "utf8").digest();
  const bytes = Uint8Array.from(digest.subarray(0, 16));

  // Set RFC-4122 version 5 (0101xxxx) and variant 1 (10xxxxxx) bits.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

/** Public application setting row matching `public.app_settings` and `0004_rls_policies.sql`. */
export interface SeedAppSetting {
  key: string;
  value: unknown;
}

/**
 * Public configuration defaults readable via `app_settings_public_read` RLS policy.
 */
export const SEED_APP_SETTINGS: readonly SeedAppSetting[] = [
  { key: "currency_code", value: "GBP" },
  { key: "vat_rate", value: 0.2 },
  { key: "company_name", value: "Digital Heroes Print House" },
];

/** Canonical division definition matching `public.divisions` and §FIN specs. */
export interface SeedDivision {
  slug: DivisionSlug;
  name: string;
  tagline: string;
  description: string;
  default_dpi: number;
  default_bleed_mm: number;
  default_safe_margin_mm: number;
  supports_csv_merge: boolean;
  sort_order: number;
  is_active: boolean;
}

/**
 * Six canonical print divisions with locked §FIN DPI, bleed, and safe-margin specifications.
 */
export const SEED_DIVISIONS: readonly SeedDivision[] = [
  {
    slug: "labels_stickers",
    name: "Labels & Stickers",
    tagline: "Die-cut vinyl & roll packaging labels",
    description:
      "Weatherproof polymeric vinyl labels, packaging roll stickers, and custom contour-cut decals printed at 300 DPI with 3 mm bleed.",
    default_dpi: 300,
    default_bleed_mm: 3.0,
    default_safe_margin_mm: 2.0,
    supports_csv_merge: false,
    sort_order: 1,
    is_active: true,
  },
  {
    slug: "race_event_numbers",
    name: "Race & Event Numbers",
    tagline: "Tearproof Tyvek bibs & variable-data numbering",
    description:
      "Sequential race bibs and waterproof event numbers supporting automated server-side CSV variable-data merge.",
    default_dpi: 300,
    default_bleed_mm: 3.0,
    default_safe_margin_mm: 5.0,
    supports_csv_merge: true,
    sort_order: 2,
    is_active: true,
  },
  {
    slug: "mtb_boards",
    name: "MTB Boards",
    tagline: "Rigid Correx & PVC downhill number plates",
    description:
      "High-impact handlebar number boards with heavy 5 mm bleed, 8 mm safe zone, and variable rider data merge support.",
    default_dpi: 300,
    default_bleed_mm: 5.0,
    default_safe_margin_mm: 8.0,
    supports_csv_merge: true,
    sort_order: 3,
    is_active: true,
  },
  {
    slug: "stamps",
    name: "Stamps",
    tagline: "600 DPI laser-etched rubber & self-inking mounts",
    description:
      "High-resolution 600 DPI laser-engraved stamp plates for crisp fine-line logos, return addresses, and packaging marks.",
    default_dpi: 600,
    default_bleed_mm: 0.0,
    default_safe_margin_mm: 2.0,
    supports_csv_merge: false,
    sort_order: 4,
    is_active: true,
  },
  {
    slug: "trophies",
    name: "Trophies",
    tagline: "UV-printed acrylic awards & anodised plaques",
    description:
      "Custom-sized presentation trophies and metal plaques supporting personalised recipient and category CSV merge.",
    default_dpi: 300,
    default_bleed_mm: 2.0,
    default_safe_margin_mm: 4.0,
    supports_csv_merge: true,
    sort_order: 5,
    is_active: true,
  },
  {
    slug: "laser_cut_work",
    name: "Laser-Cut Work",
    tagline: "Precision cut cast acrylic & architectural plywood",
    description:
      "Custom dimension panels, badges, and architectural signage cut to vector paths in cast acrylic and Baltic birch.",
    default_dpi: 300,
    default_bleed_mm: 2.0,
    default_safe_margin_mm: 3.0,
    supports_csv_merge: false,
    sort_order: 6,
    is_active: true,
  },
];

/** Material specification entry persisted inside `products.materials` JSONB. */
export interface ProductMaterialOption {
  key: string;
  label: string;
  multiplier: number;
  rate_per_100cm2: number;
  thickness_mm?: number | undefined;
}

/** Finishing option entry persisted inside `products.finishing_options` JSONB. */
export interface ProductFinishingOption {
  key: string;
  label: string;
  unit_add: number;
  setup_add: number;
}

/** Parameter-driven, SKU-less product definition matching `public.products`. */
export interface SeedProduct {
  division_slug: DivisionSlug;
  slug: string;
  name: string;
  summary: string;
  pricing_formula_type: PricingFormulaType;
  min_width_mm: number;
  max_width_mm: number;
  min_height_mm: number;
  max_height_mm: number;
  default_width_mm: number;
  default_height_mm: number;
  allowed_orientations: readonly ProductOrientation[];
  materials: readonly ProductMaterialOption[];
  finishing_options: readonly ProductFinishingOption[];
  base_setup_fee: number;
  base_unit_rate: number;
  xero_account_code: string;
  xero_tax_type: string;
  is_active: boolean;
}

/**
 * Twelve strictly SKU-less parameter-driven products (2 per division).
 */
export const SEED_PRODUCTS: readonly SeedProduct[] = [
  // 1. labels_stickers
  {
    division_slug: "labels_stickers",
    slug: "custom-die-cut-vinyl-labels",
    name: "Custom Die-Cut Vinyl Labels",
    summary:
      "Weather-resistant polymeric vinyl labels cut to custom dimensions with UV gloss or matte protection.",
    pricing_formula_type: "area_tiered",
    min_width_mm: 20,
    max_width_mm: 1000,
    min_height_mm: 20,
    max_height_mm: 1000,
    default_width_mm: 100,
    default_height_mm: 100,
    allowed_orientations: ["square", "landscape", "portrait"],
    materials: [
      {
        key: "gloss_white_vinyl",
        label: "Gloss White Polymeric Vinyl",
        multiplier: 1.0,
        rate_per_100cm2: 0.85,
        thickness_mm: 0.1,
      },
      {
        key: "matte_waterproof_vinyl",
        label: "Matte Waterproof Vinyl",
        multiplier: 1.1,
        rate_per_100cm2: 0.95,
        thickness_mm: 0.1,
      },
      {
        key: "brushed_metallic_vinyl",
        label: "Brushed Metallic Silver Vinyl",
        multiplier: 1.35,
        rate_per_100cm2: 1.25,
        thickness_mm: 0.12,
      },
    ],
    finishing_options: [
      {
        key: "contour_die_cut",
        label: "Custom Contour Die-Cut",
        unit_add: 0.04,
        setup_add: 8.0,
      },
      {
        key: "uv_gloss_laminate",
        label: "UV Gloss Overlaminate",
        unit_add: 0.06,
        setup_add: 5.0,
      },
      {
        key: "low_tack_adhesive",
        label: "Removable Low-Tack Adhesive",
        unit_add: 0.02,
        setup_add: 0.0,
      },
    ],
    base_setup_fee: 12.0,
    base_unit_rate: 0.45,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "labels_stickers",
    slug: "roll-sheet-packaging-stickers",
    name: "Roll & Sheet Packaging Stickers",
    summary:
      "Production packaging labels supplied on kiss-cut A4 sheets or 76 mm core applicator rolls.",
    pricing_formula_type: "area_tiered",
    min_width_mm: 15,
    max_width_mm: 300,
    min_height_mm: 15,
    max_height_mm: 300,
    default_width_mm: 90,
    default_height_mm: 55,
    allowed_orientations: ["landscape", "portrait", "square"],
    materials: [
      {
        key: "semi_gloss_paper",
        label: "Semi-Gloss Coated Paper",
        multiplier: 1.0,
        rate_per_100cm2: 0.55,
        thickness_mm: 0.08,
      },
      {
        key: "recycled_kraft_paper",
        label: "Matte Recycled Kraft Stock",
        multiplier: 1.15,
        rate_per_100cm2: 0.65,
        thickness_mm: 0.09,
      },
      {
        key: "clear_bopp_film",
        label: "Clear BOPP Polypropylene Film",
        multiplier: 1.25,
        rate_per_100cm2: 0.8,
        thickness_mm: 0.06,
      },
    ],
    finishing_options: [
      {
        key: "kiss_cut_sheets",
        label: "Kiss-Cut on A4 Sheets",
        unit_add: 0.02,
        setup_add: 4.0,
      },
      {
        key: "wound_76mm_rolls",
        label: "Wound on 76 mm Core Rolls",
        unit_add: 0.05,
        setup_add: 12.0,
      },
      {
        key: "matte_scuff_varnish",
        label: "Scuff-Resistant Matte Varnish",
        unit_add: 0.03,
        setup_add: 5.0,
      },
    ],
    base_setup_fee: 10.0,
    base_unit_rate: 0.25,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },

  // 2. race_event_numbers
  {
    division_slug: "race_event_numbers",
    slug: "tyvek-race-bib-numbers",
    name: "Tyvek Race Bib Numbers",
    summary:
      "Tearproof, sweat-resistant Tyvek running bibs with CSV variable competitor numbers and names.",
    pricing_formula_type: "unit_tiered",
    min_width_mm: 140,
    max_width_mm: 300,
    min_height_mm: 100,
    max_height_mm: 240,
    default_width_mm: 210,
    default_height_mm: 148,
    allowed_orientations: ["landscape", "portrait"],
    materials: [
      {
        key: "tyvek_105gsm",
        label: "105gsm DuPont Tyvek Tearproof",
        multiplier: 1.0,
        rate_per_100cm2: 0.35,
        thickness_mm: 0.14,
      },
      {
        key: "tyvek_160gsm_heavy",
        label: "160gsm Heavy Event Tyvek",
        multiplier: 1.2,
        rate_per_100cm2: 0.45,
        thickness_mm: 0.21,
      },
    ],
    finishing_options: [
      {
        key: "four_corner_punch",
        label: "4-Corner 5 mm Pin Holes",
        unit_add: 0.05,
        setup_add: 5.0,
      },
      {
        key: "safety_pins_pack",
        label: "4x Safety Pins Collated per Bib",
        unit_add: 0.12,
        setup_add: 0.0,
      },
      {
        key: "perforated_bag_stub",
        label: "Perforated Baggage Tear-Off Stub",
        unit_add: 0.1,
        setup_add: 15.0,
      },
    ],
    base_setup_fee: 18.0,
    base_unit_rate: 0.85,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "race_event_numbers",
    slug: "waterproof-triathlon-trail-numbers",
    name: "Waterproof Triathlon & Trail Numbers",
    summary:
      "Heavy-duty waterproof synthetic bibs built for open-water triathlon transitions and ultra-trail stages.",
    pricing_formula_type: "unit_tiered",
    min_width_mm: 100,
    max_width_mm: 280,
    min_height_mm: 80,
    max_height_mm: 220,
    default_width_mm: 190,
    default_height_mm: 140,
    allowed_orientations: ["landscape", "portrait"],
    materials: [
      {
        key: "synth_poly_250um",
        label: "250um Waterproof Polypropylene",
        multiplier: 1.0,
        rate_per_100cm2: 0.48,
        thickness_mm: 0.25,
      },
      {
        key: "synth_ultra_350um",
        label: "350um Ultra-Tough PVC-Free Synth",
        multiplier: 1.25,
        rate_per_100cm2: 0.6,
        thickness_mm: 0.35,
      },
    ],
    finishing_options: [
      {
        key: "rounded_corners",
        label: "6 mm Rounded Safety Corners",
        unit_add: 0.04,
        setup_add: 4.0,
      },
      {
        key: "brass_eyelets",
        label: "4x Corrosion-Resistant Eyelets",
        unit_add: 0.28,
        setup_add: 10.0,
      },
      {
        key: "helmet_seatpost_strip",
        label: "Matching Helmet & Seatpost Decal Strip",
        unit_add: 0.35,
        setup_add: 12.0,
      },
    ],
    base_setup_fee: 20.0,
    base_unit_rate: 1.15,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },

  // 3. mtb_boards
  {
    division_slug: "mtb_boards",
    slug: "rigid-correx-mtb-number-plates",
    name: "Rigid Correx MTB Number Plates",
    summary:
      "Lightweight fluted Correx mountain bike plates with 5 mm bleed and variable rider/class merge.",
    pricing_formula_type: "unit_tiered",
    min_width_mm: 150,
    max_width_mm: 260,
    min_height_mm: 140,
    max_height_mm: 250,
    default_width_mm: 200,
    default_height_mm: 185,
    allowed_orientations: ["portrait", "landscape"],
    materials: [
      {
        key: "correx_4mm",
        label: "4 mm Fluted Correx Polypropylene",
        multiplier: 1.0,
        rate_per_100cm2: 0.9,
        thickness_mm: 4.0,
      },
      {
        key: "correx_6mm_twinwall",
        label: "6 mm Heavy-Duty Twinwall Correx",
        multiplier: 1.3,
        rate_per_100cm2: 1.2,
        thickness_mm: 6.0,
      },
    ],
    finishing_options: [
      {
        key: "cnc_contour_plate",
        label: "CNC Contour Profile Cut",
        unit_add: 0.35,
        setup_add: 15.0,
      },
      {
        key: "cable_tie_slots",
        label: "4-Slot Handlebar Cable-Tie Punches",
        unit_add: 0.1,
        setup_add: 0.0,
      },
      {
        key: "anti_scuff_uv_lam",
        label: "Heavy-Duty Anti-Scuff UV Laminate",
        unit_add: 0.4,
        setup_add: 10.0,
      },
    ],
    base_setup_fee: 22.0,
    base_unit_rate: 2.4,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "mtb_boards",
    slug: "heavy-duty-pvc-enduro-front-plates",
    name: "Heavy-Duty PVC Enduro Front Plates",
    summary:
      "Flexible high-impact PVC front race boards engineered for wet downhill and multi-stage enduro races.",
    pricing_formula_type: "unit_tiered",
    min_width_mm: 150,
    max_width_mm: 260,
    min_height_mm: 140,
    max_height_mm: 250,
    default_width_mm: 195,
    default_height_mm: 180,
    allowed_orientations: ["portrait", "landscape"],
    materials: [
      {
        key: "pvc_1mm_flex",
        label: "1 mm Flexible High-Impact PVC",
        multiplier: 1.0,
        rate_per_100cm2: 1.35,
        thickness_mm: 1.0,
      },
      {
        key: "pvc_2mm_rigid",
        label: "2 mm Rigid Endurance PVC",
        multiplier: 1.25,
        rate_per_100cm2: 1.65,
        thickness_mm: 2.0,
      },
    ],
    finishing_options: [
      {
        key: "matte_mud_laminate",
        label: "Matte Mud-Shedding Overlaminate",
        unit_add: 0.45,
        setup_add: 12.0,
      },
      {
        key: "cable_tie_bundle",
        label: "Black UV-Stabilised Zip Ties (4-Pack)",
        unit_add: 0.25,
        setup_add: 0.0,
      },
      {
        key: "fork_crown_relief",
        label: "CNC Fork-Crown Relief Cutout",
        unit_add: 0.4,
        setup_add: 18.0,
      },
    ],
    base_setup_fee: 25.0,
    base_unit_rate: 3.1,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },

  // 4. stamps
  {
    division_slug: "stamps",
    slug: "self-inking-business-logo-stamps",
    name: "Self-Inking Business & Logo Stamps",
    summary:
      "600 DPI laser-etched rubber die mounted in a precision self-inking mechanism for sharp repeat impressions.",
    pricing_formula_type: "engraving_plate",
    min_width_mm: 15,
    max_width_mm: 110,
    min_height_mm: 10,
    max_height_mm: 75,
    default_width_mm: 58,
    default_height_mm: 22,
    allowed_orientations: ["landscape", "square", "portrait"],
    materials: [
      {
        key: "eco_rubber_abs",
        label: "600 DPI Eco Rubber + ABS Housing",
        multiplier: 1.0,
        rate_per_100cm2: 2.2,
        thickness_mm: 3.0,
      },
      {
        key: "commercial_steel_mount",
        label: "Heavy-Duty Steel-Frame Commercial Mount",
        multiplier: 1.45,
        rate_per_100cm2: 3.1,
        thickness_mm: 3.0,
      },
    ],
    finishing_options: [
      {
        key: "black_ink_pad",
        label: "Black Archival Ink Cartridge",
        unit_add: 0.0,
        setup_add: 0.0,
      },
      {
        key: "coloured_ink_pad",
        label: "Navy Blue or Crimson Ink Cartridge",
        unit_add: 1.2,
        setup_add: 0.0,
      },
      {
        key: "spare_pad_twinpack",
        label: "Replacement Ink Pad Twin-Pack",
        unit_add: 4.5,
        setup_add: 0.0,
      },
    ],
    base_setup_fee: 8.0,
    base_unit_rate: 14.5,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "stamps",
    slug: "traditional-wooden-handle-rubber-stamps",
    name: "Traditional Wooden Handle Rubber Stamps",
    summary:
      "Deep-etched natural rubber mounted on ergonomic hardwood blocks for craft packaging and wax-free branding.",
    pricing_formula_type: "engraving_plate",
    min_width_mm: 20,
    max_width_mm: 160,
    min_height_mm: 20,
    max_height_mm: 120,
    default_width_mm: 75,
    default_height_mm: 45,
    allowed_orientations: ["landscape", "square", "portrait"],
    materials: [
      {
        key: "beechwood_grey_rubber",
        label: "Beechwood Handle + Natural Grey Rubber",
        multiplier: 1.0,
        rate_per_100cm2: 1.8,
        thickness_mm: 2.5,
      },
      {
        key: "walnut_deep_etch",
        label: "Oiled Walnut Block + Deep-Etch Packaging Rubber",
        multiplier: 1.35,
        rate_per_100cm2: 2.4,
        thickness_mm: 3.0,
      },
    ],
    finishing_options: [
      {
        key: "foam_cushion_layer",
        label: "2 mm Compression Foam Cushion Mount",
        unit_add: 0.8,
        setup_add: 0.0,
      },
      {
        key: "pigment_ink_pad",
        label: "Large Dry-Pigment Desktop Ink Pad",
        unit_add: 5.5,
        setup_add: 0.0,
      },
    ],
    base_setup_fee: 10.0,
    base_unit_rate: 12.0,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },

  // 5. trophies
  {
    division_slug: "trophies",
    slug: "uv-printed-engraved-acrylic-trophies",
    name: "UV-Printed & Engraved Acrylic Trophies",
    summary:
      "Freestanding diamond-polished cast acrylic awards with full-colour UV reverse printing and variable winner engraving.",
    pricing_formula_type: "engraving_plate",
    min_width_mm: 80,
    max_width_mm: 250,
    min_height_mm: 100,
    max_height_mm: 320,
    default_width_mm: 140,
    default_height_mm: 200,
    allowed_orientations: ["portrait", "landscape", "square"],
    materials: [
      {
        key: "clear_acrylic_15mm",
        label: "15 mm Optical Clear Cast Acrylic",
        multiplier: 1.0,
        rate_per_100cm2: 2.8,
        thickness_mm: 15.0,
      },
      {
        key: "jade_acrylic_20mm",
        label: "20 mm Diamond-Polished Jade Acrylic",
        multiplier: 1.3,
        rate_per_100cm2: 3.6,
        thickness_mm: 20.0,
      },
    ],
    finishing_options: [
      {
        key: "uv_reverse_white",
        label: "Full-Colour UV Reverse Print + White Ink",
        unit_add: 2.5,
        setup_add: 12.0,
      },
      {
        key: "laser_engrave_infill",
        label: "Deep CO2 Laser Engraving + Silver Infill",
        unit_add: 3.2,
        setup_add: 15.0,
      },
      {
        key: "velvet_presentation_box",
        label: "Velvet-Lined Presentation Box",
        unit_add: 4.8,
        setup_add: 0.0,
      },
    ],
    base_setup_fee: 24.0,
    base_unit_rate: 18.5,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "trophies",
    slug: "brushed-aluminium-presentation-plaques",
    name: "Brushed Aluminium Presentation Plaques",
    summary:
      "Anodised brushed metal plaques with high-contrast UV cure graphics and optional walnut backing plinth.",
    pricing_formula_type: "engraving_plate",
    min_width_mm: 100,
    max_width_mm: 400,
    min_height_mm: 70,
    max_height_mm: 300,
    default_width_mm: 220,
    default_height_mm: 150,
    allowed_orientations: ["landscape", "portrait"],
    materials: [
      {
        key: "brushed_silver_1_5mm",
        label: "1.5 mm Brushed Silver Anodised Aluminium",
        multiplier: 1.0,
        rate_per_100cm2: 2.4,
        thickness_mm: 1.5,
      },
      {
        key: "brushed_gold_2mm",
        label: "2.0 mm Brushed Champagne Gold Aluminium",
        multiplier: 1.2,
        rate_per_100cm2: 2.9,
        thickness_mm: 2.0,
      },
    ],
    finishing_options: [
      {
        key: "walnut_plinth",
        label: "Solid American Walnut Backing Plinth",
        unit_add: 6.5,
        setup_add: 10.0,
      },
      {
        key: "satin_standoffs",
        label: "4x Satin Chrome Wall Standoffs",
        unit_add: 3.8,
        setup_add: 0.0,
      },
      {
        key: "bevelled_edges",
        label: "45-Degree Bevelled Polished Edges",
        unit_add: 2.2,
        setup_add: 8.0,
      },
    ],
    base_setup_fee: 20.0,
    base_unit_rate: 16.0,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },

  // 6. laser_cut_work
  {
    division_slug: "laser_cut_work",
    slug: "precision-laser-cut-cast-acrylic-panels",
    name: "Precision Laser-Cut Cast Acrylic Panels",
    summary:
      "Custom perimeter laser-cut acrylic fascias, display panels, and engraved architectural plates.",
    pricing_formula_type: "cut_perimeter_area",
    min_width_mm: 30,
    max_width_mm: 900,
    min_height_mm: 30,
    max_height_mm: 600,
    default_width_mm: 300,
    default_height_mm: 200,
    allowed_orientations: ["landscape", "portrait", "square"],
    materials: [
      {
        key: "matte_black_acrylic_3mm",
        label: "3 mm Matte Black Cast Acrylic",
        multiplier: 1.0,
        rate_per_100cm2: 1.45,
        thickness_mm: 3.0,
      },
      {
        key: "frosted_clear_acrylic_5mm",
        label: "5 mm Frosted Clear Cast Acrylic",
        multiplier: 1.35,
        rate_per_100cm2: 1.95,
        thickness_mm: 5.0,
      },
      {
        key: "opal_diffuser_acrylic_5mm",
        label: "5 mm Opal LED Diffuser Acrylic",
        multiplier: 1.4,
        rate_per_100cm2: 2.05,
        thickness_mm: 5.0,
      },
    ],
    finishing_options: [
      {
        key: "flame_polished_edges",
        label: "Flame-Polished Outer Edges",
        unit_add: 1.1,
        setup_add: 10.0,
      },
      {
        key: "countersunk_m4_holes",
        label: "4x Countersunk M4 Mounting Holes",
        unit_add: 0.6,
        setup_add: 5.0,
      },
      {
        key: "vhb_backing_tape",
        label: "3M VHB Structural Backing Tape",
        unit_add: 1.5,
        setup_add: 6.0,
      },
    ],
    base_setup_fee: 18.0,
    base_unit_rate: 6.5,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
  {
    division_slug: "laser_cut_work",
    slug: "laser-cut-birch-plywood-badges-signs",
    name: "Laser-Cut Birch Plywood Badges & Signs",
    summary:
      "Cleanly laser-cut and engraved Baltic birch plywood badges, door signs, and retail displays.",
    pricing_formula_type: "cut_perimeter_area",
    min_width_mm: 25,
    max_width_mm: 800,
    min_height_mm: 25,
    max_height_mm: 600,
    default_width_mm: 180,
    default_height_mm: 120,
    allowed_orientations: ["landscape", "portrait", "square"],
    materials: [
      {
        key: "baltic_birch_3mm",
        label: "3 mm B/BB Baltic Birch Plywood",
        multiplier: 1.0,
        rate_per_100cm2: 0.95,
        thickness_mm: 3.0,
      },
      {
        key: "baltic_birch_6mm",
        label: "6 mm Architectural Birch Plywood",
        multiplier: 1.35,
        rate_per_100cm2: 1.35,
        thickness_mm: 6.0,
      },
      {
        key: "walnut_veneered_mdf_4mm",
        label: "4 mm American Walnut Veneered MDF",
        multiplier: 1.45,
        rate_per_100cm2: 1.6,
        thickness_mm: 4.0,
      },
    ],
    finishing_options: [
      {
        key: "hand_sanded_face",
        label: "Hand-Sanded Soot-Free Surface",
        unit_add: 0.75,
        setup_add: 8.0,
      },
      {
        key: "hardwax_oil_seal",
        label: "Clear Satin Hardwax Oil Seal",
        unit_add: 1.2,
        setup_add: 10.0,
      },
      {
        key: "magnetic_pin_backing",
        label: "Magnetic Clasp / Brooch Pin Backing",
        unit_add: 0.85,
        setup_add: 0.0,
      },
    ],
    base_setup_fee: 15.0,
    base_unit_rate: 4.2,
    xero_account_code: "200",
    xero_tax_type: "OUTPUT2",
    is_active: true,
  },
];

/** Volume discount tier matching `public.pricing_tiers`. */
export interface SeedVolumeTier {
  min_qty: number;
  max_qty: number | null;
  discount_percent: number;
}

/**
 * Standard 5-tier volume discount schedule applied identically across all configurable products.
 */
export const SEED_VOLUME_TIERS: readonly SeedVolumeTier[] = [
  { min_qty: 1, max_qty: 24, discount_percent: 0 },
  { min_qty: 25, max_qty: 99, discount_percent: 10 },
  { min_qty: 100, max_qty: 249, discount_percent: 18 },
  { min_qty: 250, max_qty: 999, discount_percent: 28 },
  { min_qty: 1000, max_qty: null, discount_percent: 35 },
];

/** Canvas metadata stored in `product_templates.canvas_config`. */
export interface TemplateCanvasConfig {
  bleed_mm: number;
  safe_margin_mm: number;
  dpi: number;
  background_color: string;
}

/** Placeholder constraint matching `public.design_placeholders` columns. */
export interface SeedPlaceholderRule {
  key: string;
  label: string;
  field_type: PlaceholderFieldType;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  height_mm: number;
  rotation_deg: number;
  shrink_to_fit: boolean;
  min_font_size_pt: number;
  max_font_size_pt: number;
  tracking_min_em: number;
  tracking_max_em: number;
  max_lines: number;
  align: PlaceholderAlign;
  font_family: string;
  default_color: string;
  required: boolean;
}

/** Designer template record with deterministic UUID and constrained placeholders. */
export interface SeedTemplate {
  id: string;
  division_slug: DivisionSlug;
  product_slug: string;
  name: string;
  preview_image_url: string;
  canvas_config: TemplateCanvasConfig;
  is_active: boolean;
  placeholders: readonly SeedPlaceholderRule[];
}

/**
 * Six designer templates (one per division) with every placeholder bounded inside
 * `(safe_margin_mm .. default_width_mm - safe_margin_mm)` x `(safe_margin_mm .. default_height_mm - safe_margin_mm)`.
 */
export const SEED_TEMPLATES: readonly SeedTemplate[] = [
  {
    id: deterministicSeedUuid("template:labels_stickers:square-brand-badge"),
    division_slug: "labels_stickers",
    product_slug: "custom-die-cut-vinyl-labels",
    name: "Square Brand Badge Label",
    preview_image_url: "/images/templates/square-brand-badge.svg",
    canvas_config: {
      bleed_mm: 3.0,
      safe_margin_mm: 2.0,
      dpi: 300,
      background_color: "#FAF9F5",
    },
    is_active: true,
    placeholders: [
      {
        key: "brand_logo",
        label: "Brand Mark / Logo",
        field_type: "logo",
        x_mm: 30,
        y_mm: 8,
        width_mm: 40,
        height_mm: 26,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 8,
        max_font_size_pt: 24,
        tracking_min_em: -0.02,
        tracking_max_em: 0.08,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: false,
      },
      {
        key: "headline",
        label: "Product Headline",
        field_type: "text",
        x_mm: 8,
        y_mm: 40,
        width_mm: 84,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 9,
        max_font_size_pt: 26,
        tracking_min_em: -0.04,
        tracking_max_em: 0.08,
        max_lines: 2,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "batch_note",
        label: "Origin / Batch Line",
        field_type: "text",
        x_mm: 10,
        y_mm: 68,
        width_mm: 80,
        height_mm: 18,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 7,
        max_font_size_pt: 14,
        tracking_min_em: 0.0,
        tracking_max_em: 0.14,
        max_lines: 1,
        align: "center",
        font_family: "JetBrains Mono",
        default_color: "#D97757",
        required: false,
      },
    ],
  },
  {
    id: deterministicSeedUuid("template:race_event_numbers:a5-marathon-bib"),
    division_slug: "race_event_numbers",
    product_slug: "tyvek-race-bib-numbers",
    name: "A5 Marathon & Trail Bib",
    preview_image_url: "/images/templates/a5-marathon-bib.svg",
    canvas_config: {
      bleed_mm: 3.0,
      safe_margin_mm: 5.0,
      dpi: 300,
      background_color: "#FFFFFF",
    },
    is_active: true,
    placeholders: [
      {
        key: "sponsor_logo",
        label: "Event / Sponsor Logo",
        field_type: "logo",
        x_mm: 12,
        y_mm: 10,
        width_mm: 50,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 8,
        max_font_size_pt: 20,
        tracking_min_em: -0.02,
        tracking_max_em: 0.06,
        max_lines: 1,
        align: "left",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: false,
      },
      {
        key: "event_title",
        label: "Race Header",
        field_type: "text",
        x_mm: 68,
        y_mm: 10,
        width_mm: 130,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 10,
        max_font_size_pt: 28,
        tracking_min_em: -0.03,
        tracking_max_em: 0.1,
        max_lines: 1,
        align: "right",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "bib_number",
        label: "Competitor Bib Number",
        field_type: "variable_text",
        x_mm: 20,
        y_mm: 42,
        width_mm: 170,
        height_mm: 64,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 36,
        max_font_size_pt: 120,
        tracking_min_em: -0.05,
        tracking_max_em: 0.05,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "runner_name",
        label: "Runner Name / Wave",
        field_type: "variable_text",
        x_mm: 25,
        y_mm: 112,
        width_mm: 160,
        height_mm: 22,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 12,
        max_font_size_pt: 28,
        tracking_min_em: 0.0,
        tracking_max_em: 0.12,
        max_lines: 1,
        align: "center",
        font_family: "Inter",
        default_color: "#D97757",
        required: false,
      },
    ],
  },
  {
    id: deterministicSeedUuid("template:mtb_boards:enduro-handlebar-plate"),
    division_slug: "mtb_boards",
    product_slug: "rigid-correx-mtb-number-plates",
    name: "Downhill & Enduro Handlebar Plate",
    preview_image_url: "/images/templates/enduro-handlebar-plate.svg",
    canvas_config: {
      bleed_mm: 5.0,
      safe_margin_mm: 8.0,
      dpi: 300,
      background_color: "#FFFFFF",
    },
    is_active: true,
    placeholders: [
      {
        key: "series_logo",
        label: "Series / Club Crest",
        field_type: "logo",
        x_mm: 16,
        y_mm: 14,
        width_mm: 56,
        height_mm: 28,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 8,
        max_font_size_pt: 20,
        tracking_min_em: -0.02,
        tracking_max_em: 0.06,
        max_lines: 1,
        align: "left",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: false,
      },
      {
        key: "category_tag",
        label: "Rider Category",
        field_type: "variable_text",
        x_mm: 80,
        y_mm: 16,
        width_mm: 104,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 11,
        max_font_size_pt: 24,
        tracking_min_em: 0.0,
        tracking_max_em: 0.12,
        max_lines: 1,
        align: "right",
        font_family: "Space Grotesk",
        default_color: "#D97757",
        required: true,
      },
      {
        key: "plate_number",
        label: "Plate Number",
        field_type: "variable_text",
        x_mm: 18,
        y_mm: 50,
        width_mm: 164,
        height_mm: 86,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 44,
        max_font_size_pt: 140,
        tracking_min_em: -0.05,
        tracking_max_em: 0.04,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "rider_name",
        label: "Rider Name / Team",
        field_type: "variable_text",
        x_mm: 24,
        y_mm: 144,
        width_mm: 152,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 10,
        max_font_size_pt: 24,
        tracking_min_em: 0.0,
        tracking_max_em: 0.1,
        max_lines: 1,
        align: "center",
        font_family: "Inter",
        default_color: "#141413",
        required: false,
      },
    ],
  },
  {
    id: deterministicSeedUuid("template:stamps:business-return-stamp"),
    division_slug: "stamps",
    product_slug: "self-inking-business-logo-stamps",
    name: "Rectangular Business & Logo Stamp",
    preview_image_url: "/images/templates/business-return-stamp.svg",
    canvas_config: {
      bleed_mm: 0.0,
      safe_margin_mm: 2.0,
      dpi: 600,
      background_color: "#FFFFFF",
    },
    is_active: true,
    placeholders: [
      {
        key: "mark_logo",
        label: "Monochrome Stamp Emblem",
        field_type: "logo",
        x_mm: 3,
        y_mm: 3,
        width_mm: 14,
        height_mm: 14,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 6,
        max_font_size_pt: 14,
        tracking_min_em: 0.0,
        tracking_max_em: 0.06,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: false,
      },
      {
        key: "company_title",
        label: "Company / Studio Name",
        field_type: "text",
        x_mm: 19,
        y_mm: 3,
        width_mm: 35,
        height_mm: 8,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 6,
        max_font_size_pt: 14,
        tracking_min_em: -0.02,
        tracking_max_em: 0.08,
        max_lines: 1,
        align: "left",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "contact_line",
        label: "Address / Web Line",
        field_type: "text",
        x_mm: 19,
        y_mm: 12,
        width_mm: 35,
        height_mm: 7,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 5,
        max_font_size_pt: 10,
        tracking_min_em: 0.0,
        tracking_max_em: 0.08,
        max_lines: 2,
        align: "left",
        font_family: "Inter",
        default_color: "#141413",
        required: true,
      },
    ],
  },
  {
    id: deterministicSeedUuid("template:trophies:championship-acrylic-award"),
    division_slug: "trophies",
    product_slug: "uv-printed-engraved-acrylic-trophies",
    name: "Championship Acrylic Presentation Award",
    preview_image_url: "/images/templates/championship-acrylic-award.svg",
    canvas_config: {
      bleed_mm: 2.0,
      safe_margin_mm: 4.0,
      dpi: 300,
      background_color: "#FAF9F5",
    },
    is_active: true,
    placeholders: [
      {
        key: "crest_logo",
        label: "Organisation Crest",
        field_type: "logo",
        x_mm: 45,
        y_mm: 14,
        width_mm: 50,
        height_mm: 38,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 8,
        max_font_size_pt: 22,
        tracking_min_em: -0.02,
        tracking_max_em: 0.06,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: false,
      },
      {
        key: "award_title",
        label: "Award Category Title",
        field_type: "text",
        x_mm: 14,
        y_mm: 62,
        width_mm: 112,
        height_mm: 36,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 12,
        max_font_size_pt: 32,
        tracking_min_em: -0.02,
        tracking_max_em: 0.1,
        max_lines: 2,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#141413",
        required: true,
      },
      {
        key: "recipient_name",
        label: "Recipient Name",
        field_type: "variable_text",
        x_mm: 14,
        y_mm: 108,
        width_mm: 112,
        height_mm: 36,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 14,
        max_font_size_pt: 34,
        tracking_min_em: -0.03,
        tracking_max_em: 0.08,
        max_lines: 2,
        align: "center",
        font_family: "Inter",
        default_color: "#D97757",
        required: true,
      },
      {
        key: "event_date",
        label: "Year / Location",
        field_type: "variable_text",
        x_mm: 20,
        y_mm: 154,
        width_mm: 100,
        height_mm: 24,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 9,
        max_font_size_pt: 18,
        tracking_min_em: 0.0,
        tracking_max_em: 0.14,
        max_lines: 1,
        align: "center",
        font_family: "JetBrains Mono",
        default_color: "#141413",
        required: false,
      },
    ],
  },
  {
    id: deterministicSeedUuid("template:laser_cut_work:architectural-acrylic-fascia"),
    division_slug: "laser_cut_work",
    product_slug: "precision-laser-cut-cast-acrylic-panels",
    name: "Architectural Acrylic Fascia Panel",
    preview_image_url: "/images/templates/architectural-acrylic-fascia.svg",
    canvas_config: {
      bleed_mm: 2.0,
      safe_margin_mm: 3.0,
      dpi: 300,
      background_color: "#141413",
    },
    is_active: true,
    placeholders: [
      {
        key: "emblem_mark",
        label: "Cut / Engraved Emblem",
        field_type: "logo",
        x_mm: 20,
        y_mm: 24,
        width_mm: 60,
        height_mm: 60,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 10,
        max_font_size_pt: 28,
        tracking_min_em: -0.02,
        tracking_max_em: 0.08,
        max_lines: 1,
        align: "center",
        font_family: "Space Grotesk",
        default_color: "#FAF9F5",
        required: false,
      },
      {
        key: "panel_heading",
        label: "Primary Signage Heading",
        field_type: "text",
        x_mm: 92,
        y_mm: 28,
        width_mm: 188,
        height_mm: 54,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 16,
        max_font_size_pt: 48,
        tracking_min_em: -0.03,
        tracking_max_em: 0.1,
        max_lines: 2,
        align: "left",
        font_family: "Space Grotesk",
        default_color: "#FAF9F5",
        required: true,
      },
      {
        key: "panel_subtext",
        label: "Suite / Specification Subtext",
        field_type: "text",
        x_mm: 20,
        y_mm: 104,
        width_mm: 260,
        height_mm: 64,
        rotation_deg: 0,
        shrink_to_fit: true,
        min_font_size_pt: 12,
        max_font_size_pt: 30,
        tracking_min_em: 0.0,
        tracking_max_em: 0.12,
        max_lines: 3,
        align: "left",
        font_family: "JetBrains Mono",
        default_color: "#D97757",
        required: false,
      },
    ],
  },
];

/** Live work gallery item matching `public.gallery_items`. */
export interface SeedGalleryItem {
  id: string;
  division_slug: DivisionSlug;
  title: string;
  spec_caption: string;
  image_url: string;
  sort_order: number;
  is_published: boolean;
}

/**
 * Twelve Live Work Gallery showcase items (2 per division) with deterministic IDs.
 */
export const SEED_GALLERY_ITEMS: readonly SeedGalleryItem[] = [
  {
    id: deterministicSeedUuid("gallery:roastery-die-cut-vinyl-seals"),
    division_slug: "labels_stickers",
    title: "Small-Batch Roastery Die-Cut Seals",
    spec_caption: "90 x 90 mm • Matte Waterproof Vinyl • UV Gloss Overlaminate • 300 DPI",
    image_url: "/images/gallery/roastery-die-cut-vinyl-seals.svg",
    sort_order: 1,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:botanical-kraft-roll-labels"),
    division_slug: "labels_stickers",
    title: "Botanical Apothecary Kraft Roll Labels",
    spec_caption: "90 x 55 mm • Recycled Kraft Stock • 76 mm Core Rolls • 3 mm Bleed",
    image_url: "/images/gallery/botanical-kraft-roll-labels.svg",
    sort_order: 2,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:pennine-marathon-tyvek-bibs"),
    division_slug: "race_event_numbers",
    title: "Pennine Half-Marathon Tyvek Bib Series",
    spec_caption: "210 x 148 mm • 105gsm DuPont Tyvek • CSV Merged 1,500 Runners • 300 DPI",
    image_url: "/images/gallery/pennine-marathon-tyvek-bibs.svg",
    sort_order: 3,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:coastal-triathlon-synth-bibs"),
    division_slug: "race_event_numbers",
    title: "Coastal Olympic Triathlon Number Pack",
    spec_caption: "190 x 140 mm • 250um Waterproof Poly • Eyelets + Helmet Strip • 5 mm Safe",
    image_url: "/images/gallery/coastal-triathlon-synth-bibs.svg",
    sort_order: 4,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:alpine-downhill-correx-plates"),
    division_slug: "mtb_boards",
    title: "Alpine Gravity Downhill Number Plates",
    spec_caption: "200 x 185 mm • 4 mm Fluted Correx • CNC Contour Cut • 5 mm Bleed",
    image_url: "/images/gallery/alpine-downhill-correx-plates.svg",
    sort_order: 5,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:enduro-series-pvc-boards"),
    division_slug: "mtb_boards",
    title: "National Enduro PVC Handlebar Boards",
    spec_caption: "195 x 180 mm • 1 mm High-Impact PVC • Mud-Shedding Matte Lam • 8 mm Safe",
    image_url: "/images/gallery/enduro-series-pvc-boards.svg",
    sort_order: 6,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:architect-studio-self-inking-stamp"),
    division_slug: "stamps",
    title: "Architectural Studio Title-Block Stamp",
    spec_caption: "58 x 22 mm • 600 DPI Laser Rubber • Steel Commercial Frame • 0 mm Bleed",
    image_url: "/images/gallery/architect-studio-self-inking-stamp.svg",
    sort_order: 7,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:bakery-walnut-packaging-stamp"),
    division_slug: "stamps",
    title: "Artisan Bakery Walnut Box Stamp",
    spec_caption: "75 x 45 mm • Oiled Walnut + Deep-Etch Rubber • 600 DPI • 2 mm Safe",
    image_url: "/images/gallery/bakery-walnut-packaging-stamp.svg",
    sort_order: 8,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:motorsport-acrylic-podium-trophies"),
    division_slug: "trophies",
    title: "Motorsport Club Podium Acrylic Trophies",
    spec_caption: "140 x 200 mm • 20 mm Jade Cast Acrylic • UV Reverse Print + Silver Infill",
    image_url: "/images/gallery/motorsport-acrylic-podium-trophies.svg",
    sort_order: 9,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:engineering-awards-aluminium-plaques"),
    division_slug: "trophies",
    title: "Annual Design Excellence Metal Plaques",
    spec_caption: "220 x 150 mm • 1.5 mm Brushed Silver Aluminium • Walnut Plinth • 300 DPI",
    image_url: "/images/gallery/engineering-awards-aluminium-plaques.svg",
    sort_order: 10,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:studio-lobby-matte-acrylic-fascia"),
    division_slug: "laser_cut_work",
    title: "Co-Working Reception Matte Acrylic Fascia",
    spec_caption: "300 x 200 mm • 5 mm Matte Black Cast Acrylic • Flame-Polished Edges",
    image_url: "/images/gallery/studio-lobby-matte-acrylic-fascia.svg",
    sort_order: 11,
    is_published: true,
  },
  {
    id: deterministicSeedUuid("gallery:botanical-birch-ply-wayfinding"),
    division_slug: "laser_cut_work",
    title: "Exhibition Hall Baltic Birch Wayfinding",
    spec_caption: "180 x 120 mm • 6 mm Baltic Birch Ply • Hardwax Oil Seal • 3 mm Safe",
    image_url: "/images/gallery/botanical-birch-ply-wayfinding.svg",
    sort_order: 12,
    is_published: true,
  },
];
