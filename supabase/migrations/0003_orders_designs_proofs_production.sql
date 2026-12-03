-- 0003_orders_designs_proofs_production.sql
-- Orders, saved designs, versioned proofs, approval audit logs, print production outputs,
-- idempotent payment webhook events, notification logs, and app settings.
-- All monetary columns use fixed-precision numeric(12,2) and vat_rate uses numeric(5,4).

CREATE TABLE IF NOT EXISTS public.saved_designs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  template_id UUID REFERENCES public.product_templates(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  design_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_artwork_path TEXT,
  preview_image_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  invoice_number TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  stage TEXT NOT NULL DEFAULT 'quote'
    CHECK (stage IN ('quote', 'order', 'artwork', 'proof', 'production', 'completed')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'paid', 'failed', 'refunded')),
  stripe_session_id TEXT,
  stripe_payment_intent_id TEXT,
  currency TEXT NOT NULL DEFAULT 'GBP',
  subtotal_net numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal_net >= 0),
  discount_total numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  vat_rate numeric(5,4) NOT NULL DEFAULT 0.2000 CHECK (vat_rate >= 0),
  vat_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total_gross numeric(12,2) NOT NULL DEFAULT 0 CHECK (total_gross >= 0),
  xero_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  xero_sync_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (xero_sync_status IN ('pending', 'exported', 'synced')),
  reordered_from_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  saved_design_id UUID REFERENCES public.saved_designs(id) ON DELETE SET NULL,
  division_slug TEXT NOT NULL,
  product_name TEXT NOT NULL,
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  quantity INT NOT NULL CHECK (quantity >= 1),
  unit_price_net numeric(12,2) NOT NULL CHECK (unit_price_net >= 0),
  discount_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (discount_percent >= 0 AND discount_percent < 100),
  line_total_net numeric(12,2) NOT NULL CHECK (line_total_net >= 0),
  line_vat numeric(12,2) NOT NULL CHECK (line_vat >= 0),
  line_total_gross numeric(12,2) NOT NULL CHECK (line_total_gross >= 0),
  xero_account_code TEXT NOT NULL DEFAULT '200',
  xero_tax_type TEXT NOT NULL DEFAULT 'OUTPUT2',
  has_csv_variable_data BOOLEAN NOT NULL DEFAULT false,
  csv_upload_path TEXT,
  csv_row_count INT CHECK (csv_row_count IS NULL OR csv_row_count >= 0)
);

CREATE TABLE IF NOT EXISTS public.proof_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  version_number INT NOT NULL CHECK (version_number >= 1),
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'changes_requested', 'approved', 'superseded')),
  proof_file_path TEXT NOT NULL,
  source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  customer_comment TEXT,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (order_item_id, version_number)
);

CREATE TABLE IF NOT EXISTS public.proof_approval_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proof_version_id UUID NOT NULL REFERENCES public.proof_versions(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('approved', 'changes_requested')),
  actor_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  actor_email TEXT NOT NULL,
  comment TEXT,
  acted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.production_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  proof_version_id UUID NOT NULL REFERENCES public.proof_versions(id) ON DELETE RESTRICT,
  file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'png', 'csv_batch_zip')),
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  dpi INT NOT NULL CHECK (dpi >= 72),
  bleed_mm numeric(6,2) NOT NULL CHECK (bleed_mm >= 0),
  row_index INT CHECK (row_index IS NULL OR row_index >= 1),
  generated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  template_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'logged')),
  provider_message_id TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Indexes for query patterns across pipeline, customer dashboard, proofs, production, and logs
CREATE INDEX IF NOT EXISTS idx_saved_designs_customer_id ON public.saved_designs (customer_id);
CREATE INDEX IF NOT EXISTS idx_saved_designs_organization_id ON public.saved_designs (organization_id);

CREATE INDEX IF NOT EXISTS idx_orders_stage ON public.orders (stage);
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON public.orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_organization_id ON public.orders (organization_id);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders (created_at);
CREATE INDEX IF NOT EXISTS idx_orders_is_archived ON public.orders (is_archived);

CREATE INDEX IF NOT EXISTS idx_order_items_division_slug ON public.order_items (division_slug);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items (order_id);

CREATE INDEX IF NOT EXISTS idx_proof_versions_order_id ON public.proof_versions (order_id);
CREATE INDEX IF NOT EXISTS idx_proof_approval_logs_order_id ON public.proof_approval_logs (order_id);
CREATE INDEX IF NOT EXISTS idx_production_files_order_id ON public.production_files (order_id);
CREATE INDEX IF NOT EXISTS idx_notification_logs_order_id ON public.notification_logs (order_id);

-- updated_at triggers
DROP TRIGGER IF EXISTS trg_saved_designs_updated_at ON public.saved_designs;
CREATE TRIGGER trg_saved_designs_updated_at
  BEFORE UPDATE ON public.saved_designs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_orders_updated_at ON public.orders;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_app_settings_updated_at ON public.app_settings;
CREATE TRIGGER trg_app_settings_updated_at
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();
