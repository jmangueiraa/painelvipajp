import { describe, expect, test } from "bun:test";
import { normalizeServerLogin, serverAutoRenewalKey, shouldAutoRenew } from "../src/lib/auto-renewal";

describe("shouldAutoRenew", () => {
  test("global on + cliente on renova", () => {
    expect(shouldAutoRenew({ globalEnabled: true, clientEnabled: true })).toBe(true);
  });
  test("global on + cliente off não renova", () => {
    expect(shouldAutoRenew({ globalEnabled: true, clientEnabled: false })).toBe(false);
  });
  test("global off + cliente on não renova", () => {
    expect(shouldAutoRenew({ globalEnabled: false, clientEnabled: true })).toBe(false);
  });
  test("global off + cliente off não renova", () => {
    expect(shouldAutoRenew({ globalEnabled: false, clientEnabled: false })).toBe(false);
  });
  test("ausente (pré-migração) mantém comportamento atual", () => {
    expect(shouldAutoRenew({})).toBe(true);
    expect(shouldAutoRenew({ globalEnabled: null, clientEnabled: undefined })).toBe(true);
  });
  test("login RBOYS OFF não renova mesmo com global e cliente local ON", () => {
    expect(shouldAutoRenew({ globalEnabled: true, clientEnabled: true, serverEnabled: false })).toBe(false);
    expect(shouldAutoRenew({ globalEnabled: true, serverEnabled: true })).toBe(true);
  });
  test("chave por login normaliza caixa e espaços", () => {
    expect(normalizeServerLogin(" RB0170 ")).toBe("rb0170");
    expect(serverAutoRenewalKey("IPTV", " RB0170 ")).toBe("iptv:rb0170");
  });
  test("pontos inválidos não renova", () => {
    expect(shouldAutoRenew({ globalEnabled: true, clientEnabled: true, points: 0 })).toBe(false);
  });
});
