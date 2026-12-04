-- Standalone Admin Dashboard & Licensing Schema (PostgreSQL / Supabase)
-- Run in Supabase Dashboard -> SQL Editor (or via Supabase CLI migrations).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 0. Timestamp helper
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 1. Admin allowlist & RBAC (server-checked + RLS-protected)
CREATE TABLE IF NOT EXISTS public.admin_users (
  id            uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email         text UNIQUE NOT NULL,
  google_sub    text UNIQUE,
  role          text NOT NULL CHECK (role IN ('super_admin', 'operator', 'readonly')),
  is_active     boolean NOT NULL DEFAULT true,
  mfa_required  boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_by    uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Pre-allowlisted admin invites (promoted into admin_users when that Google email signs in)
CREATE TABLE IF NOT EXISTS public.admin_invites (
  email         text PRIMARY KEY,
  role          text NOT NULL CHECK (role IN ('super_admin', 'operator', 'readonly')),
  invited_by    uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 2. Purchasable / assignable plans
CREATE TABLE IF NOT EXISTS public.plans (
  code                text PRIMARY KEY, -- 'trial', 'monthly', 'yearly', 'lifetime'
  name                text NOT NULL,
  billing_kind        text NOT NULL CHECK (billing_kind IN ('trial', 'recurring', 'one_time')),
  duration_days       integer,          -- NULL for lifetime
  max_devices         integer NOT NULL CHECK (max_devices BETWEEN 1 AND 3),
  offline_grace_hours integer NOT NULL DEFAULT 168,
  features            jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Seed default plans idempotently
INSERT INTO public.plans (code, name, billing_kind, duration_days, max_devices, offline_grace_hours, features)
VALUES
  ('trial',    'Trial (7 Days)',      'trial',     7,    1, 24,  '{"byok": true, "cloud": false}'::jsonb),
  ('monthly',  'Monthly',             'recurring', 30,   2, 168, '{"byok": true, "cloud": false}'::jsonb),
  ('yearly',   'Yearly',              'recurring', 365,  3, 168, '{"byok": true, "cloud": false}'::jsonb),
  ('lifetime', 'Lifetime License',    'one_time',  NULL, 3, 336, '{"byok": true, "cloud": false}'::jsonb)
ON CONFLICT (code) DO NOTHING;

-- 3. End-users / customers managed by the dashboard
CREATE TABLE IF NOT EXISTS public.customers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_auth_sub   text UNIQUE NOT NULL,
  email               text NOT NULL,
  display_name        text,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'banned')),
  entitlement_version integer NOT NULL DEFAULT 1,
  trial_used_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customers_email_lower ON public.customers (lower(email));

-- 4. Customer subscriptions / entitlements
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  plan_code            text NOT NULL REFERENCES public.plans(code),
  status               text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled', 'expired', 'revoked')),
  source               text NOT NULL CHECK (source IN ('trial', 'gateway', 'license_key', 'admin_grant')),
  external_sub_id      text UNIQUE,
  max_devices_override integer CHECK (max_devices_override BETWEEN 1 AND 3),
  starts_at            timestamptz NOT NULL DEFAULT now(),
  current_period_end   timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  revoked_at           timestamptz,
  revoke_reason        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_customer ON public.subscriptions (customer_id, status);

-- 5. Registered customer devices (hash-only; never raw hardware serials)
CREATE TABLE IF NOT EXISTS public.devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  device_hash     text NOT NULL,
  label           text NOT NULL DEFAULT 'Desktop',
  platform        text NOT NULL,
  app_version     text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'blocked')),
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  UNIQUE (customer_id, device_hash)
);
CREATE INDEX IF NOT EXISTS idx_devices_hash ON public.devices (device_hash);
CREATE INDEX IF NOT EXISTS idx_devices_customer_active ON public.devices (customer_id) WHERE status = 'active';

-- 6. Non-PII anti-trial-farming tombstone
CREATE TABLE IF NOT EXISTS public.trial_claims (
  device_hash     text PRIMARY KEY,
  claimed_at      timestamptz NOT NULL DEFAULT now()
);

-- 7. Issued license keys (HMAC hashed at rest; plaintext never stored)
CREATE TABLE IF NOT EXISTS public.license_keys (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash                text UNIQUE NOT NULL,
  key_prefix              text NOT NULL,
  plan_code               text NOT NULL REFERENCES public.plans(code),
  duration_days           integer,
  max_devices             integer NOT NULL CHECK (max_devices BETWEEN 1 AND 3),
  status                  text NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'redeemed', 'revoked', 'expired')),
  redeem_by               timestamptz,
  redeemed_by_customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  redeemed_at             timestamptz,
  batch_label             text,
  created_by_admin_id     uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_license_keys_prefix ON public.license_keys (key_prefix);

-- 8. Authentication & activation history (masked IP + metadata)
CREATE TABLE IF NOT EXISTS public.login_history (
  id              bigserial PRIMARY KEY,
  subject_type    text NOT NULL CHECK (subject_type IN ('admin', 'customer')),
  subject_id      uuid,
  email_masked    text,
  ip_prefix       text,
  country_code    text,
  mfa_aal         text,
  outcome         text NOT NULL CHECK (outcome IN ('success', 'denied', 'error')),
  failure_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_login_history_created ON public.login_history (created_at DESC);

-- 9. Immutable audit log
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id              bigserial PRIMARY KEY,
  actor_admin_id  uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
  actor_email     text NOT NULL,
  actor_role      text NOT NULL,
  action          text NOT NULL,
  target_type     text NOT NULL,
  target_id       text NOT NULL,
  reason          text NOT NULL,
  before_state    jsonb,
  after_state     jsonb,
  ip_prefix       text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);

-- Triggers
DROP TRIGGER IF EXISTS trg_admin_users_updated ON public.admin_users;
CREATE TRIGGER trg_admin_users_updated BEFORE UPDATE ON public.admin_users
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_plans_updated ON public.plans;
CREATE TRIGGER trg_plans_updated BEFORE UPDATE ON public.plans
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_customers_updated ON public.customers;
CREATE TRIGGER trg_customers_updated BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_subscriptions_updated ON public.subscriptions;
CREATE TRIGGER trg_subscriptions_updated BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Append-only enforcement on audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_mutation();

-- Row Level Security: default-deny for anon & authenticated direct clients.
-- Privileged operations run through server/ BFF holding SUPABASE_SERVICE_ROLE_KEY
-- after verifying Supabase JWT + admin_users + AAL2 MFA + RBAC.
ALTER TABLE public.admin_users   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_claims  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_keys  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs    ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_aal2_admin(min_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((auth.jwt() ->> 'aal') = 'aal2', false)
     AND EXISTS (
       SELECT 1
         FROM public.admin_users a
        WHERE a.id = auth.uid()
          AND a.is_active = true
          AND a.role = ANY(min_roles)
     );
$$;

DROP POLICY IF EXISTS "admin_read_self" ON public.admin_users;
CREATE POLICY "admin_read_self" ON public.admin_users
  FOR SELECT TO authenticated
  USING (id = auth.uid() AND public.is_aal2_admin(ARRAY['super_admin', 'operator', 'readonly']));

REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM anon, authenticated;
