import { useEffect, useState } from "react";
import { X, Download, Smartphone } from "lucide-react";

const DISMISSED_KEY = "ajp_app_popup_dismissed_at";
const DISMISS_DAYS = 7;

function isAndroid() {
  return /Android/i.test(window.navigator.userAgent);
}

function isInstalledApp() {
  return (
    window.matchMedia?.("(display-mode: fullscreen)").matches ||
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: minimal-ui)").matches
  );
}

function wasDismissedRecently() {
  try {
    const at = Number(window.localStorage.getItem(DISMISSED_KEY) || 0);
    return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

/**
 * Popup que anuncia o aplicativo Android AJP VIP na tela de acesso do portal.
 * Só aparece para Android fora do app instalado, e respeita o "agora não"
 * por 7 dias para não incomodar o cliente a cada acesso.
 */
export function AppDownloadPopup() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!isAndroid() || isInstalledApp() || wasDismissedRecently()) return;
    const timer = window.setTimeout(() => setOpen(true), 900);
    return () => window.clearTimeout(timer);
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      /* noop */
    }
    setOpen(false);
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Baixe o aplicativo AJP VIP"
      onClick={dismiss}
    >
      <div
        className="relative w-full max-w-sm rounded-3xl bg-[#111111] p-6 text-center shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label="Fechar"
          className="absolute right-4 top-4 rounded-full p-1 text-slate-400 transition-colors hover:text-white"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-b from-[#FF7A00] to-[#E10600] text-4xl">
          🦊
        </div>

        <h2 className="mt-4 text-xl font-extrabold text-white">
          Novo app <span className="text-[#FF5500]">AJP VIP</span>!
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-300">
          Acesse seu plano, vencimento e renovação direto pelo aplicativo, sem
          abrir o navegador. Baixe agora, é rapidinho!
        </p>

        <a
          href="/baixar"
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#FF5500] px-4 py-3.5 text-base font-bold text-white shadow-md shadow-orange-500/25 transition-all hover:bg-[#E04B00] active:scale-[0.99]"
        >
          <Download className="h-5 w-5" />
          Baixar o aplicativo
        </a>

        <button
          type="button"
          onClick={dismiss}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-400 transition-colors hover:text-white"
        >
          <Smartphone className="h-4 w-4" />
          Agora não, continuar no navegador
        </button>
      </div>
    </div>
  );
}
