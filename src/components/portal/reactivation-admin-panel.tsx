import { useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  MessageCircle,
  OctagonX,
  Search,
  Send,
  TriangleAlert,
  UserRoundCheck,
  Users,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateBR } from "@/lib/format";
import { portalFetch } from "@/lib/portal-client";
import {
  REACTIVATION_DEFAULT_INTERVAL_SECONDS,
  REACTIVATION_DEFAULT_TEMPLATE,
  REACTIVATION_MAX_BATCH,
  REACTIVATION_MAX_INTERVAL_SECONDS,
  REACTIVATION_MESSAGE_MAX_LENGTH,
  REACTIVATION_MIN_INTERVAL_SECONDS,
  REACTIVATION_TEST_MESSAGE,
  REACTIVATION_WHATSAPP_ACTION,
  buildReactivationClientPayload,
  buildReactivationWhatsAppPayload,
  clampReactivationIntervalSeconds,
  isReactivationCandidate,
  isValidBrazilPhone,
  maskPhone,
  renderReactivationMessage,
} from "@/lib/reactivation";

export type ReactivationAdminClient = {
  id: string;
  name: string;
  phone: string;
  iptv_login: string | null;
  plan_name: string | null;
  due_date: string;
  status: string;
  computed_status: string;
  notes: string | null;
};

type SendState = "pending" | "sending" | "sent" | "error" | "skipped";
type SendResult = { state: SendState; error?: string };

const INPUT_CLASS =
  "h-10 rounded-xl bg-slate-50 text-slate-900 placeholder:text-slate-400 border border-slate-200 px-3 text-xs font-medium shadow-none focus-visible:bg-white focus-visible:border-[#FF5500] focus-visible:ring-2 focus-visible:ring-[#FF5500]/15 [color-scheme:light]";
const TEXTAREA_CLASS =
  "rounded-xl bg-slate-50 text-slate-900 placeholder:text-slate-400 border border-slate-200 px-3 py-2.5 text-xs font-medium shadow-none focus-visible:bg-white focus-visible:border-[#FF5500] focus-visible:ring-2 focus-visible:ring-[#FF5500]/15 [color-scheme:light]";

function adminPost<T>(
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs?: number,
) {
  return portalFetch<T>("/api/public/portal/admin", {
    method: "POST",
    body: JSON.stringify({ action, ...payload }),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
}

const SEND_TIMEOUT_MS = 30_000;

type TestResult = { ok: boolean; message: string };

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ReactivationAdminPanel({
  clients,
  today,
  evolutionConfigured,
  onBack,
}: {
  clients: ReactivationAdminClient[];
  today: string;
  evolutionConfigured: boolean;
  onBack: () => void;
}) {
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [template, setTemplate] = useState(REACTIVATION_DEFAULT_TEMPLATE);
  const [intervalSeconds, setIntervalSeconds] = useState(REACTIVATION_DEFAULT_INTERVAL_SECONDS);
  const [testPhone, setTestPhone] = useState("16997855438");
  const [testMessage, setTestMessage] = useState(REACTIVATION_TEST_MESSAGE);
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Record<string, SendResult>>({});
  const stopRef = useRef(false);

  const candidates = useMemo(
    () =>
      clients
        .filter((client) => isReactivationCandidate(client, today))
        .sort((a, b) => a.due_date.localeCompare(b.due_date)),
    [clients, today],
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return candidates;
    return candidates.filter((client) =>
      `${client.name} ${client.iptv_login ?? ""} ${client.phone}`.toLowerCase().includes(term),
    );
  }, [candidates, search]);

  const selectedClients = useMemo(
    () => candidates.filter((client) => selectedIds.includes(client.id)),
    [candidates, selectedIds],
  );
  const previewClient = selectedClients[0] ?? filtered[0] ?? null;
  const preview = previewClient
    ? renderReactivationMessage(template, previewClient)
    : renderReactivationMessage(template, { id: "", name: "Maria", plan_name: "MENSAL 1 TELA" });

  const sentCount = Object.values(results).filter((r) => r.state === "sent").length;
  const errorCount = Object.values(results).filter((r) => r.state === "error").length;
  const doneCount = Object.values(results).filter(
    (r) => r.state === "sent" || r.state === "error" || r.state === "skipped",
  ).length;

  function toggleClient(id: string, checked: boolean) {
    setSelectedIds((previous) => {
      if (!checked) return previous.filter((item) => item !== id);
      if (previous.includes(id)) return previous;
      if (previous.length >= REACTIVATION_MAX_BATCH) {
        toast.warning(`Limite de ${REACTIVATION_MAX_BATCH} por lote para proteger seu número.`);
        return previous;
      }
      return [...previous, id];
    });
  }

  function selectFirstBatch() {
    setSelectedIds(filtered.slice(0, REACTIVATION_MAX_BATCH).map((client) => client.id));
  }

  async function sendTest() {
    if (!isValidBrazilPhone(testPhone)) {
      const message = "Informe um WhatsApp brasileiro válido para o teste.";
      setTestResult({ ok: false, message });
      toast.error(message);
      return;
    }
    if (!testMessage.trim()) {
      const message = "Escreva a mensagem de teste.";
      setTestResult({ ok: false, message });
      toast.error(message);
      return;
    }
    setSendingTest(true);
    setTestResult(null);
    try {
      // Ação legada conhecida pelo backend Lovable: não cai no fallback
      // same-origin, que não tem credencial administrativa do banco.
      await adminPost(
        REACTIVATION_WHATSAPP_ACTION,
        buildReactivationWhatsAppPayload(testPhone, testMessage),
        SEND_TIMEOUT_MS,
      );
      const message = "Teste enviado pela Evolution. Confira se chegou no celular.";
      setTestResult({ ok: true, message });
      toast.success(message);
    } catch (error) {
      const isTimeout =
        error instanceof DOMException &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      const message = isTimeout
        ? "O envio demorou demais e a tela parou de esperar. A mensagem pode ter sido enviada — confira o celular antes de tentar de novo."
        : error instanceof Error
          ? error.message
          : "Falha ao enviar o teste.";
      setTestResult({ ok: false, message });
      toast.error(message);
    } finally {
      setSendingTest(false);
    }
  }

  async function sendBatch() {
    const batch = selectedClients.slice(0, REACTIVATION_MAX_BATCH);
    const waitSeconds = clampReactivationIntervalSeconds(intervalSeconds);
    setConfirmOpen(false);
    setSending(true);
    stopRef.current = false;
    setResults(
      Object.fromEntries(batch.map((client) => [client.id, { state: "pending" as SendState }])),
    );
    let sent = 0;
    let failed = 0;
    for (let index = 0; index < batch.length; index += 1) {
      const client = batch[index];
      if (stopRef.current) {
        setResults((previous) => ({
          ...previous,
          ...Object.fromEntries(
            batch.slice(index).map((item) => [item.id, { state: "skipped" as SendState }]),
          ),
        }));
        break;
      }
      setResults((previous) => ({ ...previous, [client.id]: { state: "sending" } }));
      try {
        await adminPost(
          REACTIVATION_WHATSAPP_ACTION,
          buildReactivationClientPayload(template, client),
          SEND_TIMEOUT_MS,
        );
        sent += 1;
        setResults((previous) => ({ ...previous, [client.id]: { state: "sent" } }));
      } catch (error) {
        failed += 1;
        const isTimeout =
          error instanceof DOMException &&
          (error.name === "TimeoutError" || error.name === "AbortError");
        setResults((previous) => ({
          ...previous,
          [client.id]: {
            state: "error",
            error: isTimeout
              ? "Tempo esgotado: a mensagem pode ter sido enviada. Não repetido."
              : error instanceof Error
                ? error.message
                : "Falha no envio",
          },
        }));
      }
      if (index < batch.length - 1 && !stopRef.current) {
        await sleep(waitSeconds * 1000);
      }
    }
    setSending(false);
    if (sent > 0) {
      toast.success(`Reativação: ${sent} enviada(s)${failed ? `, ${failed} com erro` : ""}.`);
      setSelectedIds((previous) =>
        previous.filter((id) => !batch.some((client) => client.id === id)),
      );
    } else if (failed > 0) {
      toast.error("Nenhuma mensagem foi enviada. Veja o erro em cada cliente.");
    }
  }

  // Não bloquear pelo evolutionConfigured do snapshot: o backend que monta o
  // snapshot pode estar desatualizado e não trazer o campo, mesmo com a
  // Evolution conectada. Quem valida de verdade é o servidor no envio.
  const canSendBatch = selectedClients.length > 0 && template.trim().length > 0 && !sending;

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl p-3.5 shadow-sm border border-slate-100 flex items-center gap-2.5">
        <button
          type="button"
          onClick={onBack}
          className="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center shrink-0 cursor-pointer"
          aria-label="Voltar ao Painel ADM"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div>
          <h2 className="text-sm font-black text-slate-900">Reativação de ex-clientes</h2>
          <p className="text-[11px] text-slate-500">
            WhatsApp pela Evolution API, em lote pequeno e com intervalo
          </p>
        </div>
      </div>

      {!evolutionConfigured && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex gap-3">
          <TriangleAlert className="h-5 w-5 text-amber-600 shrink-0" />
          <div className="text-xs text-amber-900">
            <p className="font-extrabold">Evolution não reconhecida como configurada nesta tela</p>
            <p className="mt-1">
              Isso pode ser só o painel desatualizado. Você pode tentar enviar mesmo assim — o
              servidor confere a configuração real e mostra o erro aqui se faltar algo. Para
              conferir a instância, abra API e Integrações.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <div className="bg-white rounded-2xl p-3 shadow-sm border border-slate-100 text-center">
          <Users className="h-4 w-4 mx-auto text-[#FF5500]" />
          <p className="text-lg font-black text-slate-900 mt-1">{candidates.length}</p>
          <p className="text-[10px] font-bold text-slate-500 uppercase">Vencidos c/ WhatsApp</p>
        </div>
        <div className="bg-white rounded-2xl p-3 shadow-sm border border-slate-100 text-center">
          <UserRoundCheck className="h-4 w-4 mx-auto text-[#FF5500]" />
          <p className="text-lg font-black text-slate-900 mt-1">{selectedClients.length}</p>
          <p className="text-[10px] font-bold text-slate-500 uppercase">
            No lote (máx. {REACTIVATION_MAX_BATCH})
          </p>
        </div>
        <div className="bg-white rounded-2xl p-3 shadow-sm border border-slate-100 text-center">
          <MessageCircle className="h-4 w-4 mx-auto text-[#FF5500]" />
          <p className="text-lg font-black text-slate-900 mt-1">
            {sentCount}
            {errorCount > 0 ? ` / ${errorCount} erro` : ""}
          </p>
          <p className="text-[10px] font-bold text-slate-500 uppercase">Enviadas</p>
        </div>
      </div>

      <section className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 space-y-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900">1. Enviar teste</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Confirme a chegada no seu celular antes do primeiro lote.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-2">
          <div className="space-y-1.5">
            <Label
              htmlFor="reactivation-test-phone"
              className="text-[11px] font-bold text-slate-700"
            >
              Seu WhatsApp
            </Label>
            <Input
              id="reactivation-test-phone"
              value={testPhone}
              onChange={(event) => setTestPhone(event.target.value)}
              inputMode="tel"
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor="reactivation-test-message"
              className="text-[11px] font-bold text-slate-700"
            >
              Mensagem de teste
            </Label>
            <Textarea
              id="reactivation-test-message"
              value={testMessage}
              onChange={(event) => setTestMessage(event.target.value)}
              rows={2}
              maxLength={REACTIVATION_MESSAGE_MAX_LENGTH}
              className={TEXTAREA_CLASS}
            />
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={sendingTest || sending}
          onClick={() => void sendTest()}
          className="w-full h-10 rounded-2xl font-extrabold"
        >
          {sendingTest ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Send className="h-4 w-4 mr-2" />
          )}
          {sendingTest ? "Enviando teste..." : "Enviar teste"}
        </Button>
        {testResult && (
          <div
            role="status"
            className={
              testResult.ok
                ? "rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 flex gap-2.5"
                : "rounded-2xl border border-red-200 bg-red-50 p-3.5 flex gap-2.5"
            }
          >
            {testResult.ok ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            ) : (
              <XCircle className="h-5 w-5 text-red-600 shrink-0" />
            )}
            <p
              className={
                testResult.ok
                  ? "text-xs font-bold text-emerald-900"
                  : "text-xs font-bold text-red-900"
              }
            >
              {testResult.ok ? "Teste enviado: " : "Erro no teste: "}
              <span className="font-medium">{testResult.message}</span>
            </p>
          </div>
        )}
      </section>

      <section className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 space-y-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900">2. Mensagem de reativação</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Use {"{nome}"}, {"{plano}"}, {"{vencimento}"} e {"{login}"} — trocados por cliente.
          </p>
        </div>
        <Textarea
          value={template}
          onChange={(event) => setTemplate(event.target.value)}
          rows={9}
          maxLength={REACTIVATION_MESSAGE_MAX_LENGTH}
          className={TEXTAREA_CLASS}
          aria-label="Mensagem de reativação"
        />
        <p className="text-[10px] text-slate-400 text-right">
          {template.length}/{REACTIVATION_MESSAGE_MAX_LENGTH}
        </p>
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3.5">
          <p className="text-[10px] font-black uppercase tracking-wider text-emerald-700">
            Prévia{previewClient ? ` — ${previewClient.name}` : ""}
          </p>
          <p className="text-xs text-slate-800 mt-1.5 whitespace-pre-wrap">{preview}</p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="reactivation-interval" className="text-[11px] font-bold text-slate-700">
            Intervalo entre envios (segundos)
          </Label>
          <Input
            id="reactivation-interval"
            type="number"
            min={REACTIVATION_MIN_INTERVAL_SECONDS}
            max={REACTIVATION_MAX_INTERVAL_SECONDS}
            value={intervalSeconds}
            onChange={(event) =>
              setIntervalSeconds(clampReactivationIntervalSeconds(event.target.value))
            }
            className={`${INPUT_CLASS} w-20 h-8`}
          />
          <span className="text-[10px] text-slate-400">
            entre {REACTIVATION_MIN_INTERVAL_SECONDS} e {REACTIVATION_MAX_INTERVAL_SECONDS}s
          </span>
        </div>
      </section>

      <section className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 space-y-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900">3. Escolher ex-clientes</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Lista do banco local do portal (telefone e vencimento cadastrados aqui). Pode divergir
            do servidor IPTV — confira antes de cobrar ou prometer reativação.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar nome, login ou telefone..."
              className={`${INPUT_CLASS} pl-9`}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={selectFirstBatch}
            disabled={sending}
          >
            Selecionar {Math.min(REACTIVATION_MAX_BATCH, filtered.length)} primeiros
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setSelectedIds([])}
            disabled={sending || selectedIds.length === 0}
          >
            Limpar
          </Button>
        </div>

        <div className="max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-1.5 space-y-1">
          {filtered.map((client) => {
            const checked = selectedIds.includes(client.id);
            const result = results[client.id];
            return (
              <label
                key={client.id}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-white cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={sending}
                  onChange={(event) => toggleClient(client.id, event.target.checked)}
                  className="accent-[#FF5500] shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-bold text-slate-800 truncate">
                    {client.name}
                    {client.iptv_login ? ` · ${client.iptv_login}` : ""}
                  </span>
                  <span className="block text-[10px] text-slate-500 truncate">
                    {maskPhone(client.phone)} · {client.plan_name || "sem plano"} · venceu{" "}
                    {formatDateBR(client.due_date)}
                  </span>
                  {result?.error && (
                    <span className="block text-[10px] text-rose-600 mt-0.5">{result.error}</span>
                  )}
                </span>
                {result?.state === "sending" && (
                  <Loader2 className="h-4 w-4 animate-spin text-[#FF5500] shrink-0" />
                )}
                {result?.state === "sent" && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                )}
                {result?.state === "error" && (
                  <XCircle className="h-4 w-4 text-rose-600 shrink-0" />
                )}
                {result?.state === "skipped" && (
                  <span className="text-[9px] font-bold text-slate-400 shrink-0">PULADO</span>
                )}
              </label>
            );
          })}
          {filtered.length === 0 && (
            <p className="text-xs text-slate-500 text-center py-6">
              Nenhum ex-cliente vencido com WhatsApp válido nesta busca.
            </p>
          )}
        </div>

        {sending ? (
          <div className="space-y-2">
            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-[#FF5500] transition-all"
                style={{
                  width: `${selectedClients.length ? (doneCount / selectedClients.length) * 100 : 0}%`,
                }}
              />
            </div>
            <p className="text-[11px] text-slate-500 text-center">
              Enviando {doneCount} de {selectedClients.length} — mantenha esta tela aberta.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                stopRef.current = true;
              }}
              className="w-full h-11 rounded-2xl border-rose-200 text-rose-600 font-extrabold"
            >
              <OctagonX className="h-4 w-4 mr-2" />
              Parar após o envio atual
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            disabled={!canSendBatch}
            onClick={() => setConfirmOpen(true)}
            className="w-full h-11 rounded-2xl bg-[#FF5500] hover:bg-[#E04B00] text-white font-extrabold"
          >
            <Send className="h-4 w-4 mr-2" />
            Revisar e enviar para {selectedClients.length}{" "}
            {selectedClients.length === 1 ? "ex-cliente" : "ex-clientes"}
          </Button>
        )}
      </section>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md rounded-3xl">
          <DialogHeader>
            <DialogTitle>Confirmar reativação?</DialogTitle>
            <DialogDescription>
              {selectedClients.length}{" "}
              {selectedClients.length === 1 ? "ex-cliente receberá" : "ex-clientes receberão"} a
              mensagem no WhatsApp, um por vez, com{" "}
              {clampReactivationIntervalSeconds(intervalSeconds)}s de intervalo. Quem já recebeu
              neste lote não recebe de novo se você parar no meio.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 max-h-56 overflow-y-auto">
            <p className="text-xs text-slate-700 whitespace-pre-wrap">{preview}</p>
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Voltar
            </Button>
            <Button
              type="button"
              onClick={() => void sendBatch()}
              className="bg-[#FF5500] hover:bg-[#E04B00] text-white font-extrabold"
            >
              <CheckCircle2 className="h-4 w-4 mr-2" />
              Enviar agora
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
