# Standalone Admin Dashboard — Architecture & Security Plan (Analysis Only)

> **Status:** Planning & Architecture Only — **No application source code has been written.** Awaiting your approval before Phase 1 implementation.

---

## 1. Proposed Project Layout & Key Isolation

```text
admin-dashboard/
├── .env.example          # Variable names only (no secret values)
├── .gitignore            # Ignores .env, .env.*, node_modules/, dist/, logs/
├── PLAN.md               # This architecture & security plan
├── supabase/             # Schema migrations, RLS policies, triggers (planned)
├── server/               # Express/Fastify API server (ONLY place allowed to read SUPABASE_SERVICE_ROLE_KEY)
└── web/                  # React + Vite admin UI (ONLY holds public SUPABASE_URL + SUPABASE_ANON_KEY if needed)
```

### Rule 4 Guarantee: Keeping `SUPABASE_SERVICE_ROLE_KEY` Strictly on the Server
1. **Strict Process Boundary:** Only `server/` loads `.env` (`dotenv`). `web/` (Vite) only exposes public `VITE_*` variables (`VITE_APP_NAME`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_SECRET`, `LICENSE_KEY_PEPPER`, and `DEVICE_HASH_PEPPER` never have a `VITE_` / `NEXT_PUBLIC_` prefix and never cross into browser code.
2. **Backend-for-Frontend (BFF) Pattern:** All privileged database queries and mutations (`admin_users`, `subscriptions`, `devices`, `license_keys`, `audit_logs`, `login_history`) execute on `server/`. The browser sends only the logged-in admin's verified short-lived user access token (`Authorization: Bearer <user_jwt>`).
3. **Zero Secret Logging:** Startup checks validate presence of required keys without printing values; HTTP/error loggers scrub `Authorization`, cookies, and `apikey` headers before writing output.
4. **Build-Time Verification:** Automated CI/test check asserts that `SUPABASE_SERVICE_ROLE_KEY` and `GOOGLE_CLIENT_SECRET` patterns do not appear in any `web/dist/` bundle.

---

## 2. Environment Variables (`.env.example` & `.gitignore`)

Created [`.env.example`](file:///C:/Users/Devil/.gemini/antigravity/scratch/admin-dashboard/.env.example) with variable names only (empty values) and [`.gitignore`](file:///C:/Users/Devil/.gemini/antigravity/scratch/admin-dashboard/.gitignore) ignoring `.env` and `.env.*` while keeping `!.env.example` tracked.

| Variable Name | Scope | Purpose | Secret? |
|---|---|---|---|
| `PORT` | Server | Local HTTP port for the admin API/BFF server (e.g. `4100`) | No |
| `NODE_ENV` | Server | Runtime environment (`development` / `production`) | No |
| `APP_ORIGIN` | Server | Canonical base URL of the hosted Admin Dashboard (e.g. `http://localhost:5173` in dev, `https://admin.example.com` in prod) | No |
| `ADMIN_ALLOWED_ORIGINS` | Server | Comma-separated strict CORS allowlist (never `*`) | No |
| `SUPABASE_URL` | Server & Web (public) | Your Supabase project base URL (`https://<project-ref>.supabase.co`) | No |
| `SUPABASE_ANON_KEY` | Server & Web (public) | Supabase public anon/publishable key (never grants admin bypass) | No (Public) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server Only** | Supabase privileged service key bypassing RLS inside verified `/api/admin/*` handlers | **CRITICAL SECRET** |
| `GOOGLE_CLIENT_ID` | Server / Supabase | Google Cloud OAuth 2.0 Client ID | Public ID |
| `GOOGLE_CLIENT_SECRET` | **Server / Supabase Only** | Google Cloud OAuth 2.0 Client Secret (pasted into Supabase Google Provider or used server-side only) | **SECRET** |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL` | **Server Only** (CLI/Seed) | Initial owner email seeded once into `admin_users` during first-time setup | Internal |
| `ADMIN_SESSION_TTL_MINUTES` | Server | Server-enforced idle/session re-auth window (e.g. `60`) | No |
| `ADMIN_MFA_REQUIRED` | Server | Boolean toggle enforcing `aal2` TOTP/WebAuthn (`true` mandatory in prod) | No |
| `LICENSE_KEY_PEPPER` | **Server Only** | High-entropy random HMAC pepper used to hash issued `license_keys` before DB storage | **SECRET** |
| `DEVICE_HASH_PEPPER` | **Server Only** | High-entropy random HMAC pepper used to re-hash client device digests server-side | **SECRET** |

---

## 3. Google Cloud & Supabase Auth Setup Guide

Because **Supabase Auth** acts as the OAuth broker for the standalone web dashboard, **Google redirects to Supabase first**, and **Supabase redirects to your Admin Dashboard**.

### 3.1 Google Cloud Console Setup
1. Open **Google Cloud Console → APIs & Services → OAuth consent screen**:
   - Choose **Internal** (if all admins share one Google Workspace domain) or **External**.
   - Fill app name, support email, and authorized domain (your production admin domain + `supabase.co`).
   - Add only minimal scopes: `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`.
   - If External is still in *Testing* mode, explicitly add your admin Google email(s) under **Test users**.
2. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - **Application type:** `Web application`.
   - **Authorized JavaScript origins:**
     - `http://localhost:5173` (development UI)
     - `https://<YOUR-ADMIN-DOMAIN>` (production UI)
   - **Authorized redirect URIs (CRITICAL):**
     - `https://<YOUR-SUPABASE-PROJECT-REF>.supabase.co/auth/v1/callback`
     - *(Do **NOT** put `localhost:5173/callback` here unless your server does direct non-Supabase Google OAuth; Supabase handles the code exchange at `/auth/v1/callback`.)*
3. Copy the **Client ID** and **Client Secret** into your `.env` (for documentation/automation) and Supabase Dashboard below. Never commit `.env`.

### 3.2 Supabase Auth Setup
1. **Authentication → Providers → Google:**
   - Enable **Google**.
   - Paste `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
2. **Authentication → URL Configuration:**
   - **Site URL:** `http://localhost:5173` (dev) or `https://<YOUR-ADMIN-DOMAIN>` (prod).
   - **Redirect URLs (strict exact paths, no open wildcards):**
     - `http://localhost:5173/auth/callback`
     - `https://<YOUR-ADMIN-DOMAIN>/auth/callback`
3. **Authentication → Multi-Factor Authentication (MFA):**
   - Enable **TOTP (App Authenticator)** (and optionally WebAuthn/Passkeys).
   - When an admin logs in with Google (`aal1`), Supabase returns an `aal1` JWT. The server checks `(jwt.aal === 'aal2')` and blocks every `/api/admin/*` route until the user verifies their TOTP factor (`supabase.auth.mfa.challengeAndVerify(...)`), upgrading the session to `aal2`.
4. **Access Control Caveat on Google OAuth:**
   - Enabling Google Login allows *any* Google user to reach Supabase Auth unless restricted, **so `admin_users` allowlisting + server enforcement is mandatory**: if a random Google user signs in, `server/` checks `admin_users` and immediately rejects with `403 Forbidden` (and logs the denied attempt in `login_history`), returning zero dashboard data. *(Optionally attach a Supabase Auth `Before User Created` hook to reject non-allowlisted emails before even creating an `auth.users` row if this Supabase project is dedicated exclusively to admins.)*

---

## 4. Database Schema, RLS & Admin Roles

### 4.1 PostgreSQL Tables (`supabase/migrations/001_admin_schema.sql`)

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Admin allowlist & RBAC (server-checked + RLS-protected)
CREATE TABLE public.admin_users (
  id              uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email           text UNIQUE NOT NULL,
  google_sub      text UNIQUE,
  role            text NOT NULL CHECK (role IN ('super_admin', 'operator', 'readonly')),
  is_active       boolean NOT NULL DEFAULT true,
  mfa_required    boolean NOT NULL DEFAULT true,
  last_login_at   timestamptz,
  created_by      uuid REFERENCES public.admin_users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- 2. Purchasable / assignable plans
CREATE TABLE public.plans (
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

-- 3. End-users / customers managed by the dashboard
CREATE TABLE public.customers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_auth_sub   text UNIQUE NOT NULL, -- e.g. verified Google sub of app user
  email               text NOT NULL,
  display_name        text,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'banned')),
  entitlement_version integer NOT NULL DEFAULT 1,
  trial_used_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_email_lower ON public.customers (lower(email));

-- 4. Customer subscriptions / entitlements
CREATE TABLE public.subscriptions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  plan_code            text NOT NULL REFERENCES public.plans(code),
  status               text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled', 'expired', 'revoked')),
  source               text NOT NULL CHECK (source IN ('trial', 'gateway', 'license_key', 'admin_grant')),
  max_devices_override integer CHECK (max_devices_override BETWEEN 1 AND 3),
  starts_at            timestamptz NOT NULL DEFAULT now(),
  current_period_end   timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  revoked_at           timestamptz,
  revoke_reason        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_subscriptions_customer ON public.subscriptions (customer_id, status);

-- 5. Registered customer devices (hash-only; never raw hardware serials)
CREATE TABLE public.devices (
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
CREATE INDEX idx_devices_hash ON public.devices (device_hash);

-- 6. Issued license keys (hashed at rest; plaintext never stored)
CREATE TABLE public.license_keys (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash               text UNIQUE NOT NULL,
  key_prefix             text NOT NULL,
  plan_code              text NOT NULL REFERENCES public.plans(code),
  duration_days          integer,
  max_devices            integer NOT NULL CHECK (max_devices BETWEEN 1 AND 3),
  status                 text NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'redeemed', 'revoked', 'expired')),
  redeem_by              timestamptz,
  redeemed_by_customer_id uuid REFERENCES public.customers(id),
  redeemed_at            timestamptz,
  batch_label            text,
  created_by_admin_id    uuid REFERENCES public.admin_users(id),
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_license_keys_prefix ON public.license_keys (key_prefix);

-- 7. Authentication & access history (admin + customer)
CREATE TABLE public.login_history (
  id              bigserial PRIMARY KEY,
  subject_type    text NOT NULL CHECK (subject_type IN ('admin', 'customer')),
  subject_id      uuid,
  email_masked    text,
  ip_prefix       text, -- masked /24 IPv4 or /48 IPv6
  country_code    text,
  mfa_aal         text,
  outcome         text NOT NULL CHECK (outcome IN ('success', 'denied', 'error')),
  failure_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_login_history_created ON public.login_history (created_at DESC);

-- 8. Immutable audit log
CREATE TABLE public.audit_logs (
  id              bigserial PRIMARY KEY,
  actor_admin_id  uuid REFERENCES public.admin_users(id),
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
CREATE INDEX idx_audit_logs_created ON public.audit_logs (created_at DESC);
```

### 4.2 Row Level Security (RLS) Design
**Principle:** Fail closed for all direct browser (`anon` / `authenticated`) PostgREST traffic. Every table enables `ROW LEVEL SECURITY` with **zero anonymous access** and **no direct client mutations**:

```sql
ALTER TABLE public.admin_users   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_keys  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs    ENABLE ROW LEVEL SECURITY;

-- Helper predicates (locked search_path)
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

-- Strict defense-in-depth: block all direct writes via PostgREST/anon/authenticated;
-- server/ routes perform writes using service_role after API middleware verification.
-- Only allow an AAL2 admin to SELECT their own admin_users profile if querying directly:
CREATE POLICY "admin_read_self" ON public.admin_users
  FOR SELECT TO authenticated
  USING (id = auth.uid() AND public.is_aal2_admin(ARRAY['super_admin','operator','readonly']));

-- All other tables omit anon/authenticated policies entirely (default-deny under RLS),
-- forcing every admin read/write through server/ BFF endpoints with audit logging.

-- Make audit_logs append-only even against application bugs:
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
```

### 4.3 Admin Roles (Server-Enforced RBAC)

| Role | Read Access | Permitted Actions | Forbidden Actions |
|---|---|---|---|
| **`readonly`** | Dashboard stats, users, plans, devices, key metadata/prefixes, login history, audit logs | Export read-only reports (masked where applicable) | Any state modification |
| **`operator`** | Same as `readonly` | Suspend/restore customer, manual plan grant/extension, revoke/block/unblock devices, generate batch license keys (up to per-batch cap), revoke keys | Modify `admin_users`, change `plans` definitions |
| **`super_admin`** | Full read access | Everything in `operator` **plus** add/edit/deactivate `admin_users`, assign roles, create/edit `plans` | Cannot mutate/delete existing `audit_logs` rows |

Every API request validates:
1. Valid Supabase JWT signature & non-expired `exp` via `server/` Supabase admin client or JWKS check.
2. User exists in `admin_users` with `is_active = true` and role in route allowlist.
3. `(jwt.aal === 'aal2')` when `ADMIN_MFA_REQUIRED=true`.
4. Strict `Origin` header check + `application/json` content-type + rate limiting.
5. Non-empty `reason` string on all write endpoints, committed alongside the mutation into `audit_logs`.

---

## 5. Server API List (BFF Endpoints in `server/`)

All `/api/admin/*` routes require valid Bearer JWT + `admin_users` active membership + `aal2` MFA.

| Group | Method & Path | Minimum Role | Description & Server Rules |
|---|---|---|---|
| **Auth / MFA** | `GET /api/auth/me` | *(authenticated admin)* | Verifies JWT (`aal1` or `aal2`), checks `admin_users`; returns `{ admin, aal, requiresMfa }`. Records denied attempts in `login_history`. |
| | `POST /api/auth/login-event` | *(authenticated admin)* | Records verified admin OAuth / MFA upgrade into `login_history` (masked IP + outcome). |
| **Overview** | `GET /api/admin/overview` | `readonly` | Returns aggregate counts (active subscriptions by plan, keys redeemed, recent denied logins, active devices). |
| **Team / Admins** | `GET /api/admin/team` | `super_admin` | Lists `admin_users` and MFA/active status. |
| | `POST /api/admin/team` | `super_admin` | Pre-allowlists or invites an admin email with role (`operator` / `readonly` / `super_admin`); requires `reason`; audits change. |
| | `PATCH /api/admin/team/:id` | `super_admin` | Changes role or toggles `is_active` (prevents self-demotion/self-lockout of the last active `super_admin`); requires `reason`. |
| **Users / Customers** | `GET /api/admin/users` | `readonly` | Paginated search by email prefix, customer ID, or status. |
| | `GET /api/admin/users/:id` | `readonly` | Full customer detail: current subscription, registered devices, recent logins. |
| | `POST /api/admin/users/:id/status` | `operator` | Set customer `active` / `suspended` / `banned`, increment `entitlement_version`, require `reason`, write `audit_logs`. |
| | `POST /api/admin/users/:id/grant-plan` | `operator` | Grant or extend `trial`/`monthly`/`yearly`/`lifetime` entitlement inside DB transaction; require `reason`. |
| **Plans** | `GET /api/admin/plans` | `readonly` | List all configured plans and limits. |
| | `PUT /api/admin/plans/:code` | `super_admin` | Create or update plan (`max_devices` 1–3, duration, offline grace, active status); require `reason`. |
| **Devices** | `GET /api/admin/devices` | `readonly` | Filter devices by customer, status (`active`/`revoked`/`blocked`), or `device_hash`. |
| | `POST /api/admin/devices/:id/revoke` | `operator` | Free device seat (`status = 'revoked'`); require `reason`. |
| | `POST /api/admin/devices/:id/block` | `operator` | Block abused device hash (`status = 'blocked'`); require `reason`. |
| **License Keys** | `GET /api/admin/keys` | `readonly` | Search/filter keys by `key_prefix`, batch label, or status (never returns hashes or plaintext). |
| | `POST /api/admin/keys/batch` | `operator` | Generate 1–100 CSPRNG keys, store `HMAC-SHA256(LICENSE_KEY_PEPPER, key)`, return plaintext list/CSV **once** in response, write audit log. |
| | `POST /api/admin/keys/:id/revoke` | `operator` | Mark unused or redeemed key `revoked` (optionally revoking linked subscription); require `reason`. |
| **Logs** | `GET /api/admin/logins` | `readonly` | Paginated filterable `login_history` (masked IPs, provider, `aal`, outcome). |
| | `GET /api/admin/audit-logs` | `readonly` | Paginated `audit_logs` with before/after JSON diff viewer. |

---

## 6. Standalone Admin Dashboard Pages (`web/`)

| Route | Gate Requirement | Purpose & Components |
|---|---|---|
| `/login` | Public | Clean **"Sign in with Google"** button triggering Supabase OAuth PKCE; displays clear *"Access denied — account not authorized"* message if Google account is not in `admin_users`. |
| `/mfa` | Valid `aal1` + allowlisted admin | First-time TOTP authenticator QR enrollment + 6-digit TOTP verification challenge upgrading session to `aal2`. Blocks navigation to admin pages until `aal2` passes. |
| `/` | `aal2` + `readonly`+ | KPI cards (active users, trials, paid plans, active devices, recent failed logins) and quick jump links. |
| `/users` | `aal2` + `readonly`+ | Searchable user table with status badges and plan column. |
| `/users/:id` | `aal2` + `readonly`+ | User profile, subscription editor modal (requires reason), device seat list (Revoke/Block buttons), and user login timeline. |
| `/plans` | `aal2` + `readonly`+ (`super_admin` edit) | Plan catalog table (`trial`, `monthly`, `yearly`, `lifetime`) editing `max_devices` (1–3), grace hours, and feature JSON. |
| `/devices` | `aal2` + `readonly`+ | Cross-tenant device hash search, platform/version info, Revoke / Block actions. |
| `/keys` | `aal2` + `readonly`+ | Batch license key generator form + one-time CSV download modal + prefix search & Revoke action. |
| `/logins` | `aal2` + `readonly`+ | Filterable authentication & activation audit table (admin & customer events, outcomes, `aal`). |
| `/audit` | `aal2` + `readonly`+ | Read-only administrative audit trail showing actor, timestamp, mandatory reason, and side-by-side before/after JSON diff. |
| `/team` | `aal2` + `super_admin` | Manage `admin_users` (invite/add admin email, assign `readonly`/`operator`/`super_admin`, deactivate compromised admin). |

---

## 7. Next Steps (Awaiting Approval)

Once you approve this plan:
1. Initialize `package.json`, TypeScript/Express `server/`, and Vite React `web/` inside `admin-dashboard/`.
2. Write `supabase/migrations/001_admin_schema.sql` (tables, RLS, helper functions, append-only triggers).
3. Implement `server/` auth/MFA/RBAC middleware, secret-isolation tests, and admin API endpoints.
4. Build `web/` login/2FA flow and dashboard views, verified with automated unit/integration tests without committing secrets.
