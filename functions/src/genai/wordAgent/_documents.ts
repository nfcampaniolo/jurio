import { getDb } from "../../_deps";
import { logSafeError } from "../../_logging";
import { CFG } from "../_config";
import { userFileSearch } from "../tools/index";

const db = getDb();

/** Documenti dell'utente selezionabili in una redazione: come gli allegati della chat, ma pochi. */
export const MAX_DOCUMENTI = 5;
/** Tetto all'estratto inviato al modello (i chunk sono già pochi: è solo una protezione). */
const MAX_ESTRATTO_CHARS = 40_000;
const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

type Data = FirebaseFirestore.DocumentData | undefined;

const canAccess = (data: Data, uid: string): boolean =>
  !!data && (data.user === uid || (Array.isArray(data.visibleTo) && data.visibleTo.includes(uid)));

const nomeDocumento = (data: Data): string =>
  String(data?.nome_file || data?.titolo || "Documento senza nome");

export type StatoDocumento = "pronto" | "in_elaborazione" | "errore";

/** Stesso criterio degli avvisi di userFileSearch: senza chunk il documento non è leggibile. */
const statoDocumento = (data: Data): StatoDocumento =>
  data?.isEmbeddingFailed ? "errore" : data?.isEmbeddingFinished ? "pronto" : "in_elaborazione";

export interface DocumentoJurio {
  id: string;
  nome: string;
  /** ISO 8601, o null se assente. */
  data: string | null;
  stato: StatoDocumento;
  /** Fascicoli accessibili all'utente di cui il documento fa parte. */
  fascicoli: { id: string; titolo: string }[];
}

const toIso = (value: unknown): string | null => {
  const d = (value as { toDate?: () => Date })?.toDate?.();
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};

/** Documenti propri e condivisi, dal più recente, con i fascicoli di appartenenza. */
export async function elencaDocumenti(uid: string): Promise<DocumentoJurio[]> {
  const campi = ["nome_file", "titolo", "createdAt", "fascicoloIds", "isEmbeddingFinished", "isEmbeddingFailed"];
  const [propri, condivisi] = await Promise.all([
    db.collection("documents").where("user", "==", uid).select(...campi).get(),
    db.collection("documents").where("visibleTo", "array-contains", uid).select(...campi).get(),
  ]);

  const docs = new Map<string, FirebaseFirestore.DocumentData>();
  for (const snap of [...propri.docs, ...condivisi.docs]) docs.set(snap.id, snap.data());

  const fascicoloIds = Array.from(
    new Set(
      Array.from(docs.values()).flatMap((d) =>
        Array.isArray(d.fascicoloIds) ? d.fascicoloIds.filter((id: unknown) => typeof id === "string" && DOC_ID.test(id)) : []
      )
    )
  ).slice(0, 200);
  const titoli = new Map<string, string>();
  if (fascicoloIds.length > 0) {
    const snaps = await db.getAll(...fascicoloIds.map((id) => db.collection("fascicoli").doc(id)));
    for (const snap of snaps) {
      if (snap.exists && canAccess(snap.data(), uid)) titoli.set(snap.id, String(snap.data()?.title || "Fascicolo"));
    }
  }

  return Array.from(docs.entries())
    .map(([id, d]) => ({
      id,
      nome: nomeDocumento(d),
      data: toIso(d.createdAt),
      stato: statoDocumento(d),
      fascicoli: (Array.isArray(d.fascicoloIds) ? d.fascicoloIds : [])
        .filter((fid: string) => titoli.has(fid))
        .map((fid: string) => ({ id: fid, titolo: titoli.get(fid) as string })),
    }))
    .sort((a, b) => (b.data ?? "").localeCompare(a.data ?? ""));
}

export interface DocumentoSelezionato {
  id: string;
  nome: string;
}

/** Verifica che ogni id esista e sia accessibile all'utente; restituisce i nomi. null se uno non lo è. */
export async function verificaDocumenti(uid: string, ids: string[]): Promise<DocumentoSelezionato[] | null> {
  if (ids.length === 0) return [];
  const snaps = await db.getAll(...ids.map((id) => db.collection("documents").doc(id)));
  if (snaps.some((s) => !s.exists || !canAccess(s.data(), uid))) return null;
  return snaps.map((s) => ({ id: s.id, nome: nomeDocumento(s.data()) }));
}

export interface DocumentiLetti {
  /** Estratti dei documenti da passare al modello, o null se non si è letto nulla. */
  testo: string | null;
  /** Documenti da cui sono arrivati estratti. */
  usati: DocumentoSelezionato[];
  /** Avvisi per l'utente (documento in elaborazione, non leggibile, errore temporaneo). */
  avvisi: string[];
}

type RisultatoRicerca = {
  documentId?: string;
  fileName?: string;
  paragraphText?: string;
  originalPosition?: number;
  message?: string;
  error?: string;
};

const escapeAttr = (s: string) => s.replace(/["<>]/g, "'");

/**
 * Legge i documenti selezionati con la stessa logica degli allegati della chat:
 * ricerca semantica `userFileSearch` ristretta a quei documenti, con ripiego sui primi
 * paragrafi quando la richiesta è generica, e avvisi per i documenti non ancora leggibili.
 */
export async function leggiDocumentiUtente(
  uid: string,
  documenti: DocumentoSelezionato[],
  query: string
): Promise<DocumentiLetti> {
  if (documenti.length === 0) return { testo: null, usati: [], avvisi: [] };
  let output: unknown;
  try {
    output = await userFileSearch(
      { query: query.slice(0, 4000) || "Analizza i documenti allegati" },
      {
        context: {
          userId: uid,
          fascicoloId: null,
          uiFilters: [],
          docs: documenti.map((d) => d.id),
          dbLimit: CFG.limits.maxDbLimit,
          webLimit: 0,
        },
      } as never
    );
  } catch (err) {
    logSafeError("WORD_USER_DOCUMENTS_READ_FAILED", err);
    return { testo: null, usati: [], avvisi: ["Non è stato possibile leggere i documenti selezionati. Riprova tra poco."] };
  }

  const items: RisultatoRicerca[] = Array.isArray(output) ? output : [];
  const avvisi: string[] = [];
  const perDocumento = new Map<string, { nome: string; paragrafi: { pos: number; testo: string }[] }>();

  for (const item of items) {
    if (typeof item?.paragraphText === "string" && item.paragraphText.trim() && item.documentId) {
      const nome = documenti.find((d) => d.id === item.documentId)?.nome || item.fileName || "Documento";
      const entry = perDocumento.get(item.documentId) ?? { nome, paragrafi: [] };
      entry.paragrafi.push({ pos: Number(item.originalPosition ?? 0), testo: item.paragraphText.trim() });
      perDocumento.set(item.documentId, entry);
    } else if (typeof item?.error === "string") {
      avvisi.push("Errore temporaneo nella lettura dei documenti: il testo è redatto senza di essi.");
    } else if (typeof item?.message === "string" && !item.message.startsWith("Nessun paragrafo")) {
      avvisi.push(item.message);
    }
  }

  if (perDocumento.size === 0) {
    if (avvisi.length === 0) avvisi.push("Nei documenti selezionati non è stato trovato testo pertinente alla richiesta.");
    return { testo: null, usati: [], avvisi: Array.from(new Set(avvisi)) };
  }

  let testo = "";
  for (const { nome, paragrafi } of perDocumento.values()) {
    const corpo = paragrafi
      .sort((a, b) => a.pos - b.pos)
      .map((p) => p.testo)
      .join("\n\n");
    testo += `<DOCUMENTO nome="${escapeAttr(nome)}">\n${corpo}\n</DOCUMENTO>\n`;
  }
  return {
    testo: `<DOCUMENTI_UTENTE>\n${testo.slice(0, MAX_ESTRATTO_CHARS)}</DOCUMENTI_UTENTE>`,
    usati: Array.from(perDocumento.keys()).map((id) => ({ id, nome: perDocumento.get(id)?.nome as string })),
    avvisi: Array.from(new Set(avvisi)),
  };
}
