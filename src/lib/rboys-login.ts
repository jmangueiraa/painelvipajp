import { createHash, timingSafeEqual } from "crypto";
import type { NormalizedServerClient } from "@/lib/iptv-server-api";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** Comparação em tempo constante, sem revelar a senha esperada. */
export function safePasswordEqual(provided: string, expected: string | null | undefined): boolean {
  if (!expected) return false;
  return timingSafeEqual(digest(provided.trim()), digest(expected.trim()));
}

/** Encontra cliente do RBOYS por login (case-insensitive) e confere a senha. */
export function matchRboysClient(
  clients: NormalizedServerClient[],
  username: string,
  password: string,
): NormalizedServerClient | null {
  const wanted = username.trim().toLowerCase();
  if (!wanted || !password.trim()) return null;
  const candidates = clients.filter((c) => c.username.trim().toLowerCase() === wanted);
  // Confere todos os candidatos (IPTV/P2P) sem curto-circuito por senha.
  let found: NormalizedServerClient | null = null;
  for (const c of candidates) {
    if (safePasswordEqual(password, c.password) && !found) found = c;
  }
  return found;
}

/** Preço padrão por telas, alinhado à oferta oficial (1/2/3 telas). */
export function priceCentsForScreens(connections: number): number {
  if (connections >= 3) return 6000;
  if (connections === 2) return 5000;
  return 3000;
}
