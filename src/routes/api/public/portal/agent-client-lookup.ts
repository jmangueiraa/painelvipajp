import { createFileRoute } from "@tanstack/react-router";

/**
 * POST /api/public/portal/agent-client-lookup
 * Identifica se o número de WhatsApp já é cliente (agente Dify na Evolution).
 * Header obrigatório: x-agent-secret (AGENT_LOOKUP_SECRET).
 * Body: { remoteJid?: string, phone?: string }
 * Resposta mínima: is_client, first_name, accounts (login mascarado, plano,
 * vencimento, status), summary. Nunca retorna senha nem telefone.
 */
export const Route = createFileRoute("/api/public/portal/agent-client-lookup")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = (await request.json().catch(() => ({}))) as {
            remoteJid?: string;
            phone?: string;
          };
          const auth = request.headers.get("authorization");
          const secretHeader =
            request.headers.get("x-agent-secret") ??
            (auth?.startsWith("Bearer ") ? auth.slice(7) : null);
          const ip =
            request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            request.headers.get("cf-connecting-ip") ||
            "unknown";
          const { handleAgentClientLookup, realAgentLookupDeps } = await import(
            "@/lib/agent-client-lookup.server"
          );
          const { status, body: result } = await handleAgentClientLookup(
            {
              secretHeader,
              phone: body.phone ?? null,
              remoteJid: body.remoteJid ?? null,
              ip,
            },
            await realAgentLookupDeps(),
          );
          return Response.json(result, {
            status,
            headers: { "Cache-Control": "no-store" },
          });
        } catch {
          return Response.json(
            { error: "Falha na consulta." },
            { status: 500, headers: { "Cache-Control": "no-store" } },
          );
        }
      },
    },
  },
});
