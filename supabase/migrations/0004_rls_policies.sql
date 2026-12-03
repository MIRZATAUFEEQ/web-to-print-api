-- 0004_rls_policies.sql
-- Grants least-privilege schema/table permissions, enables Row-Level Security on
-- all 18 application tables, defines SECURITY DEFINER role/membership helpers,
-- enforces strict customer/public/admin isolation, and secures Supabase Storage
-- buckets (artwork-uploads, proofs, production-files).

-- ============================================================================
-- 0. Schema & Least-Privilege Table Grants
-- ============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON TABLE
  public.profiles,
  public.organizations,
  public.organization_members,
  public.divisions,
  public.products,
  public.pricing_tiers,
  public.product_templates,
  public.design_placeholders,
  public.gallery_items,
  public.saved_designs,
  public.orders,
  public.order_items,
  public.proof_versions,
  public.proof_approval_logs,
  public.production_files,
  public.payment_events,
  public.notification_logs,
  public.app_settings
FROM anon, authenticated;

GRANT ALL ON TABLE
  public.profiles,
  public.organizations,
  public.organization_members,
  public.divisions,
  public.products,
  public.pricing_tiers,
  public.product_templates,
  public.design_placeholders,
  public.gallery_items,
  public.saved_designs,
  public.orders,
  public.order_items,
  public.proof_versions,
  public.proof_approval_logs,
  public.production_files,
  public.payment_events,
  public.notification_logs,
  public.app_settings
TO service_role;

GRANT SELECT ON TABLE
  public.divisions,
  public.products,
  public.pricing_tiers,
  public.product_templates,
  public.design_placeholders,
  public.gallery_items,
  public.app_settings
TO anon;

GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.organizations,
  public.organization_members,
  public.divisions,
  public.products,
  public.pricing_tiers,
  public.product_templates,
  public.design_placeholders,
  public.gallery_items,
  public.saved_designs,
  public.orders,
  public.order_items,
  public.proof_versions,
  public.app_settings
TO authenticated;

GRANT SELECT, INSERT ON TABLE public.proof_approval_logs TO authenticated;

GRANT SELECT ON TABLE
  public.production_files,
  public.notification_logs
TO authenticated;

-- ============================================================================
-- 1. Enable Row-Level Security on all 18 application tables
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.divisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.design_placeholders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gallery_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_designs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proof_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proof_approval_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 2. SECURITY DEFINER helper functions (prevents recursive RLS lookups)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_member(target_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = target_org_id
      AND om.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_owner(target_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.organization_id = target_org_id
      AND om.user_id = auth.uid()
      AND om.org_role = 'owner'
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_org_member(UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_org_owner(UUID) TO anon, authenticated, service_role;

-- ============================================================================
-- 3. Identity & Organization Policies
-- ============================================================================

-- profiles: users can read and update own row (role escalation blocked); admins can read/update all
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
  );

DROP POLICY IF EXISTS profiles_admin_select_all ON public.profiles;
CREATE POLICY profiles_admin_select_all
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS profiles_admin_update_all ON public.profiles;
CREATE POLICY profiles_admin_update_all
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- organizations: org members can SELECT; owners can UPDATE; admins full access
DROP POLICY IF EXISTS organizations_member_select ON public.organizations;
CREATE POLICY organizations_member_select
  ON public.organizations
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(id));

DROP POLICY IF EXISTS organizations_owner_update ON public.organizations;
CREATE POLICY organizations_owner_update
  ON public.organizations
  FOR UPDATE
  TO authenticated
  USING (public.is_org_owner(id))
  WITH CHECK (public.is_org_owner(id));

DROP POLICY IF EXISTS organizations_admin_all ON public.organizations;
CREATE POLICY organizations_admin_all
  ON public.organizations
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- organization_members: org members can SELECT; admins full access
DROP POLICY IF EXISTS organization_members_select ON public.organization_members;
CREATE POLICY organization_members_select
  ON public.organization_members
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_org_member(organization_id));

DROP POLICY IF EXISTS organization_members_admin_all ON public.organization_members;
CREATE POLICY organization_members_admin_all
  ON public.organization_members
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ============================================================================
-- 4. Public Read-Only Catalog & Public Settings Policies
-- ============================================================================

-- divisions
DROP POLICY IF EXISTS divisions_public_read ON public.divisions;
CREATE POLICY divisions_public_read
  ON public.divisions
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS divisions_admin_all ON public.divisions;
CREATE POLICY divisions_admin_all
  ON public.divisions
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- products
DROP POLICY IF EXISTS products_public_read ON public.products;
CREATE POLICY products_public_read
  ON public.products
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS products_admin_all ON public.products;
CREATE POLICY products_admin_all
  ON public.products
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- pricing_tiers
DROP POLICY IF EXISTS pricing_tiers_public_read ON public.pricing_tiers;
CREATE POLICY pricing_tiers_public_read
  ON public.pricing_tiers
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = pricing_tiers.product_id
        AND p.is_active = true
    )
  );

DROP POLICY IF EXISTS pricing_tiers_admin_all ON public.pricing_tiers;
CREATE POLICY pricing_tiers_admin_all
  ON public.pricing_tiers
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- product_templates
DROP POLICY IF EXISTS product_templates_public_read ON public.product_templates;
CREATE POLICY product_templates_public_read
  ON public.product_templates
  FOR SELECT
  TO anon, authenticated
  USING (
    is_active = true
    AND EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = product_templates.product_id
        AND p.is_active = true
    )
  );

DROP POLICY IF EXISTS product_templates_admin_all ON public.product_templates;
CREATE POLICY product_templates_admin_all
  ON public.product_templates
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- design_placeholders
DROP POLICY IF EXISTS design_placeholders_public_read ON public.design_placeholders;
CREATE POLICY design_placeholders_public_read
  ON public.design_placeholders
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.product_templates t
      JOIN public.products p ON p.id = t.product_id
      WHERE t.id = design_placeholders.template_id
        AND t.is_active = true
        AND p.is_active = true
    )
  );

DROP POLICY IF EXISTS design_placeholders_admin_all ON public.design_placeholders;
CREATE POLICY design_placeholders_admin_all
  ON public.design_placeholders
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- gallery_items
DROP POLICY IF EXISTS gallery_items_public_read ON public.gallery_items;
CREATE POLICY gallery_items_public_read
  ON public.gallery_items
  FOR SELECT
  TO anon, authenticated
  USING (is_published = true);

DROP POLICY IF EXISTS gallery_items_admin_all ON public.gallery_items;
CREATE POLICY gallery_items_admin_all
  ON public.gallery_items
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- app_settings (only non-sensitive public keys readable publicly)
DROP POLICY IF EXISTS app_settings_public_read ON public.app_settings;
CREATE POLICY app_settings_public_read
  ON public.app_settings
  FOR SELECT
  TO anon, authenticated
  USING (key IN ('vat_rate', 'currency_code', 'company_name'));

DROP POLICY IF EXISTS app_settings_admin_all ON public.app_settings;
CREATE POLICY app_settings_admin_all
  ON public.app_settings
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ============================================================================
-- 5. Customer Designs, Orders, Proofs & Approval Logs
-- ============================================================================

-- saved_designs: owning customer or org member full CRUD; admin full access
DROP POLICY IF EXISTS saved_designs_customer_select ON public.saved_designs;
CREATE POLICY saved_designs_customer_select
  ON public.saved_designs
  FOR SELECT
  TO authenticated
  USING (customer_id = auth.uid() OR public.is_org_member(organization_id));

DROP POLICY IF EXISTS saved_designs_customer_insert ON public.saved_designs;
CREATE POLICY saved_designs_customer_insert
  ON public.saved_designs
  FOR INSERT
  TO authenticated
  WITH CHECK (customer_id = auth.uid() AND public.is_org_member(organization_id));

DROP POLICY IF EXISTS saved_designs_customer_update ON public.saved_designs;
CREATE POLICY saved_designs_customer_update
  ON public.saved_designs
  FOR UPDATE
  TO authenticated
  USING (customer_id = auth.uid() OR public.is_org_member(organization_id))
  WITH CHECK (customer_id = auth.uid() OR public.is_org_member(organization_id));

DROP POLICY IF EXISTS saved_designs_customer_delete ON public.saved_designs;
CREATE POLICY saved_designs_customer_delete
  ON public.saved_designs
  FOR DELETE
  TO authenticated
  USING (customer_id = auth.uid() OR public.is_org_member(organization_id));

DROP POLICY IF EXISTS saved_designs_admin_all ON public.saved_designs;
CREATE POLICY saved_designs_admin_all
  ON public.saved_designs
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- orders: owning customer or org member SELECT ONLY; admin full access
DROP POLICY IF EXISTS orders_customer_select ON public.orders;
CREATE POLICY orders_customer_select
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (customer_id = auth.uid() OR public.is_org_member(organization_id));

DROP POLICY IF EXISTS orders_admin_all ON public.orders;
CREATE POLICY orders_admin_all
  ON public.orders
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- order_items: owning customer or org member SELECT ONLY; admin full access
DROP POLICY IF EXISTS order_items_customer_select ON public.order_items;
CREATE POLICY order_items_customer_select
  ON public.order_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = order_items.order_id
        AND (o.customer_id = auth.uid() OR public.is_org_member(o.organization_id))
    )
  );

DROP POLICY IF EXISTS order_items_admin_all ON public.order_items;
CREATE POLICY order_items_admin_all
  ON public.order_items
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- proof_versions: owning customer SELECT ONLY; admin full access
DROP POLICY IF EXISTS proof_versions_customer_select ON public.proof_versions;
CREATE POLICY proof_versions_customer_select
  ON public.proof_versions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = proof_versions.order_id
        AND (o.customer_id = auth.uid() OR public.is_org_member(o.organization_id))
    )
  );

DROP POLICY IF EXISTS proof_versions_admin_all ON public.proof_versions;
CREATE POLICY proof_versions_admin_all
  ON public.proof_versions
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- proof_approval_logs: immutable append-only (SELECT + INSERT only; ZERO UPDATE/DELETE policies)
DROP POLICY IF EXISTS proof_approval_logs_customer_select ON public.proof_approval_logs;
CREATE POLICY proof_approval_logs_customer_select
  ON public.proof_approval_logs
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = proof_approval_logs.order_id
        AND (o.customer_id = auth.uid() OR public.is_org_member(o.organization_id))
    )
  );

DROP POLICY IF EXISTS proof_approval_logs_customer_insert ON public.proof_approval_logs;
CREATE POLICY proof_approval_logs_customer_insert
  ON public.proof_approval_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    actor_user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = proof_approval_logs.order_id
        AND (o.customer_id = auth.uid() OR public.is_org_member(o.organization_id))
    )
  );

DROP POLICY IF EXISTS proof_approval_logs_admin_select ON public.proof_approval_logs;
CREATE POLICY proof_approval_logs_admin_select
  ON public.proof_approval_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS proof_approval_logs_admin_insert ON public.proof_approval_logs;
CREATE POLICY proof_approval_logs_admin_insert
  ON public.proof_approval_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

-- ============================================================================
-- 6. Restricted Internal Tables (ZERO anon/customer policies)
-- ============================================================================

-- production_files: strictly admin SELECT (writes via backend service_role)
DROP POLICY IF EXISTS production_files_admin_select ON public.production_files;
CREATE POLICY production_files_admin_select
  ON public.production_files
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- payment_events: ZERO policies (backend service_role only)

-- notification_logs: strictly admin SELECT (writes via backend service_role)
DROP POLICY IF EXISTS notification_logs_admin_select ON public.notification_logs;
CREATE POLICY notification_logs_admin_select
  ON public.notification_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ============================================================================
-- 7. Supabase Storage Bucket RLS Policies (storage.objects)
-- ============================================================================

-- Bucket: artwork-uploads (owning user folder or admin for SELECT/INSERT/DELETE)
DROP POLICY IF EXISTS storage_artwork_uploads_select ON storage.objects;
CREATE POLICY storage_artwork_uploads_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'artwork-uploads'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

DROP POLICY IF EXISTS storage_artwork_uploads_insert ON storage.objects;
CREATE POLICY storage_artwork_uploads_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'artwork-uploads'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

DROP POLICY IF EXISTS storage_artwork_uploads_delete ON storage.objects;
CREATE POLICY storage_artwork_uploads_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'artwork-uploads'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

-- Bucket: proofs (owning order customer or admin for SELECT; admin only for INSERT/UPDATE/DELETE)
DROP POLICY IF EXISTS storage_proofs_select ON storage.objects;
CREATE POLICY storage_proofs_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'proofs'
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1
        FROM public.proof_versions pv
        JOIN public.orders o ON o.id = pv.order_id
        WHERE (
          pv.proof_file_path = name
          OR (storage.foldername(name))[1] = o.id::text
          OR (storage.foldername(name))[1] = o.order_number
          OR (
            (storage.foldername(name))[1] = 'orders'
            AND (storage.foldername(name))[2] IN (o.id::text, o.order_number)
          )
        )
        AND (o.customer_id = auth.uid() OR public.is_org_member(o.organization_id))
      )
    )
  );

DROP POLICY IF EXISTS storage_proofs_admin_insert ON storage.objects;
CREATE POLICY storage_proofs_admin_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'proofs' AND public.is_admin());

DROP POLICY IF EXISTS storage_proofs_admin_update ON storage.objects;
CREATE POLICY storage_proofs_admin_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (bucket_id = 'proofs' AND public.is_admin())
  WITH CHECK (bucket_id = 'proofs' AND public.is_admin());

DROP POLICY IF EXISTS storage_proofs_admin_delete ON storage.objects;
CREATE POLICY storage_proofs_admin_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'proofs' AND public.is_admin());

-- Bucket: production-files (STRICTLY public.is_admin() ONLY; zero customer or anon access)
DROP POLICY IF EXISTS storage_production_files_admin_select ON storage.objects;
CREATE POLICY storage_production_files_admin_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'production-files' AND public.is_admin());

DROP POLICY IF EXISTS storage_production_files_admin_insert ON storage.objects;
CREATE POLICY storage_production_files_admin_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'production-files' AND public.is_admin());

DROP POLICY IF EXISTS storage_production_files_admin_update ON storage.objects;
CREATE POLICY storage_production_files_admin_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (bucket_id = 'production-files' AND public.is_admin())
  WITH CHECK (bucket_id = 'production-files' AND public.is_admin());

DROP POLICY IF EXISTS storage_production_files_admin_delete ON storage.objects;
CREATE POLICY storage_production_files_admin_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'production-files' AND public.is_admin());
