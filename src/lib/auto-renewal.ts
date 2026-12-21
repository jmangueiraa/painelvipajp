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
