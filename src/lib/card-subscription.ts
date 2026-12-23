// Débito automático no cartão (assinatura recorrente Mercado Pago).
// Lógica pura, sem acesso a banco/rede, para ser testável.

export const CARD_SUBSCRIPTION_PLANS = [
  { screens: 1, price_cents: 3000, label: "1 tela" },
  { screens: 2, price_cents: 5000, label: "2 telas" },
  { screens: 3, price_cents: 6000, label: "3 telas" },
] as const;

// Mesma taxa repassada no cartão avulso (mp-create-card).
export const CARD_FEE_PERCENT = 4.99;

export function applyCardFee(priceCents: number): number {
  return Math.ceil(priceCents / (1 - CARD_FEE_PERCENT / 100));
}

export function planForScreens(screens: number) {
  return CARD_SUBSCRIPTION_PLANS.find((p) => p.screens === screens) ?? null;
}

export function isValidPayerEmail(email: unknown): email is string {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export type CardSubscriptionStatus = "pending" | "authorized" | "paused" | "cancelled";

export function normalizeSubscriptionStatus(raw: unknown): CardSubscriptionStatus {
  const s = String(raw ?? "").toLowerCase();
  if (s === "authorized") return "authorized";
  if (s === "paused") return "paused";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return "pending";
}

export function isActiveSubscriptionStatus(status: string): boolean {
  return status === "pending" || status === "authorized" || status === "paused";
}

/**
 * Primeira cobrança: no vencimento atual se ele ainda está no futuro
 * (cliente não paga duas vezes pelo mesmo período); se já venceu ou
 * vence hoje, a primeira cobrança é imediata (start_date omitido/hoje).
 * Retorna ISO ou null para cobrança imediata.
 */
export function subscriptionStartDate(dueDate: string | null | undefined, todayISO: string): string | null {
  if (!dueDate) return null;
  const due = dueDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  if (due <= todayISO) return null;
  return `${due}T08:00:00.000-03:00`;
}

export interface PreapprovalPayloadInput {
  externalReference: string;
  payerEmail: string;
  screens: number;
  amountCents: number;
  backUrl: string;
  startDate: string | null;
}

export function buildPreapprovalPayload(input: PreapprovalPayloadInput) {
  const plan = planForScreens(input.screens);
  return {
    reason: `AJPVIP ${plan?.label ?? `${input.screens} telas`} - débito automático`,
    external_reference: input.externalReference,
    payer_email: input.payerEmail.trim().toLowerCase(),
    back_url: input.backUrl,
    status: "pending",
    auto_recurring: {
      frequency: 1,
      frequency_type: "months",
      transaction_amount: Number((input.amountCents / 100).toFixed(2)),
      currency_id: "BRL",
      ...(input.startDate ? { start_date: input.startDate } : {}),
    },
  };
}

export type WebhookTopic = "subscription_preapproval" | "subscription_authorized_payment" | "payment" | "other";

export function classifyWebhookTopic(body: { type?: unknown; topic?: unknown; action?: unknown }): WebhookTopic {
  const raw = String(body.type ?? body.topic ?? "").toLowerCase();
  if (raw.includes("subscription_authorized_payment")) return "subscription_authorized_payment";
  if (raw.includes("subscription_preapproval") || raw === "preapproval") return "subscription_preapproval";
  if (raw === "payment") return "payment";
  return "other";
}

export type ChargeOutcome = "approved" | "rejected" | "pending" | "cancelled" | "other";

export function classifyChargeStatus(status: unknown): ChargeOutcome {
  const s = String(status ?? "").toLowerCase();
  if (s === "approved") return "approved";
  if (s === "rejected") return "rejected";
  if (s === "cancelled" || s === "canceled" || s === "refunded" || s === "charged_back") return "cancelled";
  if (s === "pending" || s === "in_process" || s === "scheduled" || s === "processing") return "pending";
  return "other";
}

/** Chave de idempotência de uma cobrança da assinatura. */
export function chargeIdempotencyKey(authorizedPaymentId: string | number | null | undefined, paymentId: string | number | null | undefined): string | null {
  if (authorizedPaymentId) return `authpay:${authorizedPaymentId}`;
  if (paymentId) return `payment:${paymentId}`;
  return null;
}
