import { createFileRoute } from "@tanstack/react-router";
import { portalCorsHeaders, portalOptions } from "@/lib/portal-cors";

function json(data: unknown, request: Request, init?: ResponseInit) {
  return Response.json(data, { ...init, headers: { "Cache-Control": "no-store", ...portalCorsHeaders(request), ...(init?.headers ?? {}) } });
}

export const Route = createFileRoute("/api/public/portal/me")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => portalOptions(request),
      GET: async ({ request }) => {
        try {
          const auth = request.headers.get("authorization");
          const token = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
          const portalAdmin = await import("@/lib/portal-admin.server");
          const xPortalToken = portalAdmin.extractPortalToken(request);
          if (xPortalToken.startsWith("adm.")) {
            const admin = portalAdmin.verifyAdminToken(xPortalToken);
            if (!admin) return json({ error: "Sessão administrativa inválida" }, request, { status: 401 });
            const adminPayload = await portalAdmin.getAdminMePayload(admin);
            return json(adminPayload, request);
          }

          if (!token) return json({ error: "Sessão inválida" }, request, { status: 401 });

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          // 1. Tenta buscar direto via RPC SECURITY DEFINER (ignora RLS, 1 round-trip)
          try {
            const { data: rpcData, error: rpcError } = await (supabaseAdmin.rpc as any)("portal_get_session", { _token: token });
            if (!rpcError && rpcData && typeof rpcData === "object" && (rpcData as any).client) {
              if (!(rpcData as any).store_products || (rpcData as any).store_products.length === 0) {
                const { data: prods } = await supabaseAdmin
                  .from("store_products")
                  .select("id,key,label,sale_cents,duration_days,emoji,gradient,sort_order,image_url")
                  .eq("active", true)
                  .order("sort_order", { ascending: true });
                if (prods && prods.length > 0) {
                  (rpcData as any).store_products = prods.map((p) => ({
                    id: p.key || p.id,
                    label: p.label,
                    price_cents: p.sale_cents,
                    emoji: p.emoji ?? "🛒",
                    gradient: p.gradient ?? "from-emerald-500 to-teal-600",
                    image_url: p.image_url ?? null,
                  }));
                }
              }
              // RBOYS é a fonte oficial do vencimento: sincroniza (best-effort,
              // com cache) e exibe a data sincronizada. Falha do servidor
              // mantém a data local, sem quebrar o portal.
              try {
                const c: any = (rpcData as any).client;
                if (c?.iptv_login && c?.user_id) {
                  const { syncDueDatesFromServer } = await import("@/lib/due-date-sync.server");
                  const res = await syncDueDatesFromServer(c.user_id, { onlyLogin: c.iptv_login });
                  if (res.updated > 0 && c.id) {
                    const { data: fresh } = await supabaseAdmin.from("clients").select("due_date,status").eq("id", c.id).maybeSingle();
                    if (fresh?.due_date) { c.due_date = fresh.due_date; if (fresh.status) c.status = fresh.status; }
                  }
                }
              } catch { /* mantém data local */ }
              return json(rpcData, request);
            }
          } catch (rpcEx) {
            console.warn("[portal me rpc fallback]", rpcEx);
          }

          const portal = await import("@/integrations/portal/session.server");
          const client = await portal.getSessionFromRequest(request);
          if (!client) return json({ error: "Sessão inválida" }, request, { status: 401 });

          // Sincroniza vencimento com o RBOYS (fonte oficial), best-effort.
          try {
            if ((client as any).iptv_login && client.user_id) {
              const { syncDueDatesFromServer } = await import("@/lib/due-date-sync.server");
              const res = await syncDueDatesFromServer(client.user_id, { onlyLogin: (client as any).iptv_login });
              if (res.updated > 0) {
                const { data: fresh } = await supabaseAdmin.from("clients").select("due_date,status").eq("id", client.id).maybeSingle();
                if (fresh?.due_date) { (client as any).due_date = fresh.due_date; if (fresh.status) (client as any).status = fresh.status; }
              }
            }
          } catch { /* mantém data local */ }

          const { data: clientRow } = await supabaseAdmin.from("clients").select("allowed_plan_ids").eq("id", client.id).maybeSingle();
          const allowedIds = (clientRow?.allowed_plan_ids ?? []) as string[];

          let plansQuery = supabaseAdmin.from("plans").select("id,name,price_cents,duration_days,active").eq("user_id", client.user_id).eq("active", true).order("duration_days", { ascending: true });
          if (allowedIds.length > 0) plansQuery = plansQuery.in("id", allowedIds);

          const [paymentsRes, planRes, serverRes, referralsRes, settingsRes, plansRes, updatesRes, storeProductsRes] = await Promise.allSettled([
            supabaseAdmin.from("payments").select("id,amount_cents,paid_at,method").eq("client_id", client.id).order("paid_at", { ascending: false }).limit(50),
            client.plan_id ? supabaseAdmin.from("plans").select("id,name,price_cents,duration_days").eq("id", client.plan_id).maybeSingle() : Promise.resolve({ data: null }),
            client.server_id ? supabaseAdmin.from("servers").select("id,name").eq("id", client.server_id).maybeSingle() : Promise.resolve({ data: null }),
            supabaseAdmin.from("clients").select("id,name,due_date,status").eq("referred_by", client.id),
            supabaseAdmin.from("settings").select("referral_reward_days,referral_enabled,app_android_url,app_ios_url,updates_movies_text,updates_series_text,updates_movies_updated_at,updates_series_updated_at,updates_games_text,updates_games_updated_at").eq("user_id", client.user_id).maybeSingle(),
            plansQuery,
            supabaseAdmin.from("content_updates").select("id,kind,title,description,image_url,created_at").eq("user_id", client.user_id).order("created_at", { ascending: false }).limit(100),
            supabaseAdmin.from("store_products").select("id,key,label,sale_cents,duration_days,emoji,gradient,sort_order,image_url").eq("active", true).order("sort_order", { ascending: true }),
          ]);

          const payments = paymentsRes.status === "fulfilled" ? (paymentsRes.value.data as any[] ?? []) : [];
          const plan = planRes.status === "fulfilled" ? (planRes.value.data ?? null) : null;
          const server = serverRes.status === "fulfilled" ? (serverRes.value.data ?? null) : null;
          const referrals = referralsRes.status === "fulfilled" ? (referralsRes.value.data as any[] ?? []) : [];
          const settings = settingsRes.status === "fulfilled" ? (settingsRes.value.data ?? null) : null;
          const plans = plansRes.status === "fulfilled" ? (plansRes.value.data as any[] ?? []) : [];
          const updates = updatesRes.status === "fulfilled" ? (updatesRes.value.data as any[] ?? []) : [];
          const rawStoreProds = storeProductsRes.status === "fulfilled" ? (storeProductsRes.value.data as any[] ?? []) : [];
          const storeProducts = rawStoreProds.map((p) => ({
            id: p.key || p.id,
            label: p.label,
            price_cents: p.sale_cents,
            emoji: p.emoji ?? "🛒",
            gradient: p.gradient ?? "from-emerald-500 to-teal-600",
            image_url: p.image_url ?? null,
          }));

          const referralsPaidIds = new Set<string>();
          if (referrals && referrals.length > 0) {
            const ids = referrals.map((r) => r.id);
            const { data: paid } = await supabaseAdmin.from("payments").select("client_id").in("client_id", ids);
            (paid ?? []).forEach((p) => referralsPaidIds.add(p.client_id));
          }

          return json({
            client: {
              id: client.id,
              name: client.name,
              phone: client.phone,
              due_date: client.due_date,
              status: client.status,
              price_cents: client.price_cents,
              points: client.points ?? 1,
              iptv_login: client.iptv_login,
              iptv_password: client.iptv_password,
              referral_code: client.referral_code,
              bonus_days: client.bonus_days,
            },
            plan,
            server,
            payments: payments ?? [],
            referrals: (referrals ?? []).map((r) => ({
              ...r,
              paid: referralsPaidIds.has(r.id),
            })),
            settings: settings ?? { referral_reward_days: 30, referral_enabled: true },
            plans: plans ?? [],
            updates: updates ?? [],
            store_products: storeProducts ?? [],
          }, request);
        } catch (e) {
          return json({ error: (e as Error).message }, request, { status: 500 });
        }
      },
    },
  },
});
