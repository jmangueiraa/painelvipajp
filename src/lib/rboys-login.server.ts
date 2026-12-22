// Server-only: login do cliente com usuário/senha do RBOYS.
// Credenciais do provedor e senha do cliente nunca saem do servidor nem são logadas.
import { matchRboysClient, priceCentsForScreens } from "@/lib/rboys-login";

export type RboysLoginResult = { clientId: string; ownerId: string; loginCount: number } | null;

/** Dono da integração RBOYS (owner-scoped), sem expor a chave. */
async function resolveOwnerId(): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  try {
    const { data } = await (supabaseAdmin as any)
      .from("iptv_server_integrations")
      .select("user_id")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.user_id) return data.user_id as string;
  } catch { /* tenta settings */ }
  try {
    const { data } = await (supabaseAdmin as any)
      .from("settings")
      .select("user_id")
      .limit(1)
      .maybeSingle();
    if (data?.user_id) return data.user_id as string;
  } catch { /* sem dono */ }
  return null;
}

/**
 * Confere login/senha no RBOYS. Se conferir, garante cadastro de cobrança
 * vinculado (cria mínimo se não existir, sem duplicar) e devolve o cliente local.
 * Qualquer falha retorna null para o erro genérico de login.
 */
export async function loginWithRboysCredentials(
  username: string,
  password: string,
): Promise<RboysLoginResult> {
  try {
    const ownerId = await resolveOwnerId();
    if (!ownerId) return null;
    const { fetchServerClients, importServerClient } = await import("@/lib/iptv-server-api.server");
    const data = await fetchServerClients(ownerId);
    const serverClient = matchRboysClient(data.clients, username, password);
    if (!serverClient) return null;

    const imported = await importServerClient(ownerId, {
      username: serverClient.username,
      password: serverClient.password,
      name: serverClient.name,
      phone: serverClient.phone,
      due_date: serverClient.due_date_str,
      type: serverClient.type,
      server_name: serverClient.server_name,
      price_cents: priceCentsForScreens(serverClient.connections),
    });
    if (!imported?.id) return null;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: local } = await supabaseAdmin
      .from("clients")
      .select("login_count")
      .eq("id", imported.id)
      .eq("user_id", ownerId)
      .maybeSingle();
    return { clientId: imported.id, ownerId, loginCount: local?.login_count ?? 0 };
  } catch {
    return null;
  }
}
