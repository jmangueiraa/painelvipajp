# Débito automático no cartão — publicação

Implementado em 23/12/2026 (autorização de Augusto). Assinatura recorrente
Mercado Pago (preapproval sem plano, status pending → checkout do MP para
cadastrar o cartão). Cobrança aprovada cria fatura idempotente e reaproveita
`finalizePaidRenewal` (Auto ON/OFF global/cliente, extensão no RBOYS, dias
corridos). Recusa registra, avisa (Telegram/notify + push ao cliente) e não
cancela a assinatura. Valor mensal = plano oficial (1 tela R$30, 2 telas
R$50, 3 telas R$60) + taxa do cartão de 4,99% repassada, igual ao cartão
avulso (ex.: 1 tela = R$31,58/mês). Primeira cobrança no vencimento atual
se futuro; vencido cobra na ativação.

## Passos para produção (agente principal, com aprovação)
1. Publicar os arquivos do commit no GitHub `jmangueiraa/painelvipajp` (main).
2. Aplicar `supabase/migrations/20261223_card_subscriptions.sql` no Supabase
   de produção (idempotente) e verificar tabela/colunas/índices.
3. Publicar no Lovable e redeploy na Vercel.
4. No painel de desenvolvedor do Mercado Pago, na aplicação do token usado,
   configurar webhook para `https://portalajp.com.br/api/public/portal/mp-webhook`
   (ou o domínio que responder) com eventos: Pagamentos e Planos e
   Assinaturas (subscription_preapproval e subscription_authorized_payment).
   Sem isso, cobrança recorrente não renova sozinha.
5. Teste real controlado: Augusto ativa no próprio cadastro (Faturas →
   Débito automático), cadastra cartão no MP, confere selo "💳 Débito auto"
   no card do cliente no Painel ADM e status no portal. Não testar cobrando
   cliente real sem ele pedir.

## Degradação antes da migração/publicação
- Card do cliente some se a tabela não existir (status retorna available:false).
- Webhook ignora eventos de assinatura com erro logado; fluxo Pix intacto.
- Admin mostra selo só se houver assinaturas na tabela.

## Arquivos
- `src/lib/card-subscription.ts` (lógica pura)
- `src/lib/card-subscription.server.ts` (API MP + processamento injetável)
- `src/lib/card-subscription-webhook.server.ts` (deps reais + webhook)
- `src/routes/api/public/portal/card-subscription.ts` (status/create/cancel/change_card)
- `src/routes/api/public/portal/mp-webhook.ts` (branch de assinaturas)
- `src/components/portal/card-subscription-card.tsx` (cliente, aba Faturas)
- `src/routes/portal.painel.tsx`, `src/components/portal/portal-admin-panel.tsx`,
  `src/lib/portal-admin.server.ts` (selo no admin)
- `supabase/migrations/20261223_card_subscriptions.sql`
- `tests/card-subscription.test.ts`
