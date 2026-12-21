import { describe, expect, test } from "bun:test";
import { shouldAutoRenew } from "../src/lib/auto-renewal";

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
  test("pontos inválidos não renova", () => {
    expect(shouldAutoRenew({ globalEnabled: true, clientEnabled: true, points: 0 })).toBe(false);
  });
});
