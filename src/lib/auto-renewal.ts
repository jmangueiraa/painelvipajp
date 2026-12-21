// Regra da renovação automática pós-pagamento.
// Só renova quando a chave global da integração E a opção do cliente
// estão ativas. Valores ausentes (coluna ainda não migrada / registro
// antigo) contam como ativos para manter o comportamento atual.

export function normalizeServerLogin(login?: string | null): string {
  return String(login ?? "").trim().toLowerCase();
}

export function serverAutoRenewalKey(serviceType?: string | null, login?: string | null): string {
  return `${String(serviceType ?? "").trim().toLowerCase()}:${normalizeServerLogin(login)}`;
}

export function shouldAutoRenew(input: {
  globalEnabled?: boolean | null;
  clientEnabled?: boolean | null;
  serverEnabled?: boolean | null;
  points?: number | null;
}): boolean {
  if (input.globalEnabled === false) return false;
  if (input.clientEnabled === false) return false;
  if (input.serverEnabled === false) return false;
  if (input.points !== undefined && input.points !== null && !(input.points > 0)) return false;
  return true;
}

export type ServerAutoRenewalEntry = { username: string; service_type: "iptv" | "p2p" };

/** Normaliza e deduplica a lista do lote (login+tipo), descartando vazios. */
export function normalizeServerAutoRenewalEntries(input: unknown, max = 1000): ServerAutoRenewalEntry[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: ServerAutoRenewalEntry[] = [];
  for (const item of input) {
    const raw = (item ?? {}) as Record<string, unknown>;
    const username = normalizeServerLogin(String(raw.username ?? raw.server_login ?? ""));
    if (!username) continue;
    const service_type = String(raw.service_type ?? raw.type ?? "iptv").trim().toLowerCase() === "p2p" ? "p2p" : "iptv";
    const key = serverAutoRenewalKey(service_type, username);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ username, service_type });
    if (out.length >= max) break;
  }
  return out;
}
