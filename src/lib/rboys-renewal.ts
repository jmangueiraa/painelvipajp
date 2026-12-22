// Renovação no servidor RBOYS após pagamento confirmado no portal.
// A API do provedor estende por plano: POST /{iptv|p2p}/clients/{id}/extend
// com { plan_id } (mesma ação manual "Renovar no Servidor"). Não há
// parâmetro de dias: o período vem do plano escolhido no servidor.

import type { NormalizedServerPlan } from "./iptv-server-api";

/** Duração do plano em dias: campo da API ou inferida do nome. */
export function serverPlanDurationDays(plan: NormalizedServerPlan): number | null {
  const direct = Number(plan.duration_days);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const name = String(plan.name ?? "").toLowerCase();
  const days = name.match(/(\d+)\s*dias?/);
  if (days) return Number(days[1]);
  const months = name.match(/(\d+)\s*(?:mes|mês|meses)/);
  if (months) return Number(months[1]) * 30;
  if (/trimestr/.test(name)) return 90;
  if (/semestr/.test(name)) return 180;
  if (/anual|ano/.test(name)) return 365;
  if (/mensal|mês|mes\b/.test(name)) return 30;
  return null;
}

/** Telas do plano: campo da API ou inferidas do nome ("2 telas"). */
export function serverPlanScreens(plan: NormalizedServerPlan): number | null {
  const name = String(plan.name ?? "").toLowerCase();
  const fromName = name.match(/(\d+)\s*(?:telas?|conex)/);
  if (fromName) return Number(fromName[1]);
  const direct = Number(plan.screens);
  return Number.isFinite(direct) && direct > 0 ? Math.round(direct) : null;
}

/**
 * Escolhe o plano do servidor equivalente ao período pago.
 * Sem plano de mesma duração, retorna null (não chuta plano errado,
 * que gastaria créditos/período diferentes do pago).
 * Entre planos da mesma duração, exige o de telas igual às do cliente;
 * se só houver um candidato, usa ele.
 */
export function pickServerPlan(
  plans: NormalizedServerPlan[],
  days: number,
  screens?: number | null,
): NormalizedServerPlan | null {
  const candidates = (plans ?? []).filter(
    (p) => p && p.id !== undefined && p.id !== null && !p.is_trial && serverPlanDurationDays(p) === days,
  );
  if (!candidates.length) return null;
  if (screens && screens > 0) {
    const exact = candidates.filter((p) => serverPlanScreens(p) === screens);
    if (exact.length) return exact[0];
    if (candidates.length > 1) return null;
  }
  return candidates[0];
}

export type ServerExtendOutcome =
  | { status: "done"; planId?: string | number }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

export interface ServerExtendStore {
  /** Reserva atômica da extensão; false = já feita/em andamento. */
  claim(): Promise<boolean>;
  markDone(planId?: string | number): Promise<void>;
  markFailed(error: string): Promise<void>;
}

/**
 * Executa a extensão no servidor uma única vez por fatura.
 * - Auto OFF: não chama a API.
 * - Repetição (webhook + polling): claim falha e nada é estendido de novo.
 * - Falha da API: marca failed (não done), permitindo retry seguro depois.
 */
export async function extendOnServerOnce(input: {
  allowed: boolean;
  store: ServerExtendStore;
  extend: () => Promise<{ planId?: string | number }>;
}): Promise<ServerExtendOutcome> {
  if (!input.allowed) return { status: "skipped", reason: "auto-renewal off" };
  let claimed = false;
  try {
    claimed = await input.store.claim();
  } catch {
    // Sem a flag (migração pendente), quem chama já garantiu claim único
    // do pagamento; segue uma vez e as marcações degradam em silêncio.
    claimed = true;
  }
  if (!claimed) return { status: "skipped", reason: "already extended or in progress" };
  try {
    const result = await input.extend();
    await input.store.markDone(result.planId).catch(() => {});
    return { status: "done", planId: result.planId };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await input.store.markFailed(error).catch(() => {});
    return { status: "failed", error };
  }
}
