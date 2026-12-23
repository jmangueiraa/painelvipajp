-- ==============================================================================
-- DÉBITO AUTOMÁTICO NO CARTÃO (assinatura recorrente Mercado Pago)
-- Guarda só IDs/status da assinatura; número de cartão nunca entra no banco.
-- Idempotente.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.card_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  server_login text,
  mp_preapproval_id text,
  payer_email text NOT NULL,
  screens int NOT NULL DEFAULT 1 CHECK (screens BETWEEN 1 AND 3),
  amount_cents int NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','authorized','paused','cancelled')),
  next_payment_date timestamptz,
  last_payment_id text,
  last_charge_status text,
  last_charge_at timestamptz,
  failure_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS card_subscriptions_mp_preapproval_idx
  ON public.card_subscriptions (mp_preapproval_id)
  WHERE mp_preapproval_id IS NOT NULL;

-- Uma assinatura ativa por cliente.
CREATE UNIQUE INDEX IF NOT EXISTS card_subscriptions_one_active_per_client_idx
  ON public.card_subscriptions (client_id)
  WHERE status IN ('pending','authorized','paused');

CREATE INDEX IF NOT EXISTS card_subscriptions_owner_idx
  ON public.card_subscriptions (owner_id, status);
CREATE INDEX IF NOT EXISTS card_subscriptions_login_idx
  ON public.card_subscriptions (owner_id, lower(server_login));

ALTER TABLE public.card_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "card_subscriptions_owner" ON public.card_subscriptions;
CREATE POLICY "card_subscriptions_owner" ON public.card_subscriptions
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.card_subscriptions TO authenticated, service_role;

-- Fatura de cada cobrança recorrente: idempotência do webhook.
ALTER TABLE public.renewal_requests
  ADD COLUMN IF NOT EXISTS mp_authorized_payment_id text,
  ADD COLUMN IF NOT EXISTS card_subscription_id uuid REFERENCES public.card_subscriptions(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS renewal_requests_mp_authorized_payment_idx
  ON public.renewal_requests (mp_authorized_payment_id)
  WHERE mp_authorized_payment_id IS NOT NULL;
