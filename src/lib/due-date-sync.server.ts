// Server-only: sincroniza due_date local a partir do RBOYS (fonte oficial).
// Proteções: leitura do servidor que falha/vem vazia não sobrescreve nada;
// só atualiza cadastro existente do dono vinculado por login; idempotente.
import { planDueDateSync } from "@/lib/due-date-sync";

export type DueSyncResult = {
  ok: boolean; updated: number; unchanged: number; unlinked: number;
  no_server_date: number; errors: number; server_total: number; skipped?: string;
};

const cache = new Map<string, { at: number; clients: { username: string; due_date_str: string | null }[] }>();
const CACHE_MS = 5 * 60 * 1000;

async function serverClients(ownerId: string, force: boolean) {
  const hit = cache.get(ownerId);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.clients;
  const { fetchServerClients } = await import("@/lib/iptv-server-api.server");
  const data = await fetchServerClients(ownerId);
  const clients = data.clients.map((c) => ({ username: c.username, due_date_str: c.due_date_str }));
  cache.set(ownerId, { at: Date.now(), clients });
  return clients;
}

export async function syncDueDatesFromServer(ownerId: string, opts: { force?: boolean; onlyLogin?: string } = {}): Promise<DueSyncResult> {
  const empty: DueSyncResult = { ok: true, updated: 0, unchanged: 0, unlinked: 0, no_server_date: 0, errors: 0, server_total: 0 };
  if (!ownerId) return { ...empty, ok: false, skipped: "owner ausente" };
  let server;
  try {
    server = await serverClients(ownerId, Boolean(opts.force));
  } catch {
    return { ...empty, ok: false, skipped: "servidor indisponível" };
  }
  if (!server.length) return { ...empty, ok: false, skipped: "servidor vazio" };

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { computeStatusSP } = await import("@/lib/portal-admin.server");
  let query = supabaseAdmin.from("clients").select("id,iptv_login,due_date,status").eq("user_id", ownerId);
  if (opts.onlyLogin) query = query.ilike("iptv_login", opts.onlyLogin.trim());
  const { data: local, error } = await query;
  if (error || !local) return { ...empty, ok: false, skipped: "leitura local falhou", server_total: server.length };

  const plan = planDueDateSync(local as any[], server);
  let updated = 0, errors = 0;
  for (const u of plan.updates) {
    const row = (local as any[]).find((c) => c.id === u.id);
    const status = row?.status === "suspenso" || row?.status === "cancelado" ? row.status : computeStatusSP(u.to, "ativo");
    const { error: updErr } = await supabaseAdmin.from("clients")
      .update({ due_date: u.to, status }).eq("id", u.id).eq("user_id", ownerId);
    if (updErr) errors++; else updated++;
  }
  return { ok: errors === 0, updated, unchanged: plan.unchanged, unlinked: plan.unlinked, no_server_date: plan.noServerDate, errors, server_total: plan.serverTotal };
}
