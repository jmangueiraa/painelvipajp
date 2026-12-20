import type { SupabaseClient } from "@supabase/supabase-js";
import {
  REACTIVATION_MESSAGE_MAX_LENGTH,
  hasDoNotContactNote,
  isExpiredLocalClient,
  normalizeBrazilPhoneForWhatsApp,
  renderReactivationMessage,
  type ReactivationClientLike,
} from "./reactivation";

function todayIsoSP(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

function assertMessage(template: string): string {
  const message = String(template ?? "").trim();
  if (!message) throw new Error("Escreva a mensagem de reativação.");
  if (message.length > REACTIVATION_MESSAGE_MAX_LENGTH) {
    throw new Error(`A mensagem deve ter no máximo ${REACTIVATION_MESSAGE_MAX_LENGTH} caracteres.`);
  }
  return message;
}

/**
 * Registra o envio se a tabela opcional existir (docs/reactivation-whatsapp.md).
 * Falha de histórico nunca bloqueia nem repete o envio.
 */
async function recordReactivationLog(row: {
  user_id: string;
  client_id: string | null;
  phone: string;
  message: string;
  status: "sent" | "failed";
  error: string | null;
  is_test: boolean;
}) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await (supabaseAdmin as SupabaseClient).from("whatsapp_reactivation_log").insert(row);
  } catch {
    // Tabela opcional ainda não aplicada: segue sem histórico persistente.
  }
}

export async function sendReactivationTest(args: {
  ownerId: string;
  phone: string;
  message: string;
}) {
  const phone = normalizeBrazilPhoneForWhatsApp(args.phone);
  if (!phone) throw new Error("Informe um WhatsApp brasileiro válido para o teste.");
  const message = assertMessage(args.message);
  const { sendEvolutionText } = await import("./evolution-api.server");
  try {
    await sendEvolutionText({ userId: args.ownerId, phone, message });
  } catch (error) {
    await recordReactivationLog({
      user_id: args.ownerId,
      client_id: null,
      phone,
      message,
      status: "failed",
      error: error instanceof Error ? error.message : "Falha no envio",
      is_test: true,
    });
    throw error;
  }
  await recordReactivationLog({
    user_id: args.ownerId,
    client_id: null,
    phone,
    message,
    status: "sent",
    error: null,
    is_test: true,
  });
  return { ok: true, phone };
}

/**
 * Envia para UM ex-cliente por vez. A tela orquestra o lote com intervalo
 * entre chamadas, o que dá progresso real e evita requisição longa no servidor.
 * O cliente é relido do banco e conferido: dono, vencido na fonte local,
 * telefone válido e sem marca de não contatar nas observações.
 */
export async function sendReactivationToClient(args: {
  ownerId: string;
  clientId: string;
  template: string;
}) {
  const template = assertMessage(args.template);
  const clientId = String(args.clientId ?? "").trim();
  if (!clientId) throw new Error("Cliente inválido.");

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: client, error } = await (supabaseAdmin as SupabaseClient)
    .from("clients")
    .select("id,user_id,name,phone,iptv_login,plan_id,due_date,status,notes")
    .eq("id", clientId)
    .eq("user_id", args.ownerId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir o cliente no banco local.");
  if (!client) throw new Error("Cliente não encontrado na sua base local.");

  const row = client as ReactivationClientLike & { plan_id?: string | null };
  if (!isExpiredLocalClient(row, todayIsoSP())) {
    throw new Error("Este cliente não está vencido no banco local; envio cancelado.");
  }
  if (hasDoNotContactNote(row.notes)) {
    throw new Error("Cliente marcado como não contatar nas observações; envio cancelado.");
  }
  const phone = normalizeBrazilPhoneForWhatsApp(row.phone);
  if (!phone) throw new Error("Telefone do cliente inválido para WhatsApp.");

  let planName: string | null = null;
  if (row.plan_id) {
    const { data: plan } = await (supabaseAdmin as SupabaseClient)
      .from("plans")
      .select("name")
      .eq("id", row.plan_id)
      .maybeSingle();
    planName = (plan as { name?: string } | null)?.name ?? null;
  }

  const message = renderReactivationMessage(template, { ...row, plan_name: planName });
  const { sendEvolutionText } = await import("./evolution-api.server");
  try {
    await sendEvolutionText({ userId: args.ownerId, phone, message });
  } catch (sendError) {
    await recordReactivationLog({
      user_id: args.ownerId,
      client_id: clientId,
      phone,
      message,
      status: "failed",
      error: sendError instanceof Error ? sendError.message : "Falha no envio",
      is_test: false,
    });
    throw sendError;
  }
  await recordReactivationLog({
    user_id: args.ownerId,
    client_id: clientId,
    phone,
    message,
    status: "sent",
    error: null,
    is_test: false,
  });
  return { ok: true, client_id: clientId };
}
