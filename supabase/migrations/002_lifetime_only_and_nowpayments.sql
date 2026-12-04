-- Lifetime-only plan cleanup & NOWPayments payment_orders table (idempotent)

-- 1. Deactivate discontinued trial, monthly, and yearly plans; ensure lifetime is active
UPDATE public.plans
   SET is_active = false
 WHERE code IN ('trial', 'monthly', 'yearly');

INSERT INTO public.plans (code, name, billing_kind, duration_days, max_devices, offline_grace_hours, features, is_active)
VALUES ('lifetime', 'Lifetime License', 'one_time', NULL, 3, 336, '{"byok": true, "cloud": false}'::jsonb, true)
ON CONFLICT (code) DO UPDATE
  SET name = 'Lifetime License',
      billing_kind = 'one_time',
      duration_days = NULL,
      max_devices = 3,
      is_active = true;

-- 2. Store payment checkout orders (NOWPayments + Admin manual override)
CREATE TABLE IF NOT EXISTS public.payment_orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            text UNIQUE NOT NULL,
  customer_email      text NOT NULL,
  customer_id         uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  plan_code           text NOT NULL DEFAULT 'lifetime' REFERENCES public.plans(code),
  amount_usd          numeric(10,2) NOT NULL,
  pay_currency        text,
  provider            text NOT NULL DEFAULT 'nowpayments',
  provider_invoice_id text,
  provider_payment_id text,
  invoice_url         text,
  status              text NOT NULL DEFAULT 'pending',
  raw_status          text,
  license_granted_at  timestamptz,
  paid_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_email_lower ON public.payment_orders (lower(customer_email));
CREATE INDEX IF NOT EXISTS idx_payment_orders_created ON public.payment_orders (created_at DESC);

DROP TRIGGER IF EXISTS trg_payment_orders_updated ON public.payment_orders;
CREATE TRIGGER trg_payment_orders_updated BEFORE UPDATE ON public.payment_orders
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
