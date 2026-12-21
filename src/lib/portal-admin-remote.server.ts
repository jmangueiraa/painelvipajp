import crypto from "node:crypto";

// O backend publicado no Lovable assina o token de admin com um segredo de
// ambiente diferente do deploy same-origin (Vercel/GitHub). Enquanto o Lovable
// nao conhece uma acao nova, o frontend cai para o same-origin, onde
// verifyAdminToken local rejeita o token legitimo. Para as acoes abaixo — e
// somente para elas — confirmamos o token no proprio backend que o emitiu.
const LOVABLE_ADMIN_URL = "https://painelvipajp.lovable.app/api/public/portal/admin";
const LOVABLE_HOST = "painelvipajp.lovable.app";
const VALIDATION_TIMEOUT_MS = 8_000;
// Cache curto por hash do token: acoes em lote nao devem gerar um
// snapshot completo do painel no Lovable a cada envio.
const VALIDATION_CACHE_TTL_MS = 5 * 60 * 1000;

export const REMOTE_VALIDATED_ACTIONS = new Set([
  "send_reactivation_test",
  "send_reactivation_client",
  "set_server_auto_renewal",
  "set_server_auto_renewal_bulk",
  "sync_due_dates_rboys",
]);

const validatedUntil = new Map<string, number>();

type FetchImpl = typeof fetch;

export async function verifyAdminTokenViaLovable(
  token: string | null | undefined,
  options: { requestHost?: string | null; fetchImpl?: FetchImpl; now?: number } = {},
): Promise<boolean> {
  if (!token || !token.startsWith("adm.")) return false;
  // Sem loop: se ja estamos no backend do Lovable, a verificacao local e a
  // autoridade; nao chamamos a nos mesmos.
  if ((options.requestHost ?? "").toLowerCase() === LOVABLE_HOST) return false;

  const now = options.now ?? Date.now();
  const cacheKey = crypto.createHash("sha256").update(token).digest("hex");
  const cachedUntil = validatedUntil.get(cacheKey);
  if (cachedUntil && cachedUntil > now) return true;
  if (cachedUntil) validatedUntil.delete(cacheKey);

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(LOVABLE_ADMIN_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Portal-Token": token,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS),
    });
    // So o status importa; nao lemos nem registramos o corpo (snapshot ADM).
    await res.body?.cancel().catch(() => {});
    if (!res.ok) return false;
    validatedUntil.set(cacheKey, now + VALIDATION_CACHE_TTL_MS);
    return true;
  } catch {
    return false;
  }
}
