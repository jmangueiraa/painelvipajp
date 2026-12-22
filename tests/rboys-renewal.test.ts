import { test, expect } from "bun:test";
import { pickServerPlan, extendOnServerOnce, type ServerExtendStore } from "../src/lib/rboys-renewal";
import type { NormalizedServerPlan } from "../src/lib/iptv-server-api";

const plan = (p: Partial<NormalizedServerPlan>): NormalizedServerPlan =>
  ({ id: 1, name: "Plano", type: "IPTV", is_trial: false, ...p });

test("escolhe plano do servidor pela duração paga e telas do cliente", () => {
  const plans = [
    plan({ id: 1, name: "Mensal 1 tela", duration_days: 30, screens: 1 }),
    plan({ id: 2, name: "Mensal 2 telas", duration_days: 30, screens: 2 }),
    plan({ id: 3, name: "Trimestral 1 tela", screens: 1 }),
    plan({ id: 4, name: "Teste 30 dias", duration_days: 30, screens: 1, is_trial: true }),
  ];
  expect(pickServerPlan(plans, 30, 1)?.id).toBe(1);
  expect(pickServerPlan(plans, 30, 2)?.id).toBe(2);
  expect(pickServerPlan(plans, 90, 1)?.id).toBe(3);
  expect(pickServerPlan(plans, 30, 3)).toBeNull(); // ambíguo: não chuta
  expect(pickServerPlan(plans, 180, 1)).toBeNull(); // sem duração igual
  expect(pickServerPlan([plan({ id: 5, name: "90 dias", screens: 1 })], 90, 1)?.id).toBe(5);
});

function fakeStore() {
  let status: string | null = null;
  const store: ServerExtendStore = {
    async claim() {
      if (status === "done" || status === "processing") return false;
      status = "processing"; return true;
    },
    async markDone() { status = "done"; },
    async markFailed() { status = "failed"; },
  };
  return { store, get status() { return status; } };
}

test("Auto ON estende 1x; repetição não duplica", async () => {
  const fake = fakeStore();
  let calls = 0;
  const extend = async () => { calls++; return { planId: 7 }; };
  const first = await extendOnServerOnce({ allowed: true, store: fake.store, extend });
  expect(first.status).toBe("done"); expect(calls).toBe(1);
  const repeat = await extendOnServerOnce({ allowed: true, store: fake.store, extend });
  expect(repeat.status).toBe("skipped"); expect(calls).toBe(1);
});

test("Auto OFF não chama a API do servidor", async () => {
  const fake = fakeStore();
  let calls = 0;
  const outcome = await extendOnServerOnce({
    allowed: false, store: fake.store,
    extend: async () => { calls++; return {}; },
  });
  expect(outcome.status).toBe("skipped"); expect(calls).toBe(0);
});

test("falha não marca como estendido e retry seguro funciona", async () => {
  const fake = fakeStore();
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1) throw new Error("HTTP 500 do provedor");
    return { planId: 7 };
  };
  const failed = await extendOnServerOnce({ allowed: true, store: fake.store, extend: flaky });
  expect(failed.status).toBe("failed");
  expect(fake.status).toBe("failed");
  const retry = await extendOnServerOnce({ allowed: true, store: fake.store, extend: flaky });
  expect(retry.status).toBe("done"); expect(calls).toBe(2);
  const repeat = await extendOnServerOnce({ allowed: true, store: fake.store, extend: flaky });
  expect(repeat.status).toBe("skipped"); expect(calls).toBe(2);
});
