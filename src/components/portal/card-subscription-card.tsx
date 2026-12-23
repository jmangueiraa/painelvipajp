import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Loader2, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { brl, formatDateBR } from "@/lib/format";
import { portalFetch } from "@/lib/portal-client";
import { CARD_SUBSCRIPTION_PLANS, applyCardFee } from "@/lib/card-subscription";

type Subscription = {
  id: string;
  status: string;
  screens: number;
  amount_cents: number;
  payer_email: string;
  next_payment_date: string | null;
  last_charge_status: string | null;
  failure_count: number;
} | null;

type StatusResponse = { ok: boolean; available: boolean; subscription: Subscription };

export function CardSubscriptionCard({ currentScreens }: { currentScreens?: number | null }) {
  const qc = useQueryClient();
  const [screens, setScreens] = useState<number>(
    CARD_SUBSCRIPTION_PLANS.some((p) => p.screens === currentScreens) ? Number(currentScreens) : 1,
  );
  const [email, setEmail] = useState("");

  const query = useQuery({
    queryKey: ["card-subscription"],
    queryFn: () =>
      portalFetch<StatusResponse>("/api/public/portal/card-subscription", {
        method: "POST",
        body: JSON.stringify({ action: "status" }),
      }),
    retry: false,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["card-subscription"] });

  const create = useMutation({
    mutationFn: () =>
      portalFetch<{ ok: boolean; init_point: string | null }>("/api/public/portal/card-subscription", {
        method: "POST",
        body: JSON.stringify({ action: "create", screens, payer_email: email.trim() }),
      }),
    onSuccess: (res) => {
      void invalidate();
      if (res.init_point) {
        toast.success("Redirecionando para o Mercado Pago para cadastrar o cartão…");
        window.location.href = res.init_point;
      } else {
        toast.success("Assinatura criada.");
      }
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível ativar o débito automático."),
  });

  const cancel = useMutation({
    mutationFn: () =>
      portalFetch("/api/public/portal/card-subscription", {
        method: "POST",
        body: JSON.stringify({ action: "cancel" }),
      }),
    onSuccess: () => {
      toast.success("Débito automático cancelado. Você continua pagando no Pix quando vencer.");
      void invalidate();
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível cancelar."),
  });

  const changeCard = useMutation({
    mutationFn: () =>
      portalFetch<{ ok: boolean; init_point: string }>("/api/public/portal/card-subscription", {
        method: "POST",
        body: JSON.stringify({ action: "change_card" }),
      }),
    onSuccess: (res) => {
      if (res.init_point) window.location.href = res.init_point;
    },
    onError: (e: Error) => toast.error(e.message || "Não foi possível abrir a troca de cartão."),
  });

  if (query.isLoading || query.data?.available === false) return null;
  const sub = query.data?.subscription ?? null;
  const plan = CARD_SUBSCRIPTION_PLANS.find((p) => p.screens === screens) ?? CARD_SUBSCRIPTION_PLANS[0];

  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 space-y-3">
      <div className="flex items-center gap-2">
        <CreditCard className="h-5 w-5 text-[#FF5500]" />
        <h2 className="text-sm font-extrabold text-slate-900">Débito automático no cartão</h2>
        {sub && (
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
              sub.status === "authorized"
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-amber-50 text-amber-700 border border-amber-200"
            }`}
          >
            {sub.status === "authorized" ? "Ativo" : sub.status === "paused" ? "Pausado" : "Aguardando cartão"}
          </span>
        )}
      </div>

      {sub ? (
        <>
          <p className="text-xs text-slate-600">
            {sub.screens} tela(s) · {brl(sub.amount_cents)}/mês no cartão
            {sub.next_payment_date ? ` · próximo débito em ${formatDateBR(sub.next_payment_date)}` : ""}
          </p>
          {sub.last_charge_status === "rejected" && (
            <p className="text-xs font-semibold text-rose-600">
              A última cobrança foi recusada. Troque o cartão ou pague no Pix para não ficar sem acesso.
            </p>
          )}
          {sub.status === "pending" && (
            <p className="text-xs text-slate-500">
              Falta concluir o cadastro do cartão no Mercado Pago para ativar.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={changeCard.isPending}
              onClick={() => changeCard.mutate()}
              className="flex items-center gap-1.5 bg-slate-900 text-white text-xs font-bold px-4 py-2.5 rounded-xl disabled:opacity-60 cursor-pointer"
            >
              {changeCard.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {sub.status === "pending" ? "Concluir cadastro do cartão" : "Trocar cartão"}
            </button>
            <button
              type="button"
              disabled={cancel.isPending}
              onClick={() => {
                if (window.confirm("Cancelar o débito automático? Seu acesso continua até o vencimento atual.")) cancel.mutate();
              }}
              className="flex items-center gap-1.5 bg-white text-rose-600 border border-rose-200 text-xs font-bold px-4 py-2.5 rounded-xl disabled:opacity-60 cursor-pointer"
            >
              {cancel.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
              Cancelar débito automático
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-slate-600">
            Todo mês o valor é debitado sozinho e seu acesso renova sem você precisar lembrar.
            O cartão fica guardado no Mercado Pago, não aqui. Cancele quando quiser.
          </p>
          <div className="grid grid-cols-3 gap-2">
            {CARD_SUBSCRIPTION_PLANS.map((p) => (
              <button
                key={p.screens}
                type="button"
                onClick={() => setScreens(p.screens)}
                className={`rounded-xl border px-2 py-2.5 text-center cursor-pointer ${
                  screens === p.screens ? "border-[#FF5500] bg-orange-50" : "border-slate-200 bg-white"
                }`}
              >
                <span className="block text-xs font-extrabold text-slate-900">{p.label}</span>
                <span className="block text-[11px] text-slate-500">{brl(applyCardFee(p.price_cents))}/mês</span>
              </button>
            ))}
          </div>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Seu e-mail (o mesmo da conta Mercado Pago)"
            className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#FF5500]"
          />
          <button
            type="button"
            disabled={create.isPending || !email.trim()}
            onClick={() => create.mutate()}
            className="w-full flex items-center justify-center gap-2 bg-[#FF5500] hover:bg-[#E04B00] text-white text-sm font-bold px-4 py-3 rounded-xl disabled:opacity-60 cursor-pointer"
          >
            {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
            Ativar débito automático · {brl(applyCardFee(plan.price_cents))}/mês
          </button>
          <p className="text-[11px] text-slate-400">
            Valor com a taxa do cartão já incluída, igual ao pagamento avulso no cartão.
            A primeira cobrança cai no seu vencimento atual.
          </p>
        </>
      )}
    </div>
  );
}
