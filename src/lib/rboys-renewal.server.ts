// Server-only: estende o cliente no RBOYS após pagamento confirmado.
// Credenciais do provedor ficam no servidor (callIptvServerApi/runServerClientAction).
import { extendOnServerOnce, pickServerPlan, type ServerExtendOutcome } from "./rboys-renewal";

export interface RboysExtendInput {
  renewalId: string;
  ownerId: string;
  days: number;
  allowed: boolean;
  login?: string | null;
  screens?: number | null;
  serverClientId?: string | null;
  serviceType?: string | null;
  attempts?: number | null;
}

export async function extendClientOnRboys(input: RboysExtendInput): Promise<ServerExtendOutcome & { serverDueDate?: string | null }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const table = () => (supabaseAdmin as any).from("renewal_requests");
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  const store = {
    async claim(): Promise<boolean> {
      const { data, error } = await table()
        .update({
          server_extend_status: "processing",
          server_extend_started_at: new Date().toISOString(),
          server_extend_attempts: (Number(input.attempts) || 0) + 1,
          server_extend_error: null,
        })
        .eq("id", input.renewalId)
        .or(`server_extend_status.is.null,server_extend_status.eq.failed,and(server_extend_status.eq.processing,server_extend_started_at.lt.${staleBefore})`)
        .select("id")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return Boolean(data);
    },
    async markDone(planId?: string | number) {
      await table().update({
        server_extend_status: "done",
        server_extended_at: new Date().toISOString(),
        server_extend_plan_id: planId !== undefined ? String(planId) : null,
        server_extend_error: null,
      }).eq("id", input.renewalId);
    },
    async markFailed(error: string) {
      await table().update({
        server_extend_status: "failed",
        server_extend_error: error.slice(0, 500),
      }).eq("id", input.renewalId);
    },
  };

  let serverDueDate: string | null = null;
  const outcome = await extendOnServerOnce({
    allowed: input.allowed,
    store,
    extend: async () => {
      const login = String(input.login ?? "").trim().toLowerCase();
      let clientId: string | number | null = input.serverClientId || null;
      let serviceType: "iptv" | "p2p" =
        String(input.serviceType ?? "").toLowerCase() === "p2p" ? "p2p" : "iptv";
      let screens = input.screens ?? null;

      const { fetchServerClients } = await import("./iptv-server-api.server");
      const { runServerClientAction } = await import("./server-client-actions.server");

      // Resolve id/tipo/telas pelo login (cadastro local pode não ter id do servidor).
      if (login) {
        const server = await fetchServerClients(input.ownerId);
        const match = server.clients.find((c) => c.username.trim().toLowerCase() === login);
        if (!match) throw new Error(`Cliente ${login} não encontrado no servidor RBOYS para renovar.`);
        clientId = match.id;
        serviceType = String(match.type).toLowerCase() === "p2p" ? "p2p" : "iptv";
        if (!screens) screens = match.connections;
      }
      if (clientId === null || clientId === "") {
        throw new Error("Cliente sem login do servidor RBOYS vinculado; renovação manual necessária.");
      }

      const plansResult = await runServerClientAction(input.ownerId, {
        operation: "plans", service_type: serviceType, client_id: clientId,
      });
      const plans = "plans" in plansResult ? plansResult.plans ?? [] : [];
      const plan = pickServerPlan(plans, input.days, screens);
      if (!plan) {
        throw new Error(`Nenhum plano de ${input.days} dias${screens ? `/${screens} tela(s)` : ""} no servidor RBOYS; renovação manual necessária.`);
      }

      await runServerClientAction(input.ownerId, {
        operation: "extend", service_type: serviceType, client_id: clientId,
        plan_id: plan.id, username: login || undefined,
      });

      // Vencimento real no servidor após estender (fonte oficial p/ o local).
      try {
        const after = await fetchServerClients(input.ownerId);
        const match = login
          ? after.clients.find((c) => c.username.trim().toLowerCase() === login)
          : after.clients.find((c) => String(c.id) === String(clientId));
        serverDueDate = match?.due_date_str ?? null;
      } catch { /* mantém cálculo local de dias corridos */ }

      return { planId: plan.id };
    },
  });

  if (!input.allowed) {
    // Registra a decisão do pagamento: retry posterior não estende.
    await table().update({ server_extend_status: "skipped" })
      .eq("id", input.renewalId).is("server_extend_status", null)
      .then(() => {}, () => {});
  }
  return { ...outcome, serverDueDate };
}
