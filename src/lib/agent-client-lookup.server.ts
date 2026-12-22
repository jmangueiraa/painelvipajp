/**
 * Handler server-side da identificação de cliente pelo WhatsApp (agente Dify).
 * Autenticação por segredo em header (AGENT_LOOKUP_SECRET); sem segredo
 * configurado o endpoint fica fechado. Resposta mínima, sem senha/telefone.
 */
import {
  buildAgentLookupResult,
  phoneFromRemoteJid,
  phoneMatchKey,
  secretMatches,
  type AgentLookupClientRow,
  type AgentLookupResult,
} from "./agent-client-lookup";

export type AgentLookupDeps = {
  secret: string | undefined;
  todayISO: () => string;
  findLocalClients: (matchKey: string) => Promise<AgentLookupClientRow[]>;
  findServerClients?: (matchKey: string) => Promise<AgentLookupClientRow[]>;
};

export type AgentLookupResponse = { status: number; body: Record<string, unknown> };

// Rate limit básico em memória (por instância): 30 req/min por IP.
const hits = new Map<string, { count: number; resetAt: number }>();
export function rateLimited(ip: string, now = Date.now(), limit = 30): boolean {
  const entry = hits.get(ip);
  if (!entry || entry.resetAt <= now) {
    hits.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

export async function handleAgentClientLookup(
  input: { secretHeader: string | null; phone: string | null; remoteJid: string | null; ip: string },
  deps: AgentLookupDeps,
): Promise<AgentLookupResponse> {
  if (!deps.secret) {
    return { status: 503, body: { error: "Consulta não configurada." } };
  }
  if (!secretMatches(input.secretHeader, deps.secret)) {
    return { status: 401, body: { error: "Não autorizado." } };
  }
  if (rateLimited(input.ip)) {
    return { status: 429, body: { error: "Muitas consultas. Aguarde um minuto." } };
  }
  const phone = phoneFromRemoteJid(input.remoteJid) ?? phoneFromRemoteJid(input.phone);
  const matchKey = phoneMatchKey(phone);
  if (!phone || !matchKey) {
    return { status: 400, body: { error: "Informe remoteJid ou telefone brasileiro válido." } };
  }

  let rows = await deps.findLocalClients(matchKey);
  if (!rows.length && deps.findServerClients) {
    try {
      rows = await deps.findServerClients(matchKey);
    } catch {
      rows = [];
    }
  }
  const result: AgentLookupResult = buildAgentLookupResult(rows, deps.todayISO());
  return { status: 200, body: { ...result } };
}

/** Dependências reais (Supabase local + fallback RBOYS), owner-scoped. */
export async function realAgentLookupDeps(): Promise<AgentLookupDeps> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { resolveAdminOwnerId, todayIsoSP } = await import("./portal-admin.server");
  const ownerId = await resolveAdminOwnerId();

  return {
    secret: process.env.AGENT_LOOKUP_SECRET,
    todayISO: todayIsoSP,
    findLocalClients: async (matchKey) => {
      const { data, error } = await supabaseAdmin
        .from("clients")
        .select("name,phone,iptv_login,plan_id,due_date,status")
        .eq("user_id", ownerId)
        .not("phone", "is", null)
        .limit(1000);
      if (error || !data) return [];
      const matched = (data as Array<Record<string, unknown>>).filter(
        (c) => phoneMatchKey(String(c.phone ?? "")) === matchKey,
      );
      if (!matched.length) return [];
      const planIds = [...new Set(matched.map((c) => c.plan_id).filter(Boolean))] as string[];
      const planMap = new Map<string, string>();
      if (planIds.length) {
        const { data: plans } = await supabaseAdmin
          .from("plans")
          .select("id,name")
          .in("id", planIds);
        for (const p of (plans ?? []) as Array<{ id: string; name: string }>) {
          planMap.set(p.id, p.name);
        }
      }
      return matched.map((c) => ({
        name: (c.name as string) ?? null,
        phone: (c.phone as string) ?? null,
        iptv_login: (c.iptv_login as string) ?? null,
        plan_name: c.plan_id ? (planMap.get(c.plan_id as string) ?? null) : null,
        due_date: (c.due_date as string) ?? null,
        status: (c.status as string) ?? null,
      }));
    },
    findServerClients: async (matchKey) => {
      const { fetchServerClients } = await import("./iptv-server-api.server");
      const { clients } = await fetchServerClients(ownerId);
      return clients
        .filter((c) => c.phone && phoneMatchKey(c.phone) === matchKey)
        .map((c) => ({
          name: c.name ?? null,
          phone: c.phone ?? null,
          iptv_login: c.username,
          plan_name: null,
          due_date: c.due_date_str,
          status: c.is_expired ? "vencido" : "ativo",
          connections: c.connections,
        }));
    },
  };
}
