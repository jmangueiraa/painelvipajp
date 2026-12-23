
// Server-only: deps reais + entrada do webhook de assinaturas do MP.
import {
  getMpAuthorizedPayment,
  getMpPreapproval,
  processPreapprovalStatus,
  processSubscriptionCharge,
  type CardSubscriptionRow,
  type ChargeDeps,
} from "./card-subscription.server";
import { classifyWebhookTopic } from "./card-subscription";

async function mpTokenForOwner(ownerId?: string | null): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (ownerId) {
    const { data } = await supabaseAdmin.from("settings").select("mp_access_token").eq("user_id", ownerId).maybeSingle();
    const t = (data as any)?.mp_access_token?.trim();
    if (t) return t;
  }
  const { data } = await supabaseAdmin
    .from("settings").select("mp_access_token").not("mp_access_token", "is", null).limit(1).maybeSingle();
  return (data as any)?.mp_access_token?.trim() || null;
}

export function realChargeDeps(): ChargeDeps {
  const table = async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return { supabaseAdmin, subs: (supabaseAdmin as any).from("card_subscriptions") };
  };
  return {
    findSubscriptionByPreapprovalId: async (preapprovalId) => {
      const { subs } = await table();
      const { data } = await subs.select("*").eq("mp_preapproval_id", preapprovalId).maybeSingle();
      return (data as CardSubscriptionRow) ?? null;
    },
    findSubscriptionById: async (id) => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const { subs } = await table();
      const { data } = await subs.select("*").eq("id", id).maybeSingle();
      return (data as CardSubscriptionRow) ?? null;
    },
    updateSubscription: async (id, patch) => {
      const { subs } = await table();
      await subs.update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    },
    ensureRenewalForCharge: async ({ subscription, idempotencyKey, paymentId, amountCents }) => {
      const { supabaseAdmin } = await table();
      const find = async () => {
        const { data } = await (supabaseAdmin as any)
          .from("renewal_requests").select("id").eq("mp_authorized_payment_id", idempotencyKey).maybeSingle();
        return data?.id as string | undefined;
      };
      const existing = await find();
      if (existing) return { renewalId: existing, alreadyExisted: true };
      const { data, error } = await (supabaseAdmin as any)
        .from("renewal_requests")
        .insert({
          client_id: subscription.client_id,
          user_id: subscription.owner_id,
          days: 30,
          amount_cents: amountCents,
          status: "awaiting_payment",
          label: `Débito automático ${subscription.screens} tela(s)`,
          mp_authorized_payment_id: idempotencyKey,
          card_subscription_id: subscription.id,
          mp_payment_id: paymentId ?? undefined,
        })
        .select("id")
        .single();
      if (error || !data) {
        // Corrida entre webhooks: o índice único garante uma fatura só.
        const raced = await find();
        if (raced) return { renewalId: raced, alreadyExisted: true };
        throw new Error(error?.message || "Falha ao criar fatura da assinatura");
      }
      return { renewalId: data.id, alreadyExisted: false };
    },
    finalizePaidRenewal: async (renewalId, payment) => {
      const { finalizePaidRenewal } = await import("./portal-renewal-finalize.server");
      const res = await finalizePaidRenewal(renewalId, {
        id: payment.id,
        status: payment.status,
        transaction_amount: payment.transaction_amount,
        payment_type_id: "credit_card",
        payment_method_id: "credit_card",
        description: "Débito automático AJPVIP",
      });
      return { claimed: res.claimed, reason: res.reason };
    },
    notifyChargeRejected: async (subscription, statusDetail) => {
      const { supabaseAdmin } = await table();
      const { data: c } = await supabaseAdmin
        .from("clients").select("name,phone").eq("id", subscription.client_id).maybeSingle();
      const { notify } = await import("./notifications.server");
      await notify("payment_rejected", {
        nome: (c as any)?.name ?? subscription.server_login ?? "Cliente",
        telefone: (c as any)?.phone ?? null,
        email: subscription.payer_email,
        plano: `Débito automático ${subscription.screens} tela(s)`,
        valor: (subscription.amount_cents / 100).toFixed(2).replace(".", ","),
        metodo: "Cartão Mercado Pago (assinatura)",
        extra: `Cobrança recusada${statusDetail ? `: ${statusDetail}` : ""}. O Mercado Pago vai retentar; cliente pode trocar o cartão ou pagar no Pix pelo portal.`,
      }).catch(() => undefined);
      // Push para o cliente (canal já existente), sem WhatsApp em massa.
      try {
        const { data: tokRows } = await supabaseAdmin.from("push_tokens").select("token").eq("client_id", subscription.client_id);
        const tokens = (tokRows || []).map((r: { token: string }) => r.token);
        if (tokens.length) {
          const { sendPushToTokens } = await import("./fcm-send.server");
          await sendPushToTokens({
            tokens,
            title: "⚠️ Débito automático recusado",
            body: "Não conseguimos debitar seu cartão. Troque o cartão ou pague no Pix pelo portal para não ficar sem acesso.",
            url: "/portal/painel",
          });
        }
      } catch { /* best-effort */ }
    },
  };
}

/**
 * Trata notificações de assinatura do MP. Retorna null quando o evento
 * não é de assinatura (segue o fluxo normal de pagamento).
 * Nunca confia no payload: busca o recurso real na API do MP.
 */
export async function handleMpSubscriptionWebhook(
  body: { type?: unknown; topic?: unknown; action?: unknown; data?: { id?: string | number } },
  url: URL,
): Promise<{ ok: boolean; outcome: string } | null> {
  const topic = classifyWebhookTopic(body);
  if (topic === "other") return null;
  const resourceId = String(body.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? "");
  if (!resourceId) return { ok: true, outcome: "no_resource_id" };

  const deps = realChargeDeps();
  const token = await mpTokenForOwner();
  if (!token) return { ok: false, outcome: "mp_not_configured" };

  if (topic === "subscription_preapproval") {
    const preapproval = await getMpPreapproval(token, resourceId);
    if (!preapproval) return { ok: false, outcome: "preapproval_fetch_failed" };
    const res = await processPreapprovalStatus(deps, preapproval);
    return { ok: res.ok, outcome: res.ok ? `preapproval_${res.status}` : "subscription_not_found" };
  }

  if (topic === "subscription_authorized_payment") {
    const charge = await getMpAuthorizedPayment(token, resourceId);
    if (!charge) return { ok: false, outcome: "authorized_payment_fetch_failed" };
    const res = await processSubscriptionCharge(deps, {
      authorizedPaymentId: charge.id,
      preapprovalId: charge.preapproval_id ?? null,
      paymentId: charge.payment?.id ?? null,
      paymentStatus: charge.payment?.status ?? charge.status ?? null,
      statusDetail: charge.payment?.status_detail,
      amountCents: charge.transaction_amount ? Math.round(charge.transaction_amount * 100) : null,
    });
    return { ok: res.ok, outcome: res.outcome };
  }

  // topic payment: pode ser a cobrança gerada pela assinatura. Só trata
  // aqui se o external_reference apontar para uma assinatura nossa;
  // caso contrário devolve null para o fluxo normal de renovação.
  const res = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(resourceId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const payment = (await res.json().catch(() => ({}))) as {
    id?: string | number; status?: string; status_detail?: string;
    external_reference?: string; transaction_amount?: number;
  };
  const sub = payment.external_reference ? await deps.findSubscriptionById(payment.external_reference) : null;
  if (!sub) return null;
  const result = await processSubscriptionCharge(deps, {
    subscriptionId: sub.id,
    paymentId: payment.id ?? resourceId,
    paymentStatus: payment.status ?? null,
    statusDetail: payment.status_detail,
    amountCents: payment.transaction_amount ? Math.round(payment.transaction_amount * 100) : null,
  });
  return { ok: result.ok, outcome: result.outcome };
}
