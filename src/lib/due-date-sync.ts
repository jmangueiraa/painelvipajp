// Sincronização de vencimento: RBOYS é a fonte oficial.
// Regras puras (testáveis): só atualiza cadastro local vinculado por login
// quando o servidor traz data válida e divergente. Servidor vazio/sem data
// nunca sobrescreve; sem vínculo, ignora (não cria cliente).
export type LocalDueClient = { id: string; iptv_login?: string | null; due_date?: string | null; status?: string | null };
export type ServerDueClient = { username?: string | null; due_date_str?: string | null };

export function planDueDateSync(local: LocalDueClient[], server: ServerDueClient[]) {
  const serverByLogin = new Map<string, string>();
  for (const s of server) {
    const login = String(s.username ?? "").trim().toLowerCase();
    const due = String(s.due_date_str ?? "").trim();
    if (login && /^\d{4}-\d{2}-\d{2}$/.test(due) && !serverByLogin.has(login)) serverByLogin.set(login, due);
  }
  const updates: { id: string; login: string; from: string | null; to: string }[] = [];
  let unchanged = 0, unlinked = 0, noServerDate = 0;
  const serverLogins = new Set(server.map((s) => String(s.username ?? "").trim().toLowerCase()).filter(Boolean));
  for (const c of local) {
    const login = String(c.iptv_login ?? "").trim().toLowerCase();
    if (!login || !serverLogins.has(login)) { unlinked++; continue; }
    const serverDue = serverByLogin.get(login);
    if (!serverDue) { noServerDate++; continue; }
    if (c.due_date === serverDue) { unchanged++; continue; }
    updates.push({ id: c.id, login, from: c.due_date ?? null, to: serverDue });
  }
  return { updates, unchanged, unlinked, noServerDate, serverTotal: server.length };
}
