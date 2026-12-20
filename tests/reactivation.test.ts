import { describe, expect, test } from "bun:test";
import {
  REACTIVATION_WHATSAPP_ACTION,
  buildReactivationClientPayload,
  buildReactivationWhatsAppPayload,
  clampReactivationIntervalSeconds,
  hasDoNotContactNote,
  isReactivationCandidate,
  maskPhone,
  normalizeBrazilPhoneForWhatsApp,
  renderReactivationMessage,
} from "../src/lib/reactivation";

describe("reactivation helpers", () => {
  test("normalizes Brazilian phones and rejects implausible numbers", () => {
    expect(normalizeBrazilPhoneForWhatsApp("16997855438")).toBe("5516997855438");
    expect(normalizeBrazilPhoneForWhatsApp("(16) 99785-5438")).toBe("5516997855438");
    expect(normalizeBrazilPhoneForWhatsApp("+55 16 99785-5438")).toBe("5516997855438");
    // Número antigo sem nono dígito, comum na base local.
    expect(normalizeBrazilPhoneForWhatsApp("(61) 8164-0022")).toBe("556181640022");
    expect(normalizeBrazilPhoneForWhatsApp("123")).toBeNull();
    expect(normalizeBrazilPhoneForWhatsApp("16999999999")).toBeNull();
    expect(normalizeBrazilPhoneForWhatsApp("16897855438")).toBeNull();
    expect(maskPhone("16997855438")).toBe("(16) 99***-5438");
  });

  test("selects only expired local clients with valid phone and no opt-out note", () => {
    const today = "2026-12-19";
    const base = { id: "1", name: "Maria", phone: "16997855438", due_date: "2026-12-01" };
    expect(isReactivationCandidate(base, today)).toBe(true);
    expect(isReactivationCandidate({ ...base, due_date: "2026-12-19" }, today)).toBe(false);
    expect(isReactivationCandidate({ ...base, due_date: "2027-01-01" }, today)).toBe(false);
    expect(isReactivationCandidate({ ...base, status: "suspenso" }, today)).toBe(false);
    expect(isReactivationCandidate({ ...base, phone: "123" }, today)).toBe(false);
    expect(isReactivationCandidate({ ...base, notes: "Não contatar" }, today)).toBe(false);
    expect(hasDoNotContactNote("pediu opt-out")).toBe(true);
    expect(hasDoNotContactNote("cliente antigo")).toBe(false);
  });

  test("renders template variables per client", () => {
    const message = renderReactivationMessage("Oi, {nome}! Plano {plano} venceu {vencimento}.", {
      id: "1",
      name: "Maria Silva",
      plan_name: "MENSAL 1 TELA",
      due_date: "2026-12-01",
    });
    expect(message).toBe("Oi, Maria! Plano MENSAL 1 TELA venceu 01/12/2026.");
    expect(renderReactivationMessage("Oi, {nome}!", { id: "2", name: "RB0025" })).toBe(
      "Oi, tudo bem!",
    );
  });

  test("builds the legacy send_client_whatsapp payload with DDI 55", () => {
    expect(REACTIVATION_WHATSAPP_ACTION).toBe("send_client_whatsapp");
    // Sem DDI a Evolution responde HTTP 400: o payload sempre leva 55.
    expect(buildReactivationWhatsAppPayload(" 16997855438 ", " Oi ")).toEqual({
      phone: "5516997855438",
      message: "Oi",
    });
    expect(buildReactivationWhatsAppPayload("(16) 99785-5438", "Oi").phone).toBe(
      "5516997855438",
    );
    expect(buildReactivationWhatsAppPayload("+55 16 99785-5438", "Oi").phone).toBe(
      "5516997855438",
    );
    expect(() => buildReactivationWhatsAppPayload("123", "Oi")).toThrow();
    expect(
      buildReactivationClientPayload("Oi, {nome}! Plano {plano}.", {
        id: "1",
        name: "Maria Silva",
        phone: "16997855438",
        plan_name: "MENSAL 1 TELA",
      }),
    ).toEqual({ phone: "5516997855438", message: "Oi, Maria! Plano MENSAL 1 TELA." });
  });

  test("clamps the interval between sends to a safe range", () => {
    expect(clampReactivationIntervalSeconds(1)).toBe(8);
    expect(clampReactivationIntervalSeconds(12)).toBe(12);
    expect(clampReactivationIntervalSeconds(120)).toBe(15);
    expect(clampReactivationIntervalSeconds("abc")).toBe(12);
  });
});
