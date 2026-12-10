import { useEffect, useId, useState, type ComponentType, type ReactNode } from "react";
import { FaInstagram, FaLinkedinIn } from "react-icons/fa";
import { FiArrowUpRight, FiCheck, FiClock, FiCopy, FiMail, FiUser } from "react-icons/fi";
import { EMAIL_CONTATTI, INSTAGRAM_DIRECT, LINKEDIN_PAGINA, mailtoContatti } from "@/config/contatti";

type Variante = "scuro" | "chiaro";
type Tema = {
  box: string;
  titolo: string;
  eyebrow: string;
  testo: string;
  tile: string;
  tileIcona: string;
  tileSub: string;
  ring: string;
  link: string;
};

/** "scuro": fascia tortora che risalta sulle pagine chiare. "chiaro": riquadro da usare accanto ad altre fasce scure. */
const TEMI: Record<Variante, Tema> = {
  scuro: {
    box: "bg-[#46403a] text-[#f4efe8] shadow-[0_18px_40px_-24px_rgba(42,37,33,0.55)]",
    titolo: "text-[#f4efe8]!",
    eyebrow: "text-ochre",
    testo: "text-[#d6cdc2]",
    tile: "bg-white/5 border-white/15 text-[#f4efe8]! hover:text-[#f4efe8]! hover:bg-white/10 hover:border-ochre",
    tileIcona: "bg-white/10 text-[#f4efe8]",
    tileSub: "text-[#d6cdc2]",
    ring: "border-white/10",
    link: "hover:text-ochre",
  },
  chiaro: {
    box: "bg-(--color-surface) text-(--color-text) border border-(--color-border) shadow-(--shadow-soft)",
    titolo: "text-(--color-text)!",
    eyebrow: "text-(--color-primary)",
    testo: "text-(--color-muted)",
    tile: "bg-(--color-bg) border-(--color-border) text-(--color-text)! hover:text-(--color-text)! hover:border-ochre",
    tileIcona: "bg-(--color-surface) text-(--color-text) border border-(--color-border)",
    tileSub: "text-(--color-muted)",
    ring: "border-(--color-border)",
    link: "hover:text-(--color-primary)",
  },
};

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ochre";

function Canale({
  href,
  icona: Icona,
  titolo,
  sottotitolo,
  primario,
  tema,
}: {
  href: string;
  icona: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  titolo: string;
  sottotitolo: ReactNode;
  primario?: boolean;
  tema: Tema;
}) {
  const esterno = !href.startsWith("mailto:");
  return (
    <li className="mb-0!">
      <a
        href={href}
        {...(esterno ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        className={`group flex h-full min-h-16 no-underline! items-center gap-3.5 rounded-lg border px-4 py-3 transition duration-200 hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${focus} ${
          primario ? "bg-ochre border-ochre text-on-ochre! hover:text-on-ochre! hover:bg-ochre-hover hover:border-ochre-hover" : tema.tile
        }`}
      >
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
            primario ? "bg-on-ochre/10 text-on-ochre" : tema.tileIcona
          }`}
        >
          <Icona className="h-4.5 w-4.5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[15px] font-semibold">{titolo}</span>
          <span className={`mt-0.5 block truncate text-[13px] ${primario ? "text-on-ochre/75" : tema.tileSub}`}>
            {sottotitolo}
          </span>
        </span>
        <FiArrowUpRight
          className="h-4 w-4 shrink-0 opacity-60 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100 motion-reduce:transition-none"
          aria-hidden
        />
        {esterno && <span className="sr-only"> (si apre in una nuova scheda)</span>}
      </a>
    </li>
  );
}

/**
 * Riquadro "parla con una persona": email al supporto, messaggio diretto su Instagram, pagina LinkedIn.
 * `argomento` finisce nell'oggetto dell'email. Le colonne dei canali seguono la larghezza del riquadro
 * (container query), così funziona sia a tutta pagina sia in una colonna laterale.
 * Il `!` su colori, misure e margini serve: index.css ha regole globali fuori dai layer (h2, a, ul, li)
 * che altrimenti prevalgono sulle utility di Tailwind.
 */
export function ParlaConNoi({
  argomento,
  livello = "h2",
  variante = "scuro",
  className = "",
}: {
  argomento?: string;
  /** Livello del titolo, per rispettare la gerarchia della pagina che lo ospita. */
  livello?: "h2" | "h3";
  variante?: Variante;
  className?: string;
}) {
  const titoloId = useId();
  const Titolo = livello;
  const tema = TEMI[variante];
  const [copia, setCopia] = useState<"idle" | "ok" | "errore">("idle");

  useEffect(() => {
    if (copia === "idle") return;
    const t = window.setTimeout(() => setCopia("idle"), 3000);
    return () => window.clearTimeout(t);
  }, [copia]);

  const copiaIndirizzo = async () => {
    try {
      await navigator.clipboard.writeText(EMAIL_CONTATTI);
      setCopia("ok");
    } catch {
      setCopia("errore");
    }
  };

  return (
    <section
      aria-labelledby={titoloId}
      className={`@container relative isolate overflow-hidden rounded-lg p-6 sm:p-8 ${tema.box} ${className}`}
    >
      <div className="absolute inset-x-0 top-0 h-1 bg-ochre" aria-hidden="true" />
      <div
        className={`pointer-events-none absolute -right-20 -top-24 -z-10 aspect-square w-64 rounded-full border ${tema.ring}`}
        aria-hidden="true"
      />

      <div className="flex flex-col gap-5 @lg:flex-row @lg:items-start">
        <div
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-ochre text-on-ochre text-2xl font-bold shadow-sm"
          style={{ fontFamily: "var(--font-brand)" }}
          aria-hidden="true"
        >
          J
        </div>
        <div className="min-w-0">
          <p className={`text-[11px] font-bold uppercase tracking-[0.16em] ${tema.eyebrow}`}>Parla con noi</p>
          <Titolo
            id={titoloId}
            className={`mt-1.5 text-2xl! sm:text-[1.75rem]! font-medium! leading-tight tracking-tight ${tema.titolo}`}
            style={{ fontFamily: "var(--font-serif)" }}
          >
            Preferisci parlarne con una persona?
          </Titolo>
          <p className={`mt-2 max-w-prose text-[15px] font-light leading-relaxed ${tema.testo}`}>
            Per un dubbio sulla configurazione, sulla riservatezza dei dati o sul piano più adatto al tuo studio,
            scrivici dal canale che preferisci.
          </p>
          <ul className={`mt-3 mb-0! flex flex-wrap gap-x-5 gap-y-1.5 text-sm ${tema.testo}`}>
            <li className="mb-0! inline-flex items-center gap-1.5">
              <FiUser className="h-4 w-4 text-ochre" aria-hidden />
              Risponde una persona, non un bot
            </li>
            <li className="mb-0! inline-flex items-center gap-1.5">
              <FiClock className="h-4 w-4 text-ochre" aria-hidden />
              Di norma entro un giorno lavorativo
            </li>
          </ul>
        </div>
      </div>

      <ul className="mt-6 mb-0! grid gap-3 @xl:grid-cols-3">
        <Canale
          href={mailtoContatti(argomento)}
          icona={FiMail}
          titolo="Scrivi un'email"
          sottotitolo={EMAIL_CONTATTI}
          primario
          tema={tema}
        />
        <Canale href={INSTAGRAM_DIRECT} icona={FaInstagram} titolo="Instagram" sottotitolo="Messaggio diretto" tema={tema} />
        <Canale href={LINKEDIN_PAGINA} icona={FaLinkedinIn} titolo="LinkedIn" sottotitolo="Pagina di Jurio" tema={tema} />
      </ul>

      <p className={`mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] ${tema.testo}`}>
        <span>Il programma di posta non si apre?</span>
        <button
          type="button"
          onClick={copiaIndirizzo}
          className={`inline-flex items-center gap-1.5 rounded-sm font-semibold underline decoration-ochre decoration-2 underline-offset-4 ${tema.link} ${focus}`}
        >
          {copia === "ok" ? <FiCheck className="h-3.5 w-3.5" aria-hidden /> : <FiCopy className="h-3.5 w-3.5" aria-hidden />}
          {copia === "ok" ? "Indirizzo copiato" : "Copia l'indirizzo"}
        </button>
        <span role="status" aria-live="polite" className={copia === "errore" ? "" : "sr-only"}>
          {copia === "ok" && `${EMAIL_CONTATTI} copiato negli appunti`}
          {copia === "errore" && `Copia non riuscita: l'indirizzo è ${EMAIL_CONTATTI}`}
        </span>
      </p>
    </section>
  );
}
