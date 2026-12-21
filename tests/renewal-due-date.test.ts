import { describe, expect, test } from "bun:test";
import { calculateRenewalDueDate } from "../src/lib/format";

describe("renovação em dias corridos (sem data fixa)", () => {
  test("vencido dia 20, renovou dia 22, plano 30 dias -> 22 + 30", () => {
    expect(calculateRenewalDueDate("2026-12-20", 30, "2026-12-22")).toBe("2027-01-21");
  });

  test("ativo renova antes do vencimento não perde dias", () => {
    // vence 20/01, pagou 15/01: base é 20/01, +30 dias corridos
    expect(calculateRenewalDueDate("2027-01-20", 30, "2027-01-15")).toBe("2027-02-19");
  });

  test("plano diferente de 30 usa os dias do plano", () => {
    expect(calculateRenewalDueDate("2026-12-20", 90, "2026-12-22")).toBe("2027-03-22");
    expect(calculateRenewalDueDate("2026-12-20", 7, "2026-12-22")).toBe("2026-12-29");
  });

  test("sem vencimento anterior conta da data da renovação", () => {
    expect(calculateRenewalDueDate(null, 30, "2026-12-22")).toBe("2027-01-21");
  });
});
