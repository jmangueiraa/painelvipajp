import { describe, expect, test } from "bun:test";
import { matchRboysClient, priceCentsForScreens, safePasswordEqual } from "../src/lib/rboys-login";

const clients = [
  { username: "ADM_CASA", password: "segredo1", type: "IPTV", connections: 1 },
  { username: "rb0001", password: "outra", type: "IPTV", connections: 2 },
] as any[];

describe("login RBOYS no portal do cliente", () => {
  test("login e senha corretos do RBOYS entram (case-insensitive no usuário)", () => {
    expect(matchRboysClient(clients, "adm_casa", "segredo1")?.username).toBe("ADM_CASA");
  });
  test("senha errada não entra", () => {
    expect(matchRboysClient(clients, "ADM_CASA", "errada")).toBeNull();
  });
  test("usuário inexistente não entra", () => {
    expect(matchRboysClient(clients, "ninguem", "segredo1")).toBeNull();
  });
  test("sem senha no servidor não entra", () => {
    expect(safePasswordEqual("x", undefined)).toBe(false);
    expect(safePasswordEqual("x", "")).toBe(false);
  });
  test("preço por telas segue a oferta oficial", () => {
    expect(priceCentsForScreens(1)).toBe(3000);
    expect(priceCentsForScreens(2)).toBe(5000);
    expect(priceCentsForScreens(3)).toBe(6000);
  });
});
