-- 0002_catalog_and_pricing.sql
-- Strictly SKU-less, parameter-driven catalog: divisions, configurable products,
-- volume pricing tiers, templates, placeholder fitting rules, and live work gallery.
-- Depends on 0001_identity_and_accounts.sql (public.set_updated_at()).

-- Six canonical print divisions (extensible without schema changes).
CREATE TABLE IF NOT EXISTS public.divisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9_]+$'),
  name TEXT NOT NULL,
  tagline TEXT,
  description TEXT,
  default_dpi INT NOT NULL CHECK (default_dpi >= 72),
  default_bleed_mm numeric(6,2) NOT NULL CHECK (default_bleed_mm >= 0),
  default_safe_margin_mm numeric(6,2) NOT NULL CHECK (default_safe_margin_mm >= 0),
  supports_csv_merge BOOLEAN NOT NULL DEFAULT false,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Parameter-driven product definitions (no variant-per-size SKU explosion).
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  division_id UUID NOT NULL REFERENCES public.divisions(id) ON DELETE RESTRICT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT,
  pricing_formula_type TEXT NOT NULL CHECK (
    pricing_formula_type IN ('area_tiered', 'unit_tiered', 'engraving_plate', 'cut_perimeter_area')
  ),
  min_width_mm numeric(8,2) NOT NULL CHECK (min_width_mm > 0),
  max_width_mm numeric(8,2) NOT NULL,
  min_height_mm numeric(8,2) NOT NULL CHECK (min_height_mm > 0),
  max_height_mm numeric(8,2) NOT NULL,
  default_width_mm numeric(8,2) NOT NULL,
  default_height_mm numeric(8,2) NOT NULL,
  allowed_orientations JSONB NOT NULL DEFAULT '["portrait","landscape"]'::jsonb,
  materials JSONB NOT NULL DEFAULT '[]'::jsonb,
  finishing_options JSONB NOT NULL DEFAULT '[]'::jsonb,
  base_setup_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (base_setup_fee >= 0),
  base_unit_rate numeric(12,2) NOT NULL DEFAULT 0 CHECK (base_unit_rate >= 0),
  xero_account_code TEXT NOT NULL DEFAULT '200',
  xero_tax_type TEXT NOT NULL DEFAULT 'OUTPUT2',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CHECK (max_width_mm >= min_width_mm),
  CHECK (max_height_mm >= min_height_mm),
  CHECK (default_width_mm BETWEEN min_width_mm AND max_width_mm),
  CHECK (default_height_mm BETWEEN min_height_mm AND max_height_mm)
);

-- Automatic volume discount tiers per product.
CREATE TABLE IF NOT EXISTS public.pricing_tiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  min_qty INT NOT NULL CHECK (min_qty >= 1),
  max_qty INT CHECK (max_qty IS NULL OR max_qty >= min_qty),
  discount_percent numeric(5,2) NOT NULL CHECK (discount_percent >= 0 AND discount_percent < 100),
  UNIQUE (product_id, min_qty)
);

-- Designer templates defining printable geometry and canvas metadata for a product.
CREATE TABLE IF NOT EXISTS public.product_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  preview_image_url TEXT,
  canvas_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Per-placeholder printable bounds and typography fitting constraints (shrink-to-fit, tracking).
CREATE TABLE IF NOT EXISTS public.design_placeholders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID NOT NULL REFERENCES public.product_templates(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  field_type TEXT NOT NULL CHECK (field_type IN ('text', 'logo', 'variable_text')),
  x_mm numeric(8,2) NOT NULL,
  y_mm numeric(8,2) NOT NULL,
  width_mm numeric(8,2) NOT NULL CHECK (width_mm > 0),
  height_mm numeric(8,2) NOT NULL CHECK (height_mm > 0),
  rotation_deg numeric(6,2) NOT NULL DEFAULT 0,
  shrink_to_fit BOOLEAN NOT NULL DEFAULT true,
  min_font_size_pt numeric(6,2) NOT NULL CHECK (min_font_size_pt > 0),
  max_font_size_pt numeric(6,2) NOT NULL,
  tracking_min_em numeric(6,3) NOT NULL DEFAULT -0.05,
  tracking_max_em numeric(6,3) NOT NULL DEFAULT 0.10,
  max_lines INT NOT NULL DEFAULT 1 CHECK (max_lines >= 1),
  align TEXT NOT NULL DEFAULT 'center' CHECK (align IN ('left', 'center', 'right')),
  font_family TEXT NOT NULL DEFAULT 'Space Grotesk',
  default_color TEXT NOT NULL DEFAULT '#141413',
  required BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (template_id, key),
  CHECK (max_font_size_pt >= min_font_size_pt),
  CHECK (tracking_max_em >= tracking_min_em)
);

-- Live work showcase gallery organized by product division.
CREATE TABLE IF NOT EXISTS public.gallery_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  division_id UUID NOT NULL REFERENCES public.divisions(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  spec_caption TEXT NOT NULL,
  image_url TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Indexes for storefront catalog, pricing lookup, template hydration, and gallery ordering.
CREATE INDEX IF NOT EXISTS idx_divisions_active_sort
  ON public.divisions(is_active, sort_order);

CREATE INDEX IF NOT EXISTS idx_products_division_id
  ON public.products(division_id);

CREATE INDEX IF NOT EXISTS idx_products_is_active
  ON public.products(is_active);

CREATE INDEX IF NOT EXISTS idx_pricing_tiers_product_min_qty
  ON public.pricing_tiers(product_id, min_qty);

CREATE INDEX IF NOT EXISTS idx_product_templates_product_id
  ON public.product_templates(product_id);

CREATE INDEX IF NOT EXISTS idx_product_templates_is_active
  ON public.product_templates(is_active);

CREATE INDEX IF NOT EXISTS idx_design_placeholders_template_id
  ON public.design_placeholders(template_id);

CREATE INDEX IF NOT EXISTS idx_gallery_items_division_sort
  ON public.gallery_items(division_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_gallery_items_published_sort
  ON public.gallery_items(is_published, sort_order);

-- updated_at triggers
DROP TRIGGER IF EXISTS trg_divisions_updated_at ON public.divisions;
CREATE TRIGGER trg_divisions_updated_at
  BEFORE UPDATE ON public.divisions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_product_templates_updated_at ON public.product_templates;
CREATE TRIGGER trg_product_templates_updated_at
  BEFORE UPDATE ON public.product_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();
