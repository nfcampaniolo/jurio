import type { DeepAnalysisSession, PrecedenteReperito } from "../hooks/types";

/** Intestazioni che il modello a volte ripete all'inizio di una voce. */
const HEADINGS = /(?:Argomentazioni e Rischi Operativi|Punti di Forza dell['’]Azione|Rischi ed Eccezioni Avverse|Conclusioni Operative)[:\s]*/gi;
const GROUP = /\(([^()]*)\)|\[([^[\]]*)\]/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUrl = (value: string) => /^https?:\/\/\S+$/i.test(value);

/** Solo identificativi e URL: un trattino non basta, "(art. 545-bis c.p.p.)" è testo del report. */
function isReference(token: string, knownIds: ReadonlySet<string>): boolean {
  return knownIds.has(token) || isUrl(token) || UUID.test(token)
    || (/^[A-Za-z0-9_-]{16,}$/.test(token) && /\d/.test(token) && /[A-Za-z]/.test(token));
}

/** Separa il testo leggibile dai riferimenti alle fonti scritti tra parentesi. */
export function parseReferences(
  text: string | undefined | null,
  fonti: PrecedenteReperito[]
): { cleanText: string; rawRefs: string[] } {
  if (!text) return { cleanText: "", rawRefs: [] };
  const knownIds = new Set(fonti.map((fonte) => fonte.id));
  const refs = new Set<string>();

  const cleaned = text.replace(HEADINGS, "").replace(GROUP, (match: string, round?: string, square?: string) => {
    // Il punto e virgola senza spazio fa parte degli URL di Normattiva ("1942-03-16;262").
    const tokens = (round ?? square ?? "").split(/,\s*|;\s+/).map((token) => token.trim()).filter(Boolean);
    const found = tokens.filter((token) => isReference(token, knownIds));
    if (found.length === 0) return match;
    found.forEach((token) => refs.add(token));
    const rest = tokens.filter((token) => !isReference(token, knownIds));
    return rest.length ? `(${rest.join(", ")})` : "";
  });

  return {
    cleanText: cleaned.replace(/\s+([.,;:])/g, "$1").replace(/\s+/g, " ").trim(),
    rawRefs: Array.from(refs),
  };
}

export type MappedRef =
  | { type: "web"; url: string; label: string; id: string }
  | { type: "interna"; id: string };

export function mapReferences(rawRefs: string[], fonti: PrecedenteReperito[]): MappedRef[] {
  return rawRefs.flatMap((ref): MappedRef[] => {
    if (isUrl(ref)) {
      try {
        return [{ type: "web", url: ref, label: new URL(ref).hostname.replace("www.", ""), id: ref }];
      } catch {
        return [];
      }
    }
    const found = fonti.find((fonte) => fonte.id === ref);
    if (!found) return [];
    return found.fonte === "web"
      ? [{ type: "web", url: found.id, label: "Fonte Web", id: found.id }]
      : [{ type: "interna", id: found.id }];
  });
}

type NodoMappa = NonNullable<NonNullable<DeepAnalysisSession["mappaConcettuale"]>["nodes"]>[number];

/** Completa gli estremi con i dati della mappa: le sessioni salvate in passato non li hanno nella fonte. */
export function completaFonte(fonte: PrecedenteReperito, nodi: NodoMappa[] = []): PrecedenteReperito {
  const nodo = nodi.find((item) => item.sourceId === fonte.id || item.id === fonte.id);
  const dati = nodo?.metadata ?? {};
  const testo = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const numeroProvvedimento = fonte.numeroProvvedimento ?? testo(dati.numero_sentenza);
  const dataSentenza = fonte.dataSentenza ?? testo(dati.dataSentenza);
  const anno = fonte.anno ?? Number((dataSentenza ?? numeroProvvedimento ?? "").match(/((?:19|20)\d{2})$/)?.[1] ?? 0);
  return {
    ...fonte,
    titolo: fonte.titolo ?? nodo?.label,
    organo: fonte.organo ?? testo(dati.organo_giudicante),
    sezione: fonte.sezione ?? testo(dati.sezione),
    numeroProvvedimento,
    dataSentenza,
    anno: anno || undefined,
    massimaUfficiale: fonte.massimaUfficiale ?? testo(dati.massima),
  };
}

export interface VoceFonte {
  numero: number;
  id: string;
  descrizione: string;
  url: string;
}

function descriviFonte(fonte: PrecedenteReperito): string {
  if (fonte.fonte === "interna" && fonte.organo) {
    return [
      fonte.organo,
      fonte.sezione,
      fonte.numeroProvvedimento ? `n. ${fonte.numeroProvvedimento}` : "",
      fonte.dataSentenza,
    ].filter(Boolean).join(", ");
  }
  return fonte.titolo || (fonte.fonte === "web" ? "Fonte web" : "Fonte");
}

/** Elenco numerato delle fonti non escluse, senza doppioni: i numeri sono quelli usati nel PDF e nel testo copiato. */
export function elencoFonti(session: DeepAnalysisSession): VoceFonte[] {
  const nodi = session.mappaConcettuale?.nodes;
  const uniche = new Map<string, PrecedenteReperito>();
  const { orientamentoFavorevole, orientamentoContrario } = session.mappaDialettica ?? {};
  for (const fonte of [...(orientamentoFavorevole?.fonti ?? []), ...(orientamentoContrario?.fonti ?? [])]) {
    if (!fonte.escluso && !uniche.has(fonte.id)) uniche.set(fonte.id, completaFonte(fonte, nodi));
  }
  const voci = Array.from(uniche.values()).map((fonte) => ({
    id: fonte.id,
    descrizione: descriviFonte(fonte),
    url: fonte.fonte === "web"
      ? fonte.id
      : !fonte.tipoFonte || fonte.tipoFonte === "provvedimento"
        ? `https://jurio.it/giurisprudenza/${fonte.id}`
        : fonte.url ?? "",
  }));

  // La sintesi può citare anche fonti della mappa non collegate a una tesi, e i testi di legge.
  const escluse = new Set(
    [...(orientamentoFavorevole?.fonti ?? []), ...(orientamentoContrario?.fonti ?? [])].filter((f) => f.escluso).map((f) => f.id)
  );
  const sintesi = session.sintesiStrategica;
  const testi = sintesi
    ? [
        sintesi.executiveSummary, sintesi.contestoENorme, ...(sintesi.argomentazioniAzione ?? []),
        ...(sintesi.rischiEEccezioni ?? []), sintesi.conclusioniStrategiche,
      ]
    : [];
  const presenti = new Set(voci.map((voce) => voce.id));
  for (const ref of testi.flatMap((testo) => parseReferences(testo, []).rawRefs)) {
    if (presenti.has(ref) || escluse.has(ref)) continue;
    const nodo = nodi?.find((item) => item.sourceId === ref || item.url === ref);
    if (!nodo) continue;
    presenti.add(ref);
    if (nodo.sourceId && nodo.kind === "provvedimento") {
      const fonte = completaFonte({ id: ref, fonte: "interna", gradoPertinenza: 0 }, nodi);
      voci.push({ id: ref, descrizione: descriviFonte(fonte), url: `https://jurio.it/giurisprudenza/${ref}` });
    } else {
      voci.push({ id: ref, descrizione: nodo.label ?? "Fonte", url: nodo.url ?? "" });
    }
  }
  return voci.map((voce, index) => ({ ...voce, numero: index + 1 }));
}

/** "[1, 3]" per i riferimenti presenti in elenco, stringa vuota se nessuno. */
export function numeriFonti(rawRefs: string[], elenco: VoceFonte[]): string {
  const numeri = rawRefs
    .flatMap((ref) => elenco.filter((voce) => voce.id === ref).map((voce) => voce.numero))
    .sort((a, b) => a - b);
  return numeri.length ? `[${numeri.join(", ")}]` : "";
}
