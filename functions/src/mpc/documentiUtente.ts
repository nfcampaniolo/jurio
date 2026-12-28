import type { DocumentData, Firestore } from "firebase-admin/firestore";

/**
 * Documenti dell'utente per il server MCP. Non riusa genai/wordAgent/_documents: caricherebbe i moduli AI
 * all'avvio a freddo del server.
 */
export interface DocumentoUtente {
  id: string;
  /** Proprietario: serve al percorso del file. */
  ownerUid: string;
  /** Nome in chiaro: solo per la ricerca lato server, mai nelle risposte. */
  nome: string;
  tipo: string;
  createdAt: unknown;
  /** Titoli in chiaro dei fascicoli accessibili: solo per la ricerca lato server. */
  fascicoli: string[];
  /** Falso per i formati di cui non si estrae il testo (Word, audio, video). */
  leggibile: boolean;
}

export const DOC_ID = /^[a-zA-Z0-9_-]{1,128}$/;

const testo = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const canAccess = (data: DocumentData | undefined, uid: string): data is DocumentData =>
  !!data && (data.user === uid || (Array.isArray(data.visibleTo) && data.visibleTo.includes(uid)));

function daFirestore(id: string, data: DocumentData, fascicoli: string[] = []): DocumentoUtente {
  const nomeFile = testo(data.nome_file);
  const estensione = /\.([a-z][a-z0-9]{1,4})$/i.exec(nomeFile)?.[1]?.toLowerCase();
  const tipo = testo(data.tipo_documento);
  return {
    id,
    ownerUid: testo(data.user),
    nome: nomeFile || testo(data.titolo),
    tipo: tipo === "documento_giurisprudenza_generico" ? testo(data.sottotipo_documento) : tipo,
    createdAt: data.createdAt,
    fascicoli,
    // I file si salvano sempre come {id}.pdf, anche quando sono Word o audio: conta il nome originale.
    leggibile: !estensione || estensione === "pdf",
  };
}

const millis = (value: unknown): number => (value as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;

/** Documenti propri e condivisi nel team, dal più recente. */
export async function elencaDocumentiUtente(uid: string, db: Firestore): Promise<DocumentoUtente[]> {
  const campi = ["user", "nome_file", "titolo", "tipo_documento", "sottotipo_documento", "createdAt", "fascicoloIds"];
  const [propri, condivisi] = await Promise.all([
    db.collection("documents").where("user", "==", uid).select(...campi).get(),
    db.collection("documents").where("visibleTo", "array-contains", uid).select(...campi).get(),
  ]);
  const docs = new Map<string, DocumentData>();
  for (const snap of [...propri.docs, ...condivisi.docs]) docs.set(snap.id, snap.data());

  const idFascicoli = (data: DocumentData): string[] =>
    Array.isArray(data.fascicoloIds) ? data.fascicoloIds.filter((id) => typeof id === "string" && DOC_ID.test(id)) : [];
  const daLeggere = [...new Set([...docs.values()].flatMap(idFascicoli))].slice(0, 200);
  const titoli = new Map<string, string>();
  if (daLeggere.length > 0) {
    for (const snap of await db.getAll(...daLeggere.map((id) => db.collection("fascicoli").doc(id)))) {
      const data = snap.data();
      if (canAccess(data, uid)) titoli.set(snap.id, testo(data.title));
    }
  }

  return [...docs.entries()]
    .map(([id, data]) => daFirestore(id, data, idFascicoli(data).map((f) => titoli.get(f) ?? "").filter(Boolean)))
    .sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
}

/** Documento accessibile all'utente, o null (inesistente e non accessibile non si distinguono). */
export async function leggiDocumentoUtente(uid: string, id: string, db: Firestore): Promise<DocumentoUtente | null> {
  if (!DOC_ID.test(id)) return null;
  const snap = await db.collection("documents").doc(id).get();
  const data = snap.data();
  return canAccess(data, uid) && DOC_ID.test(testo(data.user)) ? daFirestore(id, data) : null;
}

const normalizza = (value: string): string =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Documenti il cui nome, tipo o fascicolo contiene tutte le parole cercate. */
export function filtraDocumenti(documenti: DocumentoUtente[], cerca: string): DocumentoUtente[] {
  const parole = normalizza(cerca).split(" ").filter(Boolean);
  if (parole.length === 0) return documenti;
  return documenti.filter((d) => {
    const campo = normalizza([d.nome, d.tipo, ...d.fascicoli].join(" "));
    return parole.every((parola) => campo.includes(parola));
  });
}
