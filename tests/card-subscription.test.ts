import { describe, expect, test } from "bun:test";
import {
  applyCardFee,
  buildPreapprovalPayload,
  classifyWebhookTopic,
  planForScreens,
  subscriptionStartDate,
} from "../src/lib/card-subscription";
import {
  processPreapprovalStatus,
  processSubscriptionCharge,
  type CardSubscriptionRow,
  type ChargeDeps,
} from "../src/lib/card-subscription.server";

const sub: CardSubscriptionRow = {
  id: "11111111-1111-4111-8111-111111111111",
  owner_id: "owner-1",
  client_id: "client-1",
  server_login: "rb0001",
  mp_preapproval_id: "pre-1",
  payer_email: "cliente@example.com",
  screens: 1,
  amount_cents: applyCardFee(3000),
  status: "authorized",
  next_payment_date: null,
  last_payment_id: null,
  last_charge_status: null,
  last_charge_at: null,
  failure_count: 0,
};

function makeDeps() {
  const state = {
    subscription: { ...sub },
    renewals: new Map<string, string>(),
    finalizeCalls: [] as string[],
    rejectedNotices: 0,
    claimedRenewals: new Set<string>(),
  };
  const deps: ChargeDeps = {
    findSubscriptionByPreapprovalId: async (id) => (id === state.subscription.mp_preapproval_id ? state.subscription : null),
    findSubscriptionById: async (id) => (id === state.subscription.id ? state.subscription : null),
    updateSubscription: async (_id, patch) => { Object.assign(state.subscription, patch); },
    ensureRenewalForCharge: async ({ idempotencyKey }) => {
      const existing = state.renewals.get(idempotencyKey);
      if (existing) return { renewalId: existing, alreadyExisted: true };
      const renewalId = `renewal-${state.renewals.size + 1}`;
      state.renewals.set(idempotencyKey, renewalId);
      return { renewalId, alreadyExisted: false };
    },
    // Simula finalizePaidRenewal: claim atômico, segunda vez não renova.
    finalizePaidRenewal: async (renewalId) => {
      state.finalizeCalls.push(renewalId);
      if (state.claimedRenewals.has(renewalId)) return { claimed: false, reason: "already processed" };
      state.claimedRenewals.add(renewalId);
      return { claimed: true };
    },
    notifyChargeRejected: async () => { state.rejectedNotices += 1; },
  };
  return { deps, state };
}

describe("planos e payload", () => {
  test("preços oficiais por telas com taxa do cartão", () => {
    expect(planForScreens(1)?.price_cents).toBe(3000);
    expect(planForScreens(2)?.price_cents).toBe(5000);
    expect(planForScreens(3)?.price_cents).toBe(6000);
    expect(planForScreens(4)).toBeNull();
    expect(applyCardFee(3000)).toBe(3158);
  });

  test("payload preapproval mensal pending sem cartão", () => {
    const payload = buildPreapprovalPayload({
      externalReference: sub.id, payerEmail: "Cliente@Example.com", screens: 2,
      amountCents: applyCardFee(5000), backUrl: "https://portalajp.com.br/portal/painel",
      startDate: "2027-01-10T08:00:00.000-03:00",
    });
    expect(payload.status).toBe("pending");
    expect(payload.payer_email).toBe("cliente@example.com");
    expect(payload.auto_recurring.frequency).toBe(1);
    expect(payload.auto_recurring.frequency_type).toBe("months");
    expect(payload.auto_recurring.currency_id).toBe("BRL");
    expect(JSON.stringify(payload)).not.toContain("card");
  });

  test("primeira cobrança no vencimento futuro; vencido cobra já", () => {
    expect(subscriptionStartDate("2027-01-10", "2026-12-23")).toBe("2027-01-10T08:00:00.000-03:00");
    expect(subscriptionStartDate("2026-12-20", "2026-12-23")).toBeNull();
    expect(subscriptionStartDate("2026-12-23", "2026-12-23")).toBeNull();
    expect(subscriptionStartDate(null, "2026-12-23")).toBeNull();
  });

  test("classifica tópicos do webhook", () => {
    expect(classifyWebhookTopic({ type: "subscription_authorized_payment" })).toBe("subscription_authorized_payment");
    expect(classifyWebhookTopic({ type: "subscription_preapproval" })).toBe("subscription_preapproval");
    expect(classifyWebhookTopic({ type: "payment" })).toBe("payment");
    expect(classifyWebhookTopic({ type: "merchant_order" })).toBe("other");
  });
});

describe("cobrança recorrente", () => {
  test("aprovada renova uma vez; webhook duplicado não renova de novo", async () => {
    const { deps, state } = makeDeps();
    const event = {
      authorizedPaymentId: "auth-1", preapprovalId: "pre-1",
      paymentId: 999, paymentStatus: "approved", amountCents: sub.amount_cents,
    };
    const first = await processSubscriptionCharge(deps, event);
    const second = await processSubscriptionCharge(deps, event);
    expect(first).toEqual({ ok: true, outcome: "renewed" });
    expect(second).toEqual({ ok: true, outcome: "already_processed" });
    expect(state.renewals.size).toBe(1);
    expect(state.claimedRenewals.size).toBe(1);
    expect(state.subscription.last_charge_status).toBe("approved");
    expect(state.subscription.failure_count).toBe(0);
  });

  test("recusada registra, avisa e não cancela a assinatura", async () => {
    const { deps, state } = makeDeps();
    const res = await processSubscriptionCharge(deps, {
      authorizedPaymentId: "auth-2", preapprovalId: "pre-1",
      paymentId: 1000, paymentStatus: "rejected", statusDetail: "cc_rejected_insufficient_amount",
    });
    expect(res).toEqual({ ok: true, outcome: "rejected_recorded" });
    expect(state.subscription.status).toBe("authorized");
    expect(state.subscription.failure_count).toBe(1);
    expect(state.rejectedNotices).toBe(1);
    expect(state.renewals.size).toBe(0);
  });

  test("assinatura desconhecida não processa", async () => {
    const { deps } = makeDeps();
    const res = await processSubscriptionCharge(deps, {
      authorizedPaymentId: "auth-3", preapprovalId: "pre-x", paymentStatus: "approved",
    });
    expect(res.ok).toBe(false);
  });

  test("cancelamento da assinatura atualiza status", async () => {
    const { deps, state } = makeDeps();
    const res = await processPreapprovalStatus(deps, { id: "pre-1", status: "cancelled" });
    expect(res).toEqual({ ok: true, status: "cancelled" });
    expect(state.subscription.status).toBe("cancelled");
  });

  test("autorização da assinatura atualiza status e próxima cobrança", async () => {
    const { deps, state } = makeDeps();
    state.subscription.status = "pending";
    const res = await processPreapprovalStatus(deps, {
      id: "pre-1", status: "authorized", next_payment_date: "2027-01-10T08:00:00.000-03:00",
    });
    expect(res.status).toBe("authorized");
    expect(state.subscription.next_payment_date).toContain("2027-01-10");
  });
});
