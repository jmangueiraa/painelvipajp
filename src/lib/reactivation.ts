/**
 * Helpers compartilhados (client + server) da tela de Reativação de
 * ex-clientes via WhatsApp (Evolution API).
 */

export const REACTIVATION_MAX_BATCH = 20;
export const REACTIVATION_MIN_INTERVAL_SECONDS = 8;
export const REACTIVATION_MAX_INTERVAL_SECONDS = 15;
export const REACTIVATION_DEFAULT_INTERVAL_SECONDS = 12;
export const REACTIVATION_MESSAGE_MAX_LENGTH = 1000;

export const REACTIVATION_TEST_MESSAGE =
  "Teste AJPVIP ✅ Augusto, aqui é o Muse testando o envio pela Evolution API. Se chegou, está funcionando.";

export const REACTIVATION_DEFAULT_TEMPLATE = [
  "Oi, {nome}! Aqui é o Augusto, da AJPVIP 👑",
  "",
  "Vi que seu plano {plano} venceu e queria saber: foi algum problema com o serviço ou só apertou no mês?",
  "",
  "Se quiser voltar, libero um teste de 24h pra você confirmar que está tudo funcionando, e o plano continua a partir de R$ 30/mês em 1 tela, com YouTube Premium de bônus. Quer que eu ative?",
  "",
  "Se não quiser receber mensagens, é só me avisar que eu não chamo mais. 👍",
].join("\n");

export type ReactivationClientLike = {
  id: string;
  name?: string | null;
  phone?: string | null;
  iptv_login?: string | null;
  plan_name?: string | null;
  due_date?: string | null;
  status?: string | null;
  computed_status?: string | null;
  notes?: string | null;
};

/**
 * Normaliza um telefone brasileiro para o formato Evolution (55 + DDD + número).
 * Retorna null quando o número não é um celular/fixo brasileiro plausível.
 * Aceita números antigos de 8 dígitos após o DDD (sem o nono dígito), que
 * existem na base local.
 */
export function normalizeBrazilPhoneForWhatsApp(phone: string | null | undefined): string | null {
  let digits = String(phone ?? "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  if (!digits) return null;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  const ddd = Number(digits.slice(0, 2));
  if (!Number.isInteger(ddd) || ddd < 11 || ddd > 99) return null;
  const subscriber = digits.slice(2);
  if (/^(\d)\1+$/.test(subscriber)) return null;
  if (subscriber.length === 9 && !subscriber.startsWith("9")) return null;
  if (subscriber.length === 8 && !/^[2-9]/.test(subscriber)) return null;
  return `55${digits}`;
}

export function isValidBrazilPhone(phone: string | null | undefined): boolean {
  return normalizeBrazilPhoneForWhatsApp(phone) !== null;
}

/** Mascara o telefone para exibição: (16) 99***-5438 */
export function maskPhone(phone: string | null | undefined): string {
  const normalized = normalizeBrazilPhoneForWhatsApp(phone);
  if (!normalized) return "telefone inválido";
  const national = normalized.slice(2);
  const ddd = national.slice(0, 2);
  const subscriber = national.slice(2);
  const head = subscriber.slice(0, 2);
  const tail = subscriber.slice(-4);
  return `(${ddd}) ${head}***-${tail}`;
}

/** Cliente vencido na fonte local: vencimento passado e não suspenso/cancelado. */
export function isExpiredLocalClient(client: ReactivationClientLike, todayISO: string): boolean {
  const status = String(client.computed_status ?? client.status ?? "").toLowerCase();
  if (status === "suspenso" || status === "cancelado") return false;
  const due = String(client.due_date ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return status === "vencido";
  return due < todayISO;
}

/** Opt-out manual registrado nas observações do cadastro local. */
export function hasDoNotContactNote(notes: string | null | undefined): boolean {
  const text = String(notes ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return (
    text.includes("nao contatar") ||
    text.includes("nao enviar") ||
    text.includes("opt-out") ||
    text.includes("opt out") ||
    text.includes("sem whatsapp") ||
    text.includes("bloqueou")
  );
}

export function isReactivationCandidate(client: ReactivationClientLike, todayISO: string): boolean {
  return (
    isExpiredLocalClient(client, todayISO) &&
    isValidBrazilPhone(client.phone) &&
    !hasDoNotContactNote(client.notes)
  );
}

function firstName(name: string | null | undefined): string {
  const clean = String(name ?? "").trim();
  if (!clean) return "tudo bem";
  // Códigos como RB0025 não são nome: usa saudação neutra.
  if (/^[A-Za-z]{1,4}\d{3,}$/.test(clean)) return "tudo bem";
  return clean.split(/\s+/)[0];
}

export function renderReactivationMessage(
  template: string,
  client: ReactivationClientLike,
): string {
  const plan = String(client.plan_name ?? "").trim() || "AJPVIP";
  const due = String(client.due_date ?? "").slice(0, 10);
  const dueBR = /^\d{4}-\d{2}-\d{2}$/.test(due)
    ? `${due.slice(8, 10)}/${due.slice(5, 7)}/${due.slice(0, 4)}`
    : "";
  return template
    .replaceAll("{nome}", firstName(client.name))
    .replaceAll("{plano}", plan)
    .replaceAll("{vencimento}", dueBR)
    .replaceAll("{login}", String(client.iptv_login ?? "").trim())
    .trim();
}

/**
 * Ação legada de envio WhatsApp já existente no backend Lovable.
 * A tela usa esta ação (phone + message) para não depender das ações novas
 * de reativação nem de credencial de banco no deploy same-origin.
 */
export const REACTIVATION_WHATSAPP_ACTION = "send_client_whatsapp";

export function buildReactivationWhatsAppPayload(phone: string, message: string) {
  // A Evolution API espera o número internacional (DDI 55 + DDD + número);
  // sem o DDI ela responde HTTP 400 mesmo com a instância conectada.
  const normalized = normalizeBrazilPhoneForWhatsApp(phone);
  if (!normalized) throw new Error("Informe um WhatsApp brasileiro válido.");
  return { phone: normalized, message: message.trim() };
}

export function buildReactivationClientPayload(
  template: string,
  client: ReactivationClientLike,
) {
  return buildReactivationWhatsAppPayload(
    String(client.phone ?? ""),
    renderReactivationMessage(template, client),
  );
}

export function clampReactivationIntervalSeconds(value: unknown): number {
  const seconds = Math.round(Number(value));
  if (!Number.isFinite(seconds)) return REACTIVATION_DEFAULT_INTERVAL_SECONDS;
  return Math.min(
    REACTIVATION_MAX_INTERVAL_SECONDS,
    Math.max(REACTIVATION_MIN_INTERVAL_SECONDS, seconds),
  );
}
