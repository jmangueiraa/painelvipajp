import { createFileRoute } from "@tanstack/react-router";
import { portalCorsHeaders, portalOptions } from "@/lib/portal-cors";

function json(data: unknown, request: Request, init?: ResponseInit) {
  return Response.json(data, {
    ...init,
    headers: {
      "Cache-Control": "no-store",
      ...portalCorsHeaders(request),
      ...(init?.headers ?? {}),
    },
  });
}

function isRlsOrPermissionError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = err.code ?? "";
  const msg = (err.message ?? "").toLowerCase();
  return (
    code === "42501" ||
    msg.includes("row-level security") ||
    msg.includes("permission denied") ||
    msg.includes("policy")
  );
}

const ALLOWED_SETTINGS_KEYS = [
  "whatsapp_instance",
  "support_message",
  "mp_access_token",
  "telegram_bot_token",
  "telegram_chat_id",
  "zapi_instance_id",
  "zapi_token",
  "zapi_client_token",
  "app_android_url",
  "app_ios_url",
  "updates_movies_text",
  "updates_series_text",
  "updates_games_text",
  "store_slug",
  "store_title",
  "store_description",
  "pix_key",
  "pix_name",
  "pix_bank",
  "referral_enabled",
  "auto_renewal_enabled",
] as const;

export const Route = createFileRoute("/api/public/portal/admin")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => portalOptions(request),

      GET: async ({ request }) => {
        try {
          const portalAdmin = await import("@/lib/portal-admin.server");
          const token = portalAdmin.extractPortalToken(request);
          const admin = portalAdmin.verifyAdminToken(token);
          if (!admin) {
            return json({ error: "Acesso restrito ao administrador." }, request, { status: 401 });
          }

          const snapshot = await portalAdmin.getAdminFullSnapshot();
          return json({ ok: true, admin, ...snapshot }, request);
        } catch (e) {
          return json({ error: (e as Error).message || "Erro ao carregar painel ADM" }, request, {
            status: 500,
          });
        }
      },

      POST: async ({ request }) => {
        try {
          const portalAdmin = await import("@/lib/portal-admin.server");
          const token = portalAdmin.extractPortalToken(request);

          const body = (await request.json().catch(() => ({}))) as {
            action?: string;
            [key: string]: any;
          };
          const action = (body.action ?? "").trim();

          let admin = portalAdmin.verifyAdminToken(token);
          if (!admin) {
            // O token e assinado pelo backend Lovable, cujo segredo difere do
            // deploy same-origin. Somente nas acoes novas listadas, confirmamos
            // o token no backend emissor; as demais acoes seguem exigindo a
            // verificacao local.
            const { REMOTE_VALIDATED_ACTIONS, verifyAdminTokenViaLovable } = await import(
              "@/lib/portal-admin-remote.server"
            );
            if (
              REMOTE_VALIDATED_ACTIONS.has(action) &&
              (await verifyAdminTokenViaLovable(token, {
                requestHost: new URL(request.url).hostname,
              }))
            ) {
              admin = { username: "admin", name: "Administrador" };
            }
          }
          if (!admin) {
            return json({ error: "Acesso restrito ao administrador." }, request, { status: 401 });
          }
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const ownerId = await portalAdmin.resolveAdminOwnerId();
          const rpcKey = portalAdmin.getRpcAdminKey();

          if (action === "create_client" || action === "update_client") {
            const name = String(body.name ?? "").trim();
            const phone = String(body.phone ?? "").trim();
            const dueDate = String(body.due_date ?? "").trim() || portalAdmin.todayIsoSP();
            if (name.length < 2) return json({ error: "Informe o nome do cliente." }, request, { status: 400 });
            if (phone.length < 8) return json({ error: "Informe o WhatsApp válido." }, request, { status: 400 });

            const rawStatus = (body.status as any) || "ativo";
            const status =
              rawStatus === "suspenso" || rawStatus === "cancelado"
                ? rawStatus
                : portalAdmin.computeStatusSP(dueDate, "ativo");

            let referredBy: string | null | undefined = undefined;
            let partnerId: string | null | undefined = undefined;
            let partnerCode: string | null | undefined = undefined;
            const refCode = String(body.referred_by_code ?? "").trim().toUpperCase();
            if (refCode) {
              const { data: partnerMatch } = await (supabaseAdmin as any)
                .from("partners")
                .select("id,code")
                .eq("code", refCode)
                .maybeSingle();
              if (partnerMatch) {
                partnerId = partnerMatch.id;
                partnerCode = partnerMatch.code;
                referredBy = null;
              } else {
                const { data: clientMatch } = await supabaseAdmin
                  .from("clients")
                  .select("id")
                  .eq("referral_code", refCode)
                  .maybeSingle();
                if (!clientMatch) {
                  return json({ error: "Código de indicação não encontrado." }, request, { status: 400 });
                }
                referredBy = clientMatch.id;
                partnerId = null;
                partnerCode = null;
              }
            } else if (body.clear_referral === true) {
              referredBy = null;
              partnerId = null;
              partnerCode = null;
            }

            const payload: Record<string, any> = {
              user_id: ownerId,
              name,
              phone,
              iptv_login: body.iptv_login ? String(body.iptv_login).trim() : null,
              iptv_password: body.iptv_password ? String(body.iptv_password).trim() : null,
              plan_id: body.plan_id || null,
              server_id: body.server_id || null,
              price_cents: Math.max(0, Number(body.price_cents) || 0),
              points: Math.max(1, Math.min(10, Number(body.points) || 1)),
              due_date: dueDate,
              status,
              auto_charge: body.auto_charge !== false,
              auto_renewal_enabled: body.auto_renewal_enabled !== false,
              notes: body.notes ? String(body.notes).trim() : null,
            };
            if (referredBy !== undefined) payload.referred_by = referredBy;
            if (partnerId !== undefined) payload.partner_id = partnerId;
            if (partnerCode !== undefined) payload.partner_code = partnerCode;

            if (action === "update_client") {
              const id = String(body.id ?? "").trim();
              if (!id) return json({ error: "ID do cliente ausente." }, request, { status: 400 });
              let { error } = await (supabaseAdmin.from("clients") as any).update(payload).eq("id", id);
              if (error && /auto_renewal_enabled/.test(error.message || "")) {
                const { auto_renewal_enabled: _drop, ...rest } = payload;
                ({ error } = await (supabaseAdmin.from("clients") as any).update(rest).eq("id", id));
                if (!error) return json({ ok: true, auto_renewal_pending_migration: true }, request);
              }
              if (!error) return json({ ok: true }, request);

              if (isRlsOrPermissionError(error)) {
                const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_upsert_client", {
                  _admin_key: rpcKey,
                  _owner_id: ownerId,
                  _id: id,
                  _payload: payload,
                });
                if (!rpcErr) return json({ ok: true }, request);
                return json({ error: rpcErr.message || error.message }, request, { status: 403 });
              }
              return json({ error: error.message }, request, { status: 400 });
            }

            let { error } = await (supabaseAdmin.from("clients") as any).insert(payload);
            if (error && /auto_renewal_enabled/.test(error.message || "")) {
              const { auto_renewal_enabled: _drop, ...rest } = payload;
              ({ error } = await (supabaseAdmin.from("clients") as any).insert(rest));
              if (!error) return json({ ok: true, auto_renewal_pending_migration: true }, request);
            }
            if (!error) return json({ ok: true }, request);

            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_upsert_client", {
                _admin_key: rpcKey,
                _owner_id: ownerId,
                _id: null,
                _payload: payload,
              });
              if (!rpcErr) return json({ ok: true }, request);
              return json(
                {
                  error:
                    "Permissão de escrita bloqueada pelo RLS do Supabase para novo cliente. Execute a migration 20261111_portal_admin.sql no SQL Editor do Supabase.",
                },
                request,
                { status: 403 },
              );
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "renew_client") {
            const clientId = String(body.client_id ?? "").trim();
            const days = Math.max(1, Number(body.days) || 30);
            const amountCents =
              body.amount_cents !== undefined && body.amount_cents !== null
                ? Math.max(0, Number(body.amount_cents))
                : null;
            if (!clientId) return json({ error: "Cliente inválido." }, request, { status: 400 });

            const { data: rpcRes, error } = await (supabaseAdmin.rpc as any)(
              "portal_finalize_client_renewal",
              {
                _client_id: clientId,
                _days: days,
                _user_id: ownerId,
                _amount_cents: amountCents,
                _notes: String(body.notes ?? "Renovação via Painel ADM Portal"),
              },
            );
            if (error) return json({ error: error.message }, request, { status: 400 });
            if (rpcRes && typeof rpcRes === "object" && (rpcRes as any).success === false) {
              return json({ error: (rpcRes as any).error || "Erro ao renovar cliente." }, request, {
                status: 400,
              });
            }
            return json({ ok: true, result: rpcRes }, request);
          }

          if (action === "toggle_client_status") {
            const id = String(body.id ?? "").trim();
            const dueDate = String(body.due_date ?? "").trim() || portalAdmin.todayIsoSP();
            const nextSuspended = Boolean(body.suspend);
            if (!id) return json({ error: "Cliente inválido." }, request, { status: 400 });
            const status = nextSuspended ? "suspenso" : portalAdmin.computeStatusSP(dueDate, "ativo");
            const { error } = await supabaseAdmin.from("clients").update({ status }).eq("id", id);
            if (error) return json({ error: error.message }, request, { status: 400 });
            return json({ ok: true, status }, request);
          }

          if (action === "delete_client") {
            const id = String(body.id ?? "").trim();
            if (!id) return json({ error: "Cliente inválido." }, request, { status: 400 });
            const { error } = await supabaseAdmin.from("clients").delete().eq("id", id);
            if (!error) return json({ ok: true }, request);

            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_delete_client", {
                _admin_key: rpcKey,
                _id: id,
              });
              if (!rpcErr) return json({ ok: true }, request);
              return json(
                {
                  error:
                    "Exclusão bloqueada pelo RLS do Supabase. Execute a migration 20261111_portal_admin.sql no SQL Editor.",
                },
                request,
                { status: 403 },
              );
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "set_server_auto_renewal") {
            const login = String(body.username ?? body.server_login ?? "").trim().toLowerCase();
            const serviceType = String(body.service_type ?? "iptv").trim().toLowerCase() === "p2p" ? "p2p" : "iptv";
            const enabled = body.enabled !== false;
            if (!login) return json({ error: "Login do servidor ausente." }, request, { status: 400 });
            const { error } = await ((supabaseAdmin as any).from("auto_renewal_overrides")).upsert(
              { owner_id: ownerId, server_login: login, service_type: serviceType, auto_renewal_enabled: enabled, updated_at: new Date().toISOString() },
              { onConflict: "owner_id,service_type,server_login" },
            );
            // Mantém cadastro de cobrança (se existir) em sincronia.
            const { data: localRows } = await supabaseAdmin.from("clients").select("id,iptv_login").eq("user_id", ownerId);
            const local = (localRows ?? []).find((c: any) => String(c.iptv_login ?? "").trim().toLowerCase() === login);
            let localUpdated = false;
            if (local) {
              const upd = await (supabaseAdmin.from("clients") as any).update({ auto_renewal_enabled: enabled }).eq("id", local.id);
              localUpdated = !upd.error;
            }
            if (error) {
              if (localUpdated) return json({ ok: true, auto_renewal_pending_migration: true }, request);
              return json({ error: "Execute a migration 20261221_auto_renewal_rboys.sql no SQL Editor do Supabase para salvar o Auto ON/OFF de cliente só do RBOYS." }, request, { status: 400 });
            }
            return json({ ok: true }, request);
          }

          if (action === "set_server_auto_renewal_bulk") {
            const { normalizeServerAutoRenewalEntries } = await import("@/lib/auto-renewal");
            const entries = normalizeServerAutoRenewalEntries(body.clients);
            const enabled = body.enabled !== false;
            if (entries.length === 0) return json({ error: "Nenhum cliente no lote." }, request, { status: 400 });
            const now = new Date().toISOString();
            const { error } = await ((supabaseAdmin as any).from("auto_renewal_overrides")).upsert(
              entries.map((e) => ({ owner_id: ownerId, server_login: e.username, service_type: e.service_type, auto_renewal_enabled: enabled, updated_at: now })),
              { onConflict: "owner_id,service_type,server_login" },
            );
            // Sincronia com cadastros de cobrança existentes (mesmo login).
            const logins = new Set(entries.map((e) => e.username));
            const { data: localRows } = await supabaseAdmin.from("clients").select("id,iptv_login").eq("user_id", ownerId);
            const localIds = (localRows ?? []).filter((c: any) => logins.has(String(c.iptv_login ?? "").trim().toLowerCase())).map((c: any) => c.id);
            let localUpdated = 0;
            if (localIds.length > 0) {
              const upd = await (supabaseAdmin.from("clients") as any).update({ auto_renewal_enabled: enabled }).in("id", localIds);
              if (!upd.error) localUpdated = localIds.length;
            }
            if (error) {
              if (localUpdated > 0) return json({ ok: true, updated: localUpdated, auto_renewal_pending_migration: true }, request);
              return json({ error: "Execute a migration 20261221_auto_renewal_rboys.sql no SQL Editor do Supabase para ativar/desativar o Auto em lote." }, request, { status: 400 });
            }
            return json({ ok: true, updated: entries.length, local_updated: localUpdated, enabled }, request);
          }

          if (action === "sync_due_dates_rboys") {
            const { syncDueDatesFromServer } = await import("@/lib/due-date-sync.server");
            const result = await syncDueDatesFromServer(ownerId, { force: true });
            if (!result.ok && result.skipped) {
              return json({ error: `Não foi possível sincronizar agora (${result.skipped}). Nenhuma data foi alterada.` }, request, { status: 502 });
            }
            return json(result, request);
          }

          if (action === "save_settings") {
            const patchInput = (body.patch ?? {}) as Record<string, any>;
            const patch: Record<string, any> = {};
            const nowISO = new Date().toISOString();

            for (const key of ALLOWED_SETTINGS_KEYS) {
              if (key in patchInput) {
                if (key === "referral_enabled" || key === "auto_renewal_enabled") {
                  patch[key] = Boolean(patchInput[key]);
                } else {
                  const val = patchInput[key];
                  patch[key] = val === null || val === undefined || String(val).trim() === "" ? null : String(val).trim();
                }
              }
            }
            if ("updates_movies_text" in patch) patch.updates_movies_updated_at = nowISO;
            if ("updates_series_text" in patch) patch.updates_series_updated_at = nowISO;
            if ("updates_games_text" in patch) patch.updates_games_updated_at = nowISO;

            if (Object.keys(patch).length === 0) {
              return json({ error: "Nenhuma alteração enviada." }, request, { status: 400 });
            }

            let { error } = await (supabaseAdmin.from("settings") as any).update(patch).eq("user_id", ownerId);
            if (error && /auto_renewal_enabled/.test(error.message || "")) {
              const { auto_renewal_enabled: _drop, ...rest } = patch;
              if (Object.keys(rest).length === 0) {
                return json({ error: "Execute a migration 20261221_auto_renewal.sql no SQL Editor do Supabase para ativar a chave global." }, request, { status: 400 });
              }
              ({ error } = await (supabaseAdmin.from("settings") as any).update(rest).eq("user_id", ownerId));
            }
            if (error) return json({ error: error.message }, request, { status: 400 });
            return json({ ok: true }, request);
          }

          if (action === "upsert_product") {
            const label = String(body.label ?? "").trim();
            if (!label) return json({ error: "Nome do produto obrigatório." }, request, { status: 400 });
            const key =
              String(body.key ?? "").trim() ||
              label
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "") ||
              `prod-${Date.now()}`;

            const payload = {
              user_id: ownerId,
              key,
              label,
              sale_cents: Math.max(0, Number(body.sale_cents) || 0),
              cost_cents: Math.max(0, Number(body.cost_cents) || 0),
              duration_days: Math.max(1, Number(body.duration_days) || 30),
              emoji: String(body.emoji ?? "🛒").trim() || "🛒",
              gradient: String(body.gradient ?? "from-emerald-500 to-teal-600"),
              active: body.active !== false,
              image_url: body.image_url ? String(body.image_url).trim() : null,
            };

            const id = body.id ? String(body.id).trim() : null;
            const { error } = id
              ? await supabaseAdmin.from("store_products").update(payload).eq("id", id)
              : await supabaseAdmin.from("store_products").insert(payload);

            if (!error) return json({ ok: true }, request);

            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_upsert_product", {
                _admin_key: rpcKey,
                _owner_id: ownerId,
                _id: id,
                _payload: payload,
              });
              if (!rpcErr) return json({ ok: true }, request);
              return json(
                {
                  error:
                    "Permissão de escrita na Loja bloqueada pelo RLS. Execute a migration 20261111_portal_admin.sql no Supabase.",
                },
                request,
                { status: 403 },
              );
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "delete_product") {
            const id = String(body.id ?? "").trim();
            if (!id) return json({ error: "Produto inválido." }, request, { status: 400 });
            const { error } = await supabaseAdmin.from("store_products").delete().eq("id", id);
            if (!error) return json({ ok: true }, request);
            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_delete_product", {
                _admin_key: rpcKey,
                _id: id,
              });
              if (!rpcErr) return json({ ok: true }, request);
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "upsert_server") {
            const name = String(body.name ?? "").trim();
            if (!name) return json({ error: "Nome do servidor obrigatório." }, request, { status: 400 });
            const payload = {
              user_id: ownerId,
              name,
              credit_cost_cents: Math.max(0, Number(body.credit_cost_cents) || 0),
            };
            const id = body.id ? String(body.id).trim() : null;
            const { error } = id
              ? await supabaseAdmin.from("servers").update(payload).eq("id", id)
              : await supabaseAdmin.from("servers").insert(payload);

            if (!error) return json({ ok: true }, request);
            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_upsert_server", {
                _admin_key: rpcKey,
                _owner_id: ownerId,
                _id: id,
                _payload: payload,
              });
              if (!rpcErr) return json({ ok: true }, request);
              return json(
                {
                  error:
                    "Permissão de escrita em Servidores bloqueada pelo RLS. Execute a migration 20261111_portal_admin.sql no Supabase.",
                },
                request,
                { status: 403 },
              );
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "delete_server") {
            const id = String(body.id ?? "").trim();
            if (!id) return json({ error: "Servidor inválido." }, request, { status: 400 });
            const { error } = await supabaseAdmin.from("servers").delete().eq("id", id);
            if (!error) return json({ ok: true }, request);
            if (isRlsOrPermissionError(error)) {
              const { error: rpcErr } = await (supabaseAdmin.rpc as any)("portal_admin_delete_server", {
                _admin_key: rpcKey,
                _id: id,
              });
              if (!rpcErr) return json({ ok: true }, request);
            }
            return json({ error: error.message }, request, { status: 400 });
          }

          if (action === "save_evolution") {
            const { saveEvolutionConfig } = await import("@/lib/evolution-api.server");
            return json(await saveEvolutionConfig(ownerId, {
              base_url: String(body.base_url ?? ""),
              instance_name: String(body.instance_name ?? ""),
              api_key: String(body.api_key ?? ""),
            }), request);
          }
          if (action === "evolution_status" || action === "evolution_qr" || action === "evolution_disconnect") {
            const { evolutionConnectionAction } = await import("@/lib/evolution-api.server");
            const op = action === "evolution_status" ? "status" : action === "evolution_qr" ? "qr" : "disconnect";
            return json(await evolutionConnectionAction(ownerId, op), request);
          }

          if (action === "save_iptv_server") {
            const { saveIptvServerConfig } = await import("@/lib/iptv-server-api.server");
            const server_name = String(body.server_name ?? "").trim() || "RBOYS";
            const base_url = String(body.base_url ?? "").trim();
            const api_key = body.api_key ? String(body.api_key).trim() : undefined;
            if (!base_url) return json({ error: "Informe a URL Base da API do servidor." }, request, { status: 400 });
            return json(await saveIptvServerConfig(ownerId, { server_name, base_url, api_key }), request);
          }

          if (action === "test_iptv_server") {
            const { testIptvServerConnection, getIptvServerConfig } = await import("@/lib/iptv-server-api.server");
            let base_url = String(body.base_url ?? "").trim();
            let api_key = String(body.api_key ?? "").trim();

            if (!base_url || !api_key) {
              const saved = await getIptvServerConfig(ownerId);
              if (!base_url && saved?.base_url) base_url = saved.base_url;
              if (!api_key && saved?.api_key) api_key = saved.api_key;
            }

            if (!base_url) {
              return json({ error: "Informe a URL Base da API para testar a conexão." }, request, { status: 400 });
            }
            if (!api_key) {
              return json({ error: "Informe ou salve a Chave API (X-API-Key) para testar a conexão." }, request, { status: 400 });
            }

            const result = await testIptvServerConnection({ base_url, api_key });
            return json(result, request);
          }

          if (action === "server_client_action" || action === "send_server_access_whatsapp") {
            const { serverClientActionSchema } = await import("@/lib/server-client-actions");
            const { runServerClientAction } = await import("@/lib/server-client-actions.server");
            const parsed = serverClientActionSchema.safeParse(action === "send_server_access_whatsapp"
              ? { ...body, operation: "message" } : body);
            if (!parsed.success) return json({ error: "Dados da ação inválidos." }, request, { status: 400 });
            if (action === "server_client_action") return json(await runServerClientAction(ownerId, parsed.data), request);
            const { fetchServerClients } = await import("@/lib/iptv-server-api.server");
            const serverClients = await fetchServerClients(ownerId);
            const serverClient = serverClients.clients.find(client => String(client.id) === String(parsed.data.client_id)
              && client.type.toLowerCase() === parsed.data.service_type);
            if (!serverClient) return json({ error: "Cliente não encontrado no servidor." }, request, { status: 404 });
            const { data: localClient, error } = await supabaseAdmin.from("clients").select("id,phone,iptv_login")
              .eq("user_id", ownerId).eq("id", String(body.local_client_id ?? "")).maybeSingle();
            if (error || !localClient?.phone || localClient.iptv_login?.trim().toLowerCase() !== serverClient.username.trim().toLowerCase()) {
              return json({ error: "Vincule este cliente a um telefone no AJPVIP antes de enviar." }, request, { status: 400 });
            }
            const result = await runServerClientAction(ownerId, parsed.data);
            if (!("message" in result) || !result.message) throw new Error("Dados de acesso indisponíveis.");
            const { sendEvolutionText } = await import("@/lib/evolution-api.server");
            await sendEvolutionText({ userId: ownerId, phone: localClient.phone, message: result.message });
            return json({ ok: true }, request);
          }

          if (action === "get_server_clients") {
            const { fetchServerClients } = await import("@/lib/iptv-server-api.server");
            const data = await fetchServerClients(ownerId);
            return json(data, request);
          }

          if (action === "get_server_plans") {
            const { fetchServerPlans } = await import("@/lib/iptv-server-api.server");
            const type = (body.type as any) || "ALL";
            const data = await fetchServerPlans(ownerId, type);
            return json(data, request);
          }

          if (action === "create_server_client") {
            const { createServerClient } = await import("@/lib/iptv-server-api.server");
            const result = await createServerClient(ownerId, {
              type: body.type === "P2P" ? "P2P" : "IPTV",
              is_trial: Boolean(body.is_trial),
              plan_id: body.plan_id,
              name: String(body.name ?? "").trim(),
              phone: String(body.phone ?? "").trim(),
              username: body.username ? String(body.username).trim() : undefined,
              password: body.password ? String(body.password).trim() : undefined,
              notes: body.notes ? String(body.notes).trim() : undefined,
              price_cents: body.price_cents !== undefined ? Number(body.price_cents) : undefined,
            });
            return json(result, request);
          }

          if (action === "send_client_whatsapp") {
            const phone = String(body.phone ?? "").trim();
            const message = String(body.message ?? "").trim();
            if (!phone || !message) {
              return json({ error: "Telefone e mensagem são obrigatórios." }, request, { status: 400 });
            }
            const { sendEvolutionText } = await import("@/lib/evolution-api.server");
            await sendEvolutionText({ userId: ownerId, phone, message });
            return json({ ok: true }, request);
          }

          if (action === "send_reactivation_test") {
            const { sendReactivationTest } = await import("@/lib/reactivation.server");
            return json(
              await sendReactivationTest({
                ownerId,
                phone: String(body.phone ?? ""),
                message: String(body.message ?? ""),
              }),
              request,
            );
          }

          if (action === "send_reactivation_client") {
            const { sendReactivationToClient } = await import("@/lib/reactivation.server");
            return json(
              await sendReactivationToClient({
                ownerId,
                clientId: String(body.client_id ?? ""),
                template: String(body.template ?? ""),
              }),
              request,
            );
          }

          if (action === "get_online_connections") {
            const { fetchOnlineConnections } = await import("@/lib/iptv-server-api.server");
            const data = await fetchOnlineConnections(ownerId);
            return json(data, request);
          }

          if (action === "get_server_credits") {
            const { fetchServerCredits } = await import("@/lib/iptv-server-api.server");
            const data = await fetchServerCredits(ownerId);
            return json(data, request);
          }

          if (action === "import_server_client") {
            const { importServerClient } = await import("@/lib/iptv-server-api.server");
            const result = await importServerClient(ownerId, {
              username: String(body.username ?? ""),
              password: body.password ? String(body.password) : undefined,
              name: body.name ? String(body.name) : undefined,
              phone: body.phone ? String(body.phone) : undefined,
              due_date: body.due_date ? String(body.due_date) : null,
              type: body.type ? String(body.type) : "IPTV",
              server_name: body.server_name ? String(body.server_name) : "RBOYS",
              price_cents: body.price_cents ? Number(body.price_cents) : 3000,
              notes: body.notes ? String(body.notes) : undefined,
            });
            return json(result, request);
          }

          if (action === "test_telegram") {
            const s = await portalAdmin.getAdminSettingsRow(ownerId);
            const botToken = String(s?.telegram_bot_token ?? "").trim();
            const chatId = String(s?.telegram_chat_id ?? "").trim();
            if (!botToken || !chatId) {
              return json({ error: "Preencha e salve o Bot Token e o Chat ID antes de testar." }, request, {
                status: 400,
              });
            }
            const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chat_id: chatId,
                text: "✅ Teste de notificação enviado pelo Painel ADM (Portal AJP VIP).",
              }),
            });
            const tg = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
            if (!res.ok || !tg.ok) {
              return json({ error: tg.description || "Falha ao enviar para o Telegram." }, request, {
                status: 400,
              });
            }
            return json({ ok: true }, request);
          }

          return json({ error: "Ação desconhecida." }, request, { status: 400 });
        } catch (e) {
          return json({ error: (e as Error).message || "Erro no servidor" }, request, { status: 500 });
        }
      },
    },
  },
});
