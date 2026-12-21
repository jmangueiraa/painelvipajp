-- ==============================================================================
-- RENOVAÇÃO EM DIAS CORRIDOS (sem data fixa)
-- Vencido dia 20 e renovou dia 22 com plano de 30 dias: vence 22 + 30 dias.
-- Quem renova antes do vencimento não perde dias:
-- base = GREATEST(vencimento atual, hoje em America/Sao_Paulo).
-- Idempotente: pode rodar mais de uma vez no SQL Editor.
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.portal_finalize_client_renewal(
  _client_id UUID,
  _days INT,
  _user_id UUID DEFAULT NULL,
  _amount_cents INT DEFAULT NULL,
  _notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_client RECORD;
  v_new_due DATE;
  v_today DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::DATE;
BEGIN
  SELECT id, user_id, name, phone, due_date, status, price_cents
  INTO v_client
  FROM public.clients
  WHERE id = _client_id;

  IF v_client.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cliente não encontrado');
  END IF;

  v_new_due := GREATEST(coalesce(v_client.due_date, v_today), v_today)
    + (_days || ' days')::interval;

  UPDATE public.clients
  SET due_date = v_new_due,
      status = 'ativo',
      updated_at = now()
  WHERE id = _client_id;

  IF _amount_cents IS NOT NULL AND _amount_cents > 0 THEN
    INSERT INTO public.payments (client_id, user_id, amount_cents, paid_at, method, notes)
    VALUES (
      _client_id,
      coalesce(v_client.user_id, _user_id, (SELECT user_id FROM public.settings LIMIT 1)),
      _amount_cents,
      now(),
      'pix_mercadopago',
      coalesce(_notes, 'Renovação ' || _days || ' dias - Mercado Pago')
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'client_id', v_client.id,
    'name', v_client.name,
    'phone', v_client.phone,
    'old_due_date', v_client.due_date,
    'new_due_date', v_new_due
  );
END;
$$;

REVOKE ALL ON FUNCTION public.portal_finalize_client_renewal(UUID, INT, UUID, INT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.portal_finalize_client_renewal(UUID, INT, UUID, INT, TEXT) TO anon, authenticated, service_role;
