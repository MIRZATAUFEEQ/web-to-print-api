-- 0001_identity_and_accounts.sql
-- Identity, customer profiles, corporate/personal organizations, and auth signup trigger.
-- Enforces default 'customer' role on signup and provisions a personal organization automatically.

-- Shared trigger function to stamp UTC updated_at on row modifications.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- User profiles linked 1:1 to Supabase auth.users.
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Organizations / accounts supporting single-user retail today and multi-buyer corporate accounts later.
CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  billing_email TEXT,
  tax_number TEXT,
  xero_contact_id TEXT,
  is_corporate BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Membership join table connecting profiles to organizations with scoped org roles.
CREATE TABLE IF NOT EXISTS public.organization_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  org_role TEXT NOT NULL DEFAULT 'owner' CHECK (org_role IN ('owner', 'buyer', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (organization_id, user_id)
);

-- Indexes for RBAC lookups and organization membership queries.
CREATE INDEX IF NOT EXISTS idx_profiles_role
  ON public.profiles(role);

CREATE INDEX IF NOT EXISTS idx_organization_members_user_id
  ON public.organization_members(user_id);

CREATE INDEX IF NOT EXISTS idx_organization_members_organization_id
  ON public.organization_members(organization_id);

-- updated_at triggers
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_organizations_updated_at ON public.organizations;
CREATE TRIGGER trg_organizations_updated_at
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Auto-provision profile (strictly 'customer') and personal organization on auth.users insert.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_full_name TEXT;
  v_phone TEXT;
  v_org_name TEXT;
  v_org_id UUID;
BEGIN
  v_full_name := NULLIF(
    btrim(COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', '')),
    ''
  );
  v_phone := COALESCE(
    NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'phone', '')), ''),
    NEW.phone
  );

  -- Never allow signup metadata to elevate role; always default to 'customer'.
  INSERT INTO public.profiles (id, email, full_name, phone, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    v_full_name,
    v_phone,
    'customer'
  )
  ON CONFLICT (id) DO NOTHING;

  -- Create a personal organization if the user does not already belong to one.
  IF NOT EXISTS (
    SELECT 1
    FROM public.organization_members om
    WHERE om.user_id = NEW.id
  ) THEN
    v_org_name := COALESCE(
      NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'organization_name', '')), ''),
      NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'company_name', '')), ''),
      v_full_name,
      NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
      'Personal Account'
    );

    INSERT INTO public.organizations (name, billing_email, is_corporate)
    VALUES (
      v_org_name,
      NULLIF(NEW.email, ''),
      false
    )
    RETURNING id INTO v_org_id;

    INSERT INTO public.organization_members (organization_id, user_id, org_role)
    VALUES (v_org_id, NEW.id, 'owner')
    ON CONFLICT (organization_id, user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
