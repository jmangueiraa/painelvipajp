import { createFileRoute } from "@tanstack/react-router";
import { portalCorsHeaders, portalOptions } from "@/lib/portal-cors";

function json(data: unknown, request: Request, init?: ResponseInit) {
  return Response.json(data, { ...init, headers: { "Cache-Control": "no-store", ...portalCorsHeaders(request), ...(init?.headers ?? {}) } });
}

// Débito automático no cartão (assinatura recorrente Mercado Pago).
// Ações do cliente logado: status | create | cancel | change_card.
// O cartão é cadastrado no checkout do MP; nunca passa pelo nosso banco.
export const Route = createFileRoute("/api/public/portal/card-subscription")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => portalOptions(request),
      POST: async ({ request }) => {
        try {
          const body = (await request.json().catch(() => ({}))) as {
            action?: string;
            token?: string;
            screens?: number;
            payer_email?: string;
          };
          const portal = await import("@/integrations/portal/session.server");
          const client = await portal.getSessionFromRequest(request, body.token);
          if (!client) return json({ error: "Sessão inválida" }, request, { status: 401 });

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const {
            applyCardFee, isValidPayerEmail,
            normalizeSubscriptionStatus, planForScreens, subscriptionStartDate,
          } = await import("@/lib/card-subscription");
          const { cancelMpPreapproval, createMpPreapproval, getMpPreapproval } = await import(
            "@/lib/card-subscription.server"
          );

          const table = () => (supabaseAdmin as any).from("card_subscriptions");

          const findMine = async () => {
            const { data, error } = await table()
              .select("*")
              .eq("client_id", client.id)
              .in("status", ["pending", "authorized", "paused"])
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            if (error) return { row: null, unavailable: true as const };
            return { row: data ?? null, unavailable: false as const };
          };

          const mpToken = async (): Promise<string | null> => {
            if (client.user_id) {
              const { data } = await supabaseAdmin
                .from("settings").select("mp_access_token").eq("user_id", client.user_id).maybeSingle();
              const t = (data as any)?.mp_access_token?.trim();
              if (t) return t;
            }
            const { data } = await supabaseAdmin
              .from("settings").select("mp_access_token").not("mp_access_token", "is", null).limit(1).maybeSingle();
            return (data as any)?.mp_access_token?.trim() || null;
          };

          const publicRow = (row: any) => row && ({
            id: row.id,
            status: row.status,
            screens: row.screens,
            amount_cents: row.amount_cents,
            payer_email: row.payer_email,
            next_payment_date: row.next_payment_date,
            last_charge_status: row.last_charge_status,
            last_charge_at: row.last_charge_at,
            failure_count: row.failure_count ?? 0,
          });

          const action = body.action ?? "status";

          if (action === "status") {
            const { row, unavailable } = await findMine();
            if (unavailable) return json({ ok: true, available: false, subscription: null }, request);
            // Sincroniza status com o MP (best-effort).
            if (row?.mp_preapproval_id) {
              const token = await mpToken();
              if (token) {
                const remote = await getMpPreapproval(token, row.mp_preapproval_id).catch(() => null);
                if (remote) {
                  const status = normalizeSubscriptionStatus(remote.status);
                  const patch = { status, next_payment_date: remote.next_payment_date ?? row.next_payment_date, updated_at: new Date().toISOString() };
                  await table().update(patch).eq("id", row.id);
                  Object.assign(row, patch);
                }
              }
            }
            return json({ ok: true, available: true, subscription: publicRow(row) }, request);
          }

          if (action === "create") {
            const screens = Number(body.screens ?? (client as any).points ?? 1);
            const plan = planForScreens(screens);
            if (!plan) return json({ error: "Plano inválido" }, request, { status: 400 });
            if (!isValidPayerEmail(body.payer_email)) {
              return json({ error: "Informe um e-mail válido (o mesmo da sua conta Mercado Pago)." }, request, { status: 400 });
            }
            const { row: existing, unavailable } = await findMine();
            if (unavailable) return json({ error: "Débito automático ainda não disponível. Tente mais tarde." }, request, { status: 503 });
            if (existing && existing.status === "authorized") {
              return json({ error: "Você já tem débito automático ativo.", subscription: publicRow(existing) }, request, { status: 409 });
            }
            const token = await mpToken();
            if (!token) return json({ error: "Mercado Pago não configurado pelo administrador" }, request, { status: 500 });
            if (token.startsWith("TEST-")) return json({ error: "Mercado Pago em modo de teste." }, request, { status: 500 });

            // Assinatura pendente anterior é substituída.
            if (existing) {
              if (existing.mp_preapproval_id) await cancelMpPreapproval(token, existing.mp_preapproval_id).catch(() => false);
              await table().update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", existing.id);
            }

            const amountCents = applyCardFee(plan.price_cents);
            const { data: inserted, error: insErr } = await table()
              .insert({
                owner_id: client.user_id,
                client_id: client.id,
                server_login: (client as any).iptv_login ?? null,
                payer_email: body.payer_email.trim().toLowerCase(),
                screens,
                amount_cents: amountCents,
                status: "pending",
              })
              .select("*")
              .single();
            if (insErr || !inserted) return json({ error: "Falha ao registrar assinatura" }, request, { status: 500 });

            const url = new URL(request.url);
            const portalOrigin = request.headers.get("x-portal-origin") || `${url.protocol}//${url.host}`;
            const todayISO = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
            const created = await createMpPreapproval(token, {
              externalReference: inserted.id,
              payerEmail: inserted.payer_email,
              screens,
              amountCents,
              backUrl: `${portalOrigin}/portal/painel`,
              startDate: subscriptionStartDate((client as any).due_date, todayISO),
            });
            if (!created.ok || !created.preapproval) {
              await table().update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", inserted.id);
              return json({ error: created.error || "Falha no Mercado Pago" }, request, { status: 502 });
            }
            const patch = {
              mp_preapproval_id: created.preapproval.id,
              status: normalizeSubscriptionStatus(created.preapproval.status),
              next_payment_date: created.preapproval.next_payment_date ?? null,
              updated_at: new Date().toISOString(),
            };
            await table().update(patch).eq("id", inserted.id);
            return json({
              ok: true,
              init_point: created.preapproval.init_point ?? null,
              subscription: publicRow({ ...inserted, ...patch }),
            }, request);
          }

          if (action === "cancel") {
            const { row, unavailable } = await findMine();
            if (unavailable || !row) return json({ error: "Nenhum débito automático ativo." }, request, { status: 404 });
            const token = await mpToken();
            if (row.mp_preapproval_id && token) {
              const ok = await cancelMpPreapproval(token, row.mp_preapproval_id);
              if (!ok) return json({ error: "Não foi possível cancelar no Mercado Pago. Tente de novo." }, request, { status: 502 });
            }
            await table().update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", row.id);
            return json({ ok: true, subscription: publicRow({ ...row, status: "cancelled" }) }, request);
          }

          if (action === "change_card") {
            const { row, unavailable } = await findMine();
            if (unavailable || !row?.mp_preapproval_id) return json({ error: "Nenhum débito automático ativo." }, request, { status: 404 });
            const token = await mpToken();
            if (!token) return json({ error: "Mercado Pago não configurado" }, request, { status: 500 });
            const remote = await getMpPreapproval(token, row.mp_preapproval_id);
            if (!remote?.init_point) return json({ error: "Link de troca de cartão indisponível." }, request, { status: 502 });
            return json({ ok: true, init_point: remote.init_point }, request);
          }

          return json({ error: "Ação desconhecida" }, request, { status: 400 });
        } catch (e) {
          return json({ error: (e as Error).message }, request, { status: 500 });
        }
      },
    },
  },
});
