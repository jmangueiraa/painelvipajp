// Server-only: débito automático no cartão via assinaturas (preapproval)
// do Mercado Pago. O cartão é cadastrado no checkout do MP (init_point);
// aqui guardamos só IDs/status. Cobrança aprovada reaproveita
// finalizePaidRenewal (Auto ON/OFF, RBOYS, dias corridos, idempotência).

import {
  buildPreapprovalPayload,
  chargeIdempotencyKey,
  classifyChargeStatus,
  normalizeSubscriptionStatus,
  type CardSubscriptionStatus,
} from "./card-subscription";

export interface CardSubscriptionRow {
  id: string;
  owner_id: string;
  client_id: string;
  server_login: string | null;
  mp_preapproval_id: string | null;
  payer_email: string;
  screens: number;
  amount_cents: number;
  status: CardSubscriptionStatus | string;
  next_payment_date: string | null;
  last_payment_id: string | null;
  last_charge_status: string | null;
  last_charge_at: string | null;
  failure_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface MpPreapproval {
  id: string;
  status?: string;
  init_point?: string;
  external_reference?: string;
  next_payment_date?: string | null;
  payer_email?: string;
  auto_recurring?: { transaction_amount?: number };
}

export interface MpAuthorizedPayment {
  id: string | number;
  preapproval_id?: string;
  status?: string;
  debit_date?: string;
  retry_attempt?: number;
  transaction_amount?: number;
  payment?: { id?: string | number; status?: string; status_detail?: string };
}

async function mpFetch<T>(accessToken: string, path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(`https://api.mercadopago.com${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

export async function createMpPreapproval(
  accessToken: string,
  input: Parameters<typeof buildPreapprovalPayload>[0],
): Promise<{ ok: boolean; preapproval?: MpPreapproval; error?: string }> {
  const { ok, data } = await mpFetch<MpPreapproval & { message?: string; cause?: Array<{ description?: string }> }>(
    accessToken,
    "/preapproval",
    {
      method: "POST",
      headers: { "X-Idempotency-Key": `card-sub:${input.externalReference}` },
      body: JSON.stringify(buildPreapprovalPayload(input)),
    },
  );
  if (!ok || !data.id) {
    const msg = data.cause?.map((c) => c.description).filter(Boolean).join("; ") || data.message || "Falha ao criar assinatura no Mercado Pago.";
    return { ok: false, error: msg };
  }
  return { ok: true, preapproval: data };
}

export async function getMpPreapproval(accessToken: string, id: string) {
  const { ok, data } = await mpFetch<MpPreapproval>(accessToken, `/preapproval/${encodeURIComponent(id)}`);
  return ok ? data : null;
}

export async function cancelMpPreapproval(accessToken: string, id: string): Promise<boolean> {
  const { ok } = await mpFetch(accessToken, `/preapproval/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ status: "cancelled" }),
  });
  return ok;
}

export async function getMpAuthorizedPayment(accessToken: string, id: string) {
  const { ok, data } = await mpFetch<MpAuthorizedPayment>(accessToken, `/authorized_payments/${encodeURIComponent(id)}`);
  return ok ? data : null;
}

// ---------------------------------------------------------------------------
// Processamento de cobrança (webhook), com dependências injetáveis p/ testes.
// ---------------------------------------------------------------------------

export interface ChargeDeps {
  findSubscriptionByPreapprovalId: (preapprovalId: string) => Promise<CardSubscriptionRow | null>;
  findSubscriptionById: (id: string) => Promise<CardSubscriptionRow | null>;
  updateSubscription: (id: string, patch: Partial<CardSubscriptionRow>) => Promise<void>;
  /** Cria (ou reaproveita) a fatura da cobrança; idempotente pela chave. */
  ensureRenewalForCharge: (input: {
    subscription: CardSubscriptionRow;
    idempotencyKey: string;
    paymentId: string | null;
    amountCents: number;
  }) => Promise<{ renewalId: string; alreadyExisted: boolean }>;
  finalizePaidRenewal: (renewalId: string, payment: { id: string | null; status: string; transaction_amount: number }) => Promise<{ claimed: boolean; reason?: string }>;
  notifyChargeRejected: (subscription: CardSubscriptionRow, statusDetail?: string) => Promise<void>;
}

export interface ChargeEvent {
  authorizedPaymentId?: string | number | null;
  preapprovalId?: string | null;
  subscriptionId?: string | null; // external_reference
  paymentId?: string | number | null;
  paymentStatus?: string | null;
  statusDetail?: string;
  amountCents?: number | null;
}

export type ChargeResult =
  | { ok: true; outcome: "renewed" | "already_processed" | "rejected_recorded" | "pending_recorded" | "cancelled_recorded" | "ignored" }
  | { ok: false; outcome: "subscription_not_found" | "no_idempotency_key" };

export async function processSubscriptionCharge(deps: ChargeDeps, event: ChargeEvent): Promise<ChargeResult> {
  const subscription = event.preapprovalId
    ? await deps.findSubscriptionByPreapprovalId(event.preapprovalId)
    : event.subscriptionId
      ? await deps.findSubscriptionById(event.subscriptionId)
      : null;
  if (!subscription) return { ok: false, outcome: "subscription_not_found" };

  const outcome = classifyChargeStatus(event.paymentStatus);
  const now = new Date().toISOString();

  if (outcome === "approved") {
    const key = chargeIdempotencyKey(event.authorizedPaymentId, event.paymentId);
    if (!key) return { ok: false, outcome: "no_idempotency_key" };
    const amountCents = event.amountCents ?? subscription.amount_cents;
    const { renewalId, alreadyExisted } = await deps.ensureRenewalForCharge({
      subscription,
      idempotencyKey: key,
      paymentId: event.paymentId ? String(event.paymentId) : null,
      amountCents,
    });
    // finalizePaidRenewal é idempotente (claim atômico) e respeita Auto OFF:
    // fatura marcada como paga sem estender quando global/cliente OFF.
    const fin = await deps.finalizePaidRenewal(renewalId, {
      id: event.paymentId ? String(event.paymentId) : null,
      status: "approved",
      transaction_amount: amountCents / 100,
    });
    await deps.updateSubscription(subscription.id, {
      last_payment_id: event.paymentId ? String(event.paymentId) : subscription.last_payment_id,
      last_charge_status: "approved",
      last_charge_at: now,
      failure_count: 0,
    });
    return { ok: true, outcome: fin.claimed && !alreadyExisted ? "renewed" : "already_processed" };
  }

  if (outcome === "rejected") {
    // Uma recusa isolada não cancela a assinatura: o MP retenta.
    await deps.updateSubscription(subscription.id, {
      last_charge_status: "rejected",
      last_charge_at: now,
      failure_count: (subscription.failure_count ?? 0) + 1,
    });
    await deps.notifyChargeRejected(subscription, event.statusDetail).catch(() => undefined);
    return { ok: true, outcome: "rejected_recorded" };
  }

  if (outcome === "cancelled") {
    await deps.updateSubscription(subscription.id, { last_charge_status: "cancelled", last_charge_at: now });
    return { ok: true, outcome: "cancelled_recorded" };
  }

  if (outcome === "pending") {
    await deps.updateSubscription(subscription.id, { last_charge_status: "pending", last_charge_at: now });
    return { ok: true, outcome: "pending_recorded" };
  }

  return { ok: true, outcome: "ignored" };
}

export async function processPreapprovalStatus(
  deps: Pick<ChargeDeps, "findSubscriptionByPreapprovalId" | "findSubscriptionById" | "updateSubscription">,
  preapproval: MpPreapproval,
): Promise<{ ok: boolean; status?: CardSubscriptionStatus }> {
  const subscription = preapproval.id
    ? await deps.findSubscriptionByPreapprovalId(preapproval.id)
    : preapproval.external_reference
      ? await deps.findSubscriptionById(preapproval.external_reference)
      : null;
  if (!subscription) return { ok: false };
  const status = normalizeSubscriptionStatus(preapproval.status);
  await deps.updateSubscription(subscription.id, {
    status,
    mp_preapproval_id: preapproval.id ?? subscription.mp_preapproval_id,
    next_payment_date: preapproval.next_payment_date ?? subscription.next_payment_date,
  });
  return { ok: true, status };
}
