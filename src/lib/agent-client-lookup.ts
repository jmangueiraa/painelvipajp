/**
 * Identificação de cliente pelo número de WhatsApp para o agente (Dify).
 * Helpers puros: normalização/matching de telefone e montagem da resposta
 * mínima. Nunca incluir senha nem telefone completo na resposta.
 */
import { normalizeBrazilPhoneForWhatsApp } from "./reactivation";

export type AgentLookupClientRow = {
  name?: string | null;
  phone?: string | null;
  iptv_login?: string | null;
  plan_name?: string | null;
  due_date?: string | null;
  status?: string | null;
  connections?: number | null;
};

/** Extrai o telefone de um remoteJid ("5516997855438@s.whatsapp.net") ou número cru. */
export function phoneFromRemoteJid(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const beforeAt = raw.split("@")[0] ?? "";
  return normalizeBrazilPhoneForWhatsApp(beforeAt);
}

/**
 * Chave de matching tolerante ao nono dígito: DDD + últimos 8 dígitos.
 * "5516997855438" e "551697855438" (sem o 9) geram a mesma chave.
 */
export function phoneMatchKey(phone: string | null | undefined): string | null {
  const normalized = normalizeBrazilPhoneForWhatsApp(phone);
  if (!normalized) return null;
  const national = normalized.slice(2); // DDD + assinante
  return `${national.slice(0, 2)}${national.slice(-8)}`;
}

export function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = phoneMatchKey(a);
  const kb = phoneMatchKey(b);
  return ka !== null && ka === kb;
}

export function firstName(name: string | null | undefined): string | null {
  const clean = String(name ?? "").trim();
  if (!clean) return null;
  // Nomes que são só código de login (ex.: RB0025) não servem para cumprimentar.
  if (/^[a-z]{1,4}\d{3,}$/i.test(clean)) return null;
  const first = clean.split(/\s+/)[0];
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : null;
}

/** Mascara login mantendo reconhecível: RB0025 -> RB**25; ADM_CASA -> AD***ASA */
export function maskLogin(login: string | null | undefined): string | null {
  const clean = String(login ?? "").trim();
  if (!clean) return null;
  if (clean.length <= 4) return `${clean.slice(0, 1)}***`;
  return `${clean.slice(0, 2)}***${clean.slice(-2)}`;
}

export function daysUntil(dueDateISO: string | null | undefined, todayISO: string): number | null {
  const due = String(dueDateISO ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  const ms = Date.parse(`${due}T00:00:00Z`) - Date.parse(`${todayISO}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return Math.round(ms / 86400000);
}

export type AgentLookupAccount = {
  login_masked: string | null;
  plan_name: string | null;
  screens: number | null;
  due_date: string | null;
  status: string;
  days_to_due: number | null;
};

export type AgentLookupResult = {
  is_client: boolean;
  first_name: string | null;
  accounts: AgentLookupAccount[];
  summary: string;
};

function accountStatus(row: AgentLookupClientRow, days: number | null): string {
  const raw = String(row.status ?? "").toLowerCase();
  if (raw === "suspenso" || raw === "cancelado" || raw === "desativado") return raw;
  if (days === null) return raw || "sem_vencimento";
  if (days < 0) return "vencido";
  if (days === 0) return "vence_hoje";
  return "ativo";
}

export function buildAgentLookupResult(
  rows: AgentLookupClientRow[],
  todayISO: string,
): AgentLookupResult {
  if (!rows.length) {
    return {
      is_client: false,
      first_name: null,
      accounts: [],
      summary: "Número não encontrado no cadastro: tratar como novo cliente.",
    };
  }
  const accounts = rows.map((row) => {
    const days = daysUntil(row.due_date, todayISO);
    return {
      login_masked: maskLogin(row.iptv_login),
      plan_name: row.plan_name ?? null,
      screens: typeof row.connections === "number" && row.connections > 0 ? row.connections : null,
      due_date: row.due_date ? String(row.due_date).slice(0, 10) : null,
      status: accountStatus(row, days),
      days_to_due: days,
    };
  });
  const name = rows.map((r) => firstName(r.name)).find(Boolean) ?? null;
  const main = accounts[0];
  const dueTxt =
    main.days_to_due === null
      ? "sem vencimento registrado"
      : main.days_to_due < 0
        ? `vencido há ${Math.abs(main.days_to_due)} dia(s)`
        : main.days_to_due === 0
          ? "vence hoje"
          : `vence em ${main.days_to_due} dia(s)`;
  return {
    is_client: true,
    first_name: name,
    accounts,
    summary: `Cliente já cadastrado${name ? ` (${name})` : ""}: ${accounts.length} conta(s), principal ${main.status}, ${dueTxt}. Não oferecer teste como novo cliente.`,
  };
}

/** Comparação de segredo em tempo constante (sem depender de node:crypto). */
export function secretMatches(provided: string | null | undefined, expected: string | null | undefined): boolean {
  const a = String(provided ?? "");
  const b = String(expected ?? "");
  if (!a || !b) return false;
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
