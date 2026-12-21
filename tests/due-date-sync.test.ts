import { describe, expect, test } from "bun:test";
import { planDueDateSync } from "../src/lib/due-date-sync";

describe("planDueDateSync", () => {
  test("divergente atualiza para a data do RBOYS", () => {
    const r = planDueDateSync(
      [{ id: "1", iptv_login: "RB0050", due_date: "2026-12-05" }],
      [{ username: "rb0050", due_date_str: "2026-12-10" }],
    );
    expect(r.updates).toEqual([{ id: "1", login: "rb0050", from: "2026-12-05", to: "2026-12-10" }]);
  });
  test("igual não mexe", () => {
    const r = planDueDateSync(
      [{ id: "1", iptv_login: "rb0050", due_date: "2026-12-10" }],
      [{ username: "rb0050", due_date_str: "2026-12-10" }],
    );
    expect(r.updates).toHaveLength(0); expect(r.unchanged).toBe(1);
  });
  test("servidor sem data/vazio não sobrescreve", () => {
    const r = planDueDateSync(
      [{ id: "1", iptv_login: "rb0050", due_date: "2026-12-05" }],
      [{ username: "rb0050", due_date_str: null }],
    );
    expect(r.updates).toHaveLength(0); expect(r.noServerDate).toBe(1);
    expect(planDueDateSync([{ id: "1", iptv_login: "rb0050", due_date: "2026-12-05" }], []).updates).toHaveLength(0);
  });
  test("sem vínculo ignora, não cria", () => {
    const r = planDueDateSync(
      [{ id: "1", iptv_login: "outro", due_date: "2026-12-05" }, { id: "2", iptv_login: null, due_date: "2026-12-05" }],
      [{ username: "rb0050", due_date_str: "2026-12-10" }],
    );
    expect(r.updates).toHaveLength(0); expect(r.unlinked).toBe(2);
  });
});
