import { describe, expect, test } from "bun:test";
import {
  buildAgentLookupResult,
  maskLogin,
  phoneFromRemoteJid,
  phoneMatchKey,
  phonesMatch,
  secretMatches,
} from "../src/lib/agent-client-lookup";
import { handleAgentClientLookup, type AgentLookupDeps } from "../src/lib/agent-client-lookup.server";

describe("agent client lookup helpers", () => {
  test("extracts phone from remoteJid and raw numbers", () => {
    expect(phoneFromRemoteJid("5516997855438@s.whatsapp.net")).toBe("5516997855438");
    expect(phoneFromRemoteJid("16997855438")).toBe("5516997855438");
    expect(phoneFromRemoteJid("(16) 99785-5438")).toBe("5516997855438");
    expect(phoneFromRemoteJid("123@s.whatsapp.net")).toBeNull();
    expect(phoneFromRemoteJid("")).toBeNull();
  });

  test("matches with and without ninth digit and DDI", () => {
    expect(phonesMatch("5516997855438", "(16) 99785-5438")).toBe(true);
    // Cadastro antigo sem o nono dígito casa com o WhatsApp atual.
    expect(phonesMatch("5516997855438", "(16) 9785-5438")).toBe(true);
    expect(phonesMatch("5516997855438", "5516987654321")).toBe(false);
    expect(phoneMatchKey("123")).toBeNull();
  });

  test("masks login and never exposes password/phone in result", () => {
    expect(maskLogin("RB0025")).toBe("RB***25");
    const result = buildAgentLookupResult(
      [
        {
          name: "Maria Silva",
          phone: "16997855438",
          iptv_login: "RB0025",
          plan_name: "MENSAL 1 TELA",
          due_date: "2026-12-25",
          status: "ativo",
        },
      ],
      "2026-12-22",
    );
    expect(result.is_client).toBe(true);
    expect(result.first_name).toBe("Maria");
    expect(result.accounts[0]).toEqual({
      login_masked: "RB***25",
      plan_name: "MENSAL 1 TELA",
      screens: null,
      due_date: "2026-12-25",
      status: "ativo",
      days_to_due: 3,
    });
    expect(JSON.stringify(result)).not.toContain("99785");
    expect(JSON.stringify(result)).not.toContain("RB0025");
  });

  test("expired and unknown clients", () => {
    const expired = buildAgentLookupResult(
      [{ name: "RB0025", iptv_login: "RB0025", due_date: "2026-12-20", status: "ativo" }],
      "2026-12-22",
    );
    expect(expired.accounts[0].status).toBe("vencido");
    expect(expired.accounts[0].days_to_due).toBe(-2);
    expect(expired.first_name).toBeNull();
    const unknown = buildAgentLookupResult([], "2026-12-22");
    expect(unknown.is_client).toBe(false);
    expect(unknown.accounts).toEqual([]);
  });

  test("secret comparison", () => {
    expect(secretMatches("abc123", "abc123")).toBe(true);
    expect(secretMatches("abc124", "abc123")).toBe(false);
    expect(secretMatches("", "abc123")).toBe(false);
    expect(secretMatches("abc123", undefined)).toBe(false);
  });
});

function deps(overrides: Partial<AgentLookupDeps> = {}): AgentLookupDeps {
  return {
    secret: "segredo-teste",
    todayISO: () => "2026-12-22",
    findLocalClients: async () => [],
    ...overrides,
  };
}

describe("agent client lookup handler", () => {
  test("closed without configured secret and rejects wrong secret", async () => {
    const closed = await handleAgentClientLookup(
      { secretHeader: "x", phone: "16997855438", remoteJid: null, ip: "1.1.1.1" },
      deps({ secret: undefined }),
    );
    expect(closed.status).toBe(503);
    const wrong = await handleAgentClientLookup(
      { secretHeader: "errado", phone: "16997855438", remoteJid: null, ip: "1.1.1.2" },
      deps(),
    );
    expect(wrong.status).toBe(401);
  });

  test("finds client by remoteJid, falls back to server, and reports unknown", async () => {
    const found = await handleAgentClientLookup(
      {
        secretHeader: "segredo-teste",
        phone: null,
        remoteJid: "5516997855438@s.whatsapp.net",
        ip: "1.1.1.3",
      },
      deps({
        findLocalClients: async (key) => {
          expect(key).toBe(phoneMatchKey("16997855438"));
          return [{ name: "Augusto", iptv_login: "ADM_CASA", due_date: "2027-01-22", status: "ativo" }];
        },
      }),
    );
    expect(found.status).toBe(200);
    expect(found.body.is_client).toBe(true);

    const viaServer = await handleAgentClientLookup(
      { secretHeader: "segredo-teste", phone: "16997855438", remoteJid: null, ip: "1.1.1.4" },
      deps({
        findServerClients: async () => [
          { iptv_login: "RB0100", due_date: "2026-12-22", status: "ativo", connections: 2 },
        ],
      }),
    );
    expect(viaServer.body.is_client).toBe(true);
    expect((viaServer.body.accounts as Array<{ status: string }>)[0].status).toBe("vence_hoje");

    const unknown = await handleAgentClientLookup(
      { secretHeader: "segredo-teste", phone: "16987654321", remoteJid: null, ip: "1.1.1.5" },
      deps(),
    );
    expect(unknown.body.is_client).toBe(false);

    const invalid = await handleAgentClientLookup(
      { secretHeader: "segredo-teste", phone: "123", remoteJid: null, ip: "1.1.1.6" },
      deps(),
    );
    expect(invalid.status).toBe(400);
  });
});
