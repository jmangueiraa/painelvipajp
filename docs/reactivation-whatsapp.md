# Reativação de ex-clientes pelo WhatsApp (Evolution API)

Tela **Reativação** no Painel ADM do portal (acesso rápido e menu Mais).

## Como funciona

- Lista somente clientes **vencidos no banco local** do portal, com telefone
  brasileiro válido. A tela avisa que essa fonte pode divergir do servidor
  IPTV (RBOYS); confira antes de cobrar ou prometer reativação.
- Clientes suspensos/cancelados e cadastros com “não contatar”, “opt-out”,
  “não enviar”, “sem WhatsApp” ou “bloqueou” nas observações ficam fora.
- Mensagem editável com variáveis `{nome}`, `{plano}`, `{vencimento}` e
  `{login}`, com prévia antes do envio.
- Lote de no máximo **20** ex-clientes, um envio por vez, com intervalo de
  **8 a 15 segundos** entre mensagens, confirmação antes de enviar, progresso,
  resultado por cliente e botão para parar após o envio atual. Envio incerto
  não é repetido automaticamente.
- Botão **Enviar teste** para um número avulso, para confirmar a chegada antes
  do primeiro lote.
- No servidor, cada envio relê o cliente e confere dono, vencimento local,
  telefone e marca de não contatar antes de chamar a Evolution do próprio dono
  (`sendEvolutionText`). A chave da Evolution nunca vai ao navegador.

## Histórico (opcional)

O envio funciona sem tabela nova. Para guardar histórico persistente dos
envios de reativação, execute uma vez no editor SQL do banco já utilizado:

```sql
CREATE TABLE IF NOT EXISTS public.whatsapp_reactivation_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  client_id uuid,
  phone text NOT NULL,
  message text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  error text,
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.whatsapp_reactivation_log TO service_role;
REVOKE ALL ON public.whatsapp_reactivation_log FROM anon;
ALTER TABLE public.whatsapp_reactivation_log ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS whatsapp_reactivation_log_user_created_idx
  ON public.whatsapp_reactivation_log (user_id, created_at DESC);
```

Sem a tabela, o resultado aparece na tela durante o lote, mas não fica
registrado no banco.
