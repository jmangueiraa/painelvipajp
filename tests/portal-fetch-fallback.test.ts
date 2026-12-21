import { afterEach, describe, expect, test } from "bun:test";
import { portalFetch } from "../src/lib/portal-client";

const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;

function installBrowser() {
  (globalThis as { window: unknown }).window = {
    location: { hostname: "portalajp.com.br", origin: "https://portalajp.com.br" },
    localStorage: {
      getItem: (key: string) => (key === "portal_token" ? "token-de-teste" : null),
      setItem: () => {},
      removeItem: () => {},
    },
  };
}

function jsonResponse(body: unknown, status: number) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  (globalThis as { window: unknown }).window = originalWindow;
  globalThis.fetch = originalFetch;
});

describe("portalFetch same-origin fallback", () => {
  test("retries once on same-origin when remote backend does not know the action", async () => {
    installBrowser();
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      if (calls.length === 1) return jsonResponse({ error: "Ação desconhecida." }, 400);
      return jsonResponse({ ok: true }, 200);
    }) as typeof fetch;

    const result = await portalFetch("/api/public/portal/admin", {
      method: "POST",
      body: JSON.stringify({ action: "send_reactivation_test" }),
    });

    expect(result).toEqual({ ok: true });
    expect(calls.map((c) => c.url)).toEqual([
      "https://painelvipajp.lovable.app/api/public/portal/admin",
      "/api/public/portal/admin",
    ]);
    expect(calls[1].headers.Authorization).toBe("Bearer token-de-teste");
    expect(calls[1].headers["X-Portal-Token"]).toBe("token-de-teste");
  });

  test("does not retry other 4xx errors", async () => {
    installBrowser();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ error: "Telefone inválido." }, 400);
    }) as typeof fetch;

    await expect(
      portalFetch("/api/public/portal/admin", { method: "POST", body: "{}" }),
    ).rejects.toThrow("Telefone inválido.");
    expect(calls).toBe(1);
  });

  test("does not retry legacy WhatsApp send on remote 500", async () => {
    installBrowser();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ error: "Evolution indisponível." }, 500);
    }) as typeof fetch;

    await expect(
      portalFetch("/api/public/portal/admin", {
        method: "POST",
        body: JSON.stringify({ action: "send_client_whatsapp", phone: "1", message: "Oi" }),
      }),
    ).rejects.toThrow("Evolution indisponível.");
    expect(calls).toBe(1);
  });

  test("does not retry auto renewal bulk on remote 500 or network error", async () => {
    installBrowser();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ error: "Erro interno." }, 500);
    }) as typeof fetch;
    await expect(
      portalFetch("/api/public/portal/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_server_auto_renewal_bulk", clients: [], enabled: true }),
      }),
    ).rejects.toThrow("Erro interno.");
    expect(calls).toBe(1);

    calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("network down");
    }) as typeof fetch;
    await expect(
      portalFetch("/api/public/portal/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_server_auto_renewal", username: "rb0001", enabled: false }),
      }),
    ).rejects.toThrow("network down");
    expect(calls).toBe(1);
  });

  test("retries auto renewal once on unknown action (guaranteed not executed)", async () => {
    installBrowser();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ error: "Ação desconhecida." }, 400);
      return jsonResponse({ ok: true, updated: 176 }, 200);
    }) as typeof fetch;
    const result = await portalFetch("/api/public/portal/admin", {
      method: "POST",
      body: JSON.stringify({ action: "set_server_auto_renewal_bulk", clients: [], enabled: true }),
    });
    expect(result).toEqual({ ok: true, updated: 176 });
    expect(calls).toBe(2);
  });

  test("surfaces the same-origin error when the retry also fails", async () => {
    installBrowser();
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ error: "Ação desconhecida." }, 400);
      return jsonResponse({ error: "Evolution desconectada." }, 400);
    }) as typeof fetch;

    await expect(
      portalFetch("/api/public/portal/admin", { method: "POST", body: "{}" }),
    ).rejects.toThrow("Evolution desconectada.");
    expect(calls).toBe(2);
  });
});
