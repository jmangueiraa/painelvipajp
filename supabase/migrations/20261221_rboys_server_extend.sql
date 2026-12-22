-- Idempotência da extensão no RBOYS pós-pagamento: uma fatura paga
-- estende no servidor uma única vez; falha fica registrada p/ retry/manual.
ALTER TABLE public.renewal_requests
  ADD COLUMN IF NOT EXISTS server_extend_status TEXT,
  ADD COLUMN IF NOT EXISTS server_extend_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS server_extend_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS server_extended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS server_extend_plan_id TEXT,
  ADD COLUMN IF NOT EXISTS server_extend_error TEXT;

NOTIFY pgrst, 'reload schema';
