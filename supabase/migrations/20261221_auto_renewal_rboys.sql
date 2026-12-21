-- ==============================================================================
-- RENOVAÇÃO AUTOMÁTICA por login do RBOYS (sem cadastro local)
-- Gestão de clientes é pelo RBOYS; esta tabela mínima guarda só a preferência
-- Auto ON/OFF por login do servidor. Banco local continua existindo por trás
-- para cobrança/portal/WhatsApp. Idempotente.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.auto_renewal_overrides (
  owner_id uuid NOT NULL,
  service_type text NOT NULL DEFAULT 'iptv',
  server_login text NOT NULL,
  auto_renewal_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, service_type, server_login)
);
ALTER TABLE public.auto_renewal_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auto_renewal_overrides_owner" ON public.auto_renewal_overrides;
CREATE POLICY "auto_renewal_overrides_owner" ON public.auto_renewal_overrides
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.auto_renewal_overrides TO authenticated, service_role;
