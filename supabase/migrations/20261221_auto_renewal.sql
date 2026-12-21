-- ==============================================================================
-- RENOVAÇÃO AUTOMÁTICA: opção individual por cliente + chave global da revenda
-- - clients.auto_renewal_enabled: interruptor do cliente no Painel ADM
-- - settings.auto_renewal_enabled: chave global da integração do dono
-- A renovação pós-pagamento só ocorre quando AMBAS estão true.
-- Padrão true mantém o comportamento atual. RLS e user_id intactos.
-- Idempotente: pode rodar mais de uma vez no SQL Editor.
-- ==============================================================================

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS auto_renewal_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS auto_renewal_enabled boolean NOT NULL DEFAULT true;

-- Atualiza o upsert do Painel ADM para persistir o campo do cliente
-- (mesma função de 20261111_portal_admin.sql, com auto_renewal_enabled).
CREATE OR REPLACE FUNCTION public.portal_admin_upsert_client(
  _admin_key TEXT,
  _owner_id UUID,
  _id UUID,
  _payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM public._portal_assert_admin_key(_admin_key);

  IF _id IS NULL THEN
    INSERT INTO public.clients (
      user_id, name, phone, iptv_login, iptv_password,
      plan_id, server_id, price_cents, points, due_date,
      status, auto_charge, auto_renewal_enabled, notes,
      referred_by, partner_id, partner_code
    )
    VALUES (
      _owner_id,
      _payload->>'name',
      _payload->>'phone',
      NULLIF(_payload->>'iptv_login', ''),
      NULLIF(_payload->>'iptv_password', ''),
      NULLIF(_payload->>'plan_id', '')::UUID,
      NULLIF(_payload->>'server_id', '')::UUID,
      coalesce((_payload->>'price_cents')::INT, 0),
      coalesce((_payload->>'points')::INT, 1),
      (_payload->>'due_date')::DATE,
      coalesce((_payload->>'status')::public.client_status, 'ativo'::public.client_status),
      coalesce((_payload->>'auto_charge')::BOOLEAN, true),
      coalesce((_payload->>'auto_renewal_enabled')::BOOLEAN, true),
      NULLIF(_payload->>'notes', ''),
      NULLIF(_payload->>'referred_by', '')::UUID,
      NULLIF(_payload->>'partner_id', '')::UUID,
      NULLIF(_payload->>'partner_code', '')
    )
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.clients
    SET
      name = _payload->>'name',
      phone = _payload->>'phone',
      iptv_login = NULLIF(_payload->>'iptv_login', ''),
      iptv_password = NULLIF(_payload->>'iptv_password', ''),
      plan_id = NULLIF(_payload->>'plan_id', '')::UUID,
      server_id = NULLIF(_payload->>'server_id', '')::UUID,
      price_cents = coalesce((_payload->>'price_cents')::INT, price_cents),
      points = coalesce((_payload->>'points')::INT, points),
      due_date = coalesce((_payload->>'due_date')::DATE, due_date),
      status = coalesce((_payload->>'status')::public.client_status, status),
      auto_charge = coalesce((_payload->>'auto_charge')::BOOLEAN, auto_charge),
      auto_renewal_enabled = coalesce((_payload->>'auto_renewal_enabled')::BOOLEAN, auto_renewal_enabled),
      notes = NULLIF(_payload->>'notes', ''),
      referred_by = CASE WHEN _payload ? 'referred_by' THEN NULLIF(_payload->>'referred_by', '')::UUID ELSE referred_by END,
      partner_id = CASE WHEN _payload ? 'partner_id' THEN NULLIF(_payload->>'partner_id', '')::UUID ELSE partner_id END,
      partner_code = CASE WHEN _payload ? 'partner_code' THEN NULLIF(_payload->>'partner_code', '') ELSE partner_code END
    WHERE id = _id
    RETURNING id INTO v_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.portal_admin_upsert_client(TEXT, UUID, UUID, JSONB) TO anon, authenticated, service_role;
