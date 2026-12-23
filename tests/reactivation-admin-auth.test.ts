import { describe, expect, test } from "bun:test";
import {
  REMOTE_VALIDATED_ACTIONS,
  verifyAdminTokenViaLovable,
} from "../src/lib/portal-admin-remote.server";

function recordingFetch(status: number) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(status === 200 ? "{}" : null, { status });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("verifyAdminTokenViaLovable", () => {
  test("confirma token de admin no backend Lovable com os headers da sessao", async () => {
    const { calls, fetchImpl } = recordingFetch(200);
    const ok = await verifyAdminTokenViaLovable("adm.payload.sig-a", {
      requestHost: "portalajp.com.br",
      fetchImpl,
    });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://painelvipajp.lovable.app/api/public/portal/admin");
    expect(calls[0].init.method).toBe("GET");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer adm.payload.sig-a");
    expect(headers["X-Portal-Token"]).toBe("adm.payload.sig-a");
  });

  test("rejeita quando o Lovable responde 401", async () => {
    const { fetchImpl } = recordingFetch(401);
    expect(
      await verifyAdminTokenViaLovable("adm.payload.sig-b", {
        requestHost: "portalajp.com.br",
        fetchImpl,
      }),
    ).toBe(false);
  });

  test("rejeita em erro de rede/timeout sem lancar", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    expect(
      await verifyAdminTokenViaLovable("adm.payload.sig-c", {
        requestHost: "portalajp.com.br",
        fetchImpl,
      }),
    ).toBe(false);
  });

  test("nao chama o Lovable para token fora do formato de admin", async () => {
    const { calls, fetchImpl } = recordingFetch(200);
    expect(
      await verifyAdminTokenViaLovable("token-de-cliente", {
        requestHost: "portalajp.com.br",
        fetchImpl,
      }),
    ).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("nao entra em loop quando ja esta no host do Lovable", async () => {
    const { calls, fetchImpl } = recordingFetch(200);
    expect(
      await verifyAdminTokenViaLovable("adm.payload.sig-d", {
        requestHost: "painelvipajp.lovable.app",
        fetchImpl,
      }),
    ).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("cacheia a confirmacao por hash do token", async () => {
    const { calls, fetchImpl } = recordingFetch(200);
    const now = Date.now();
    await verifyAdminTokenViaLovable("adm.payload.sig-e", {
      requestHost: "portalajp.com.br",
      fetchImpl,
      now,
    });
    const ok = await verifyAdminTokenViaLovable("adm.payload.sig-e", {
      requestHost: "portalajp.com.br",
      fetchImpl,
      now: now + 60_000,
    });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("somente as acoes novas listadas usam validacao remota", () => {
    expect([...REMOTE_VALIDATED_ACTIONS].sort()).toEqual([
      "send_reactivation_client",
      "send_reactivation_test",
      "set_server_auto_renewal",
      "set_server_auto_renewal_bulk",
      "sync_due_dates_rboys",
    ]);
  });
});
