import { Timestamp, QueryDocumentSnapshot, DocumentReference, FieldValue } from "firebase-admin/firestore";
import { Response } from "express";
import { MaintenanceTaskBody, ProgressCallback, SentenceDoc } from "./_interfaces";
import { generateUrn, ecliCorrection, extractSubcats, sentenceIdentity } from "./_utils";
import { getDb } from "../_deps";
import { validateUserPlanAndLimits } from "../_utils";
import { logSafeError } from "../_logging";

const db = getDb();
const QUERY_PAGE_SIZE = 200;

export async function requireAdminUser(
  uid: string,
  res: Response,
  context: string
): Promise<boolean> {
  const userSnap = await db.collection("register").doc(uid).get();
  if (!userSnap.exists) {
    res.status(404).json({ error: "Not Found" });
    return false;
  }

  if (String(userSnap.data()?.planId ?? "") !== "admin") {
    console.warn(`[${context}] Accesso negato a utente non admin`);
    res.status(403).json({ error: "Forbidden", details: "Privilegi insufficienti." });
    return false;
  }

  await validateUserPlanAndLimits(uid, "admin", userSnap);
  return true;
}

const ROME_TZ = "Europe/Rome";

/** Offset (ms) di Europe/Rome rispetto a UTC nell'istante dato (+1h o +2h con l'ora legale). */
function romeOffsetMs(at: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ROME_TZ, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(at).map(({ type, value }) => [type, Number(value)])
  );
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Mezzanotte del giorno indicato (mese 1-12) in ora italiana, indipendente dal fuso del server (UTC su Cloud Functions). */
function startOfDayInRome(year: number, month: number, day: number): Date {
  const utcMidnight = Date.UTC(year, month - 1, day);
  // Il cambio d'ora avviene alle 2-3 di notte, quindi l'offset a mezzanotte è quello di utcMidnight.
  return new Date(utcMidnight - romeOffsetMs(new Date(utcMidnight)));
}

/** Mezzanotte di oggi in ora italiana, indipendente dal fuso del server (UTC su Cloud Functions). */
export function startOfTodayInRome(now: Date = new Date()): Date {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ROME_TZ, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now).map(({ type, value }) => [type, Number(value)])
  );
  return startOfDayInRome(p.year, p.month, p.day);
}

/** Finestra di caricamento (createdAt) delle sentenze da elaborare: `to` escluso; senza `to` nessun limite superiore. */
export interface SentenceDateRange {
  from: Date;
  to?: Date;
}

/**
 * Giorno YYYY-MM-DD in ora italiana: dalle 00:00 alle 23:59:59.999 (cioè fino alla mezzanotte successiva esclusa).
 * Restituisce null se la stringa non è una data di calendario valida.
 */
export function romeDayRange(isoDate: string): SentenceDateRange | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const asUtc = new Date(Date.UTC(year, month - 1, day));
  if (asUtc.getUTCFullYear() !== year || asUtc.getUTCMonth() !== month - 1 || asUtc.getUTCDate() !== day) {
    return null;
  }
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    from: startOfDayInRome(year, month, day),
    to: startOfDayInRome(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()),
  };
}

/** Senza data: comportamento storico, tutte le sentenze caricate da mezzanotte di oggi in poi. */
export function todayRange(): SentenceDateRange {
  return { from: startOfTodayInRome() };
}

async function forEachSentencePageInRange(
  range: SentenceDateRange,
  onPage: (docs: QueryDocumentSnapshot[], pageCount: number) => void | Promise<void>
): Promise<void> {
  const fromTs = Timestamp.fromDate(range.from);
  const toTs = range.to ? Timestamp.fromDate(range.to) : null;
  let lastDoc: QueryDocumentSnapshot | null = null;
  let pageCount = 0;

  while (true) {
    let query = db.collection("sentences").where("createdAt", ">=", fromTs);
    if (toTs) query = query.where("createdAt", "<", toTs);
    query = query.orderBy("createdAt", "asc").limit(QUERY_PAGE_SIZE);

    if (lastDoc) query = query.startAfter(lastDoc);

    const snap = await query.get();
    if (snap.empty) break;
    pageCount++;
    lastDoc = snap.docs[snap.docs.length - 1];

    await onPage(snap.docs, pageCount);
    if (snap.size < QUERY_PAGE_SIZE) break;
  }
}

export async function runCleanupDuplicates(
  onProgress: ProgressCallback,
  range: SentenceDateRange = todayRange()
): Promise<{ deletedCount: number; ecliCollisions: number }> {
  let deletedCount = 0;
  let ecliCollisions = 0;

  // Memoria per tenere traccia di quelli già visti in questa sessione
  const seenUrns = new Set<string>();
  // ECLI → identità (organo + numero) del primo documento che lo porta
  const seenEclis = new Map<string, string>();

  onProgress("Avvio pulizia duplicati (BulkWriter)...", { step: 2, action: "start" });

  const bulkWriter = db.bulkWriter();
  bulkWriter.onWriteError((error) => {
    logSafeError("ADMIN_BULK_DELETE_FAILED", error);
    return false;
  });

  await forEachSentencePageInRange(range, (docs, pageCount) => {
    docs.forEach((d) => {
      const docData = d.data() as SentenceDoc;
      const urn = docData.urn ? String(docData.urn).trim() : "";
      const ecli = docData.ecli ? String(docData.ecli).trim() : "";

      // Se sono entrambi vuoti, lo ignoriamo (non lo consideriamo duplicato)
      if (urn === "" && ecli === "") {
        return; 
      }

      // Lo stesso ECLI indica un duplicato solo se coincidono anche organo e numero: un ECLI sbagliato
      // non deve far cancellare un provvedimento diverso. Senza numero l'identità non è verificabile.
      const identity = sentenceIdentity(docData);
      const ecliOwner = ecli !== "" ? seenEclis.get(ecli) : undefined;
      const sameEcli = ecliOwner !== undefined && identity !== "" && ecliOwner === identity;
      if (ecliOwner !== undefined && !sameEcli) {
        ecliCollisions++;
        console.warn("ADMIN_ECLI_COLLISION", { docId: d.id, ecli });
      }

      // Se abbiamo già visto l'URN o lo stesso provvedimento con lo stesso ECLI, è un duplicato! Coda per eliminazione
      if ((urn !== "" && seenUrns.has(urn)) || sameEcli) {
        void bulkWriter.delete(d.ref);
        deletedCount++;
      } else {
        // Altrimenti, è il documento "originale", lo salviamo nella memoria
        if (urn !== "") seenUrns.add(urn);
        if (ecli !== "" && ecliOwner === undefined) seenEclis.set(ecli, identity);
      }
    });

    onProgress(`Scansionata pagina #${pageCount} (Pulizia)`, { 
      step: 2, 
      pagesScanned: pageCount, 
      queuedDeletionsSoFar: deletedCount 
    });
  });
  
  // Attendiamo che svuoti tutta la coda di eliminazioni
  await bulkWriter.close();
  
  onProgress(
    ecliCollisions > 0
      ? `Pulizia duplicati completata. ${ecliCollisions} documenti con un ECLI già visto ma organo o numero diversi (o mancanti): non eliminati, da verificare.`
      : "Pulizia duplicati completata.",
    { step: 2, action: "done", totalDeleted: deletedCount, ecliCollisions }
  );
  return { deletedCount, ecliCollisions };
}

export async function runUpdateFonte(
  params: MaintenanceTaskBody,
  onProgress: ProgressCallback,
  range: SentenceDateRange = todayRange()
): Promise<{ updatedSentences: number; scanned: number }> {
  const { newFonte, newFonteLogo, materia, sezione, organo_giudicante } = params;
  const baseUpdateData: Record<string, string> = {}; 
  if (newFonte?.trim()) baseUpdateData.fonte = newFonte.trim();
  if (newFonteLogo?.trim()) baseUpdateData.logo_fonte = newFonteLogo.trim();
  if (materia?.trim()) baseUpdateData.materia = materia.trim();
  if (sezione?.trim()) baseUpdateData.sezione = sezione.trim();
  if (organo_giudicante?.trim()) baseUpdateData.organo_giudicante = organo_giudicante.trim();

  let updatedCount = 0;
  let scannedCount = 0;

  onProgress("Avvio aggiornamento Fonte e URN/ECLI...", { step: 1, action: "start" });

  // 1. Inizializziamo il BulkWriter invece del Batch classico
  const bulkWriter = db.bulkWriter();

  // Opzionale: Gestione degli errori sui singoli documenti per evitare il blocco totale
  bulkWriter.onWriteError((error) => {
    logSafeError("ADMIN_BULK_WRITE_FAILED", error);
    return false; // Ritorna false per NON riprovare l'operazione se fallisce a livello di regole/validazione
  });

  await forEachSentencePageInRange(range, (docs, pageCount) => {
    scannedCount += docs.length;
    docs.forEach((d) => {
      const docData = d.data() as SentenceDoc;
      const docUpdateData: Record<string, string> = { ...baseUpdateData };
      let needsUpdate = Object.keys(docUpdateData).length > 0;
      const mergedData = { ...docData, ...docUpdateData };

      const newUrn = generateUrn(mergedData);
      if (docData.urn !== newUrn) { docUpdateData.urn = newUrn; needsUpdate = true; }

      // Riempie l'ECLI mancante e corregge quello che contraddice organo e numero (es. un decreto del
      // Consiglio di Stato salvato con un ECLI della Cassazione).
      const correzione = ecliCorrection(mergedData);
      if (correzione) { docUpdateData.ecli = correzione.ecli; needsUpdate = true; }
      
      if (needsUpdate) {
        // 2. Inviamo l'operazione al bulkWriter.
        // Pensa a questo come a una coda: bulkWriter accumula e invia pacchetti ottimizzati a Firestore.
        void bulkWriter.update(d.ref, docUpdateData);
        updatedCount++;
      }
    });

    // Aggiorna il progresso basandosi sui blocchi letti e messi in coda
    onProgress(`Scansionata pagina #${pageCount}`, { 
      step: 1, 
      pagesScanned: pageCount, 
      queuedUpdatesSoFar: updatedCount 
    });
  });
  
  // 3. CRUCIALE: Attendiamo che il bulkWriter svuoti la coda e completi i flussi verso il server
  await bulkWriter.close();
  
  onProgress("Aggiornamento Fonte completato.", { step: 1, action: "done", totalUpdated: updatedCount });
  return { updatedSentences: updatedCount, scanned: scannedCount };
}

export async function runUpdateMetadata(
  onProgress: ProgressCallback,
  range: SentenceDateRange = todayRange()
): Promise<{
  scanned: number;
  newSubcats: number;
  newPres: number;
  newRel: number;
}> {
  onProgress("Avvio aggiornamento Metadati (Taxonomy e Magistrati)...", { step: 2, action: "start" });

  const taxonomyRef = db.collection("meta").doc("taxonomy");
  const magistrateRef = db.collection("meta").doc("magistrate");

  // USIAMO DELLE MAPPE: chiave = nome, valore = conteggio occorrenze di OGGI
  const foundSubcats = new Map<string, number>();
  const foundPresidenti = new Map<string, number>();
  const foundRelatori = new Map<string, number>();
  
  let scanned = 0;
  await forEachSentencePageInRange(range, (docs, pageCount) => {
    for (const d of docs) {
      scanned++;
      const data = d.data();
      
      // Estraiamo e incrementiamo il contatore GIORNALIERO nella Map
      extractSubcats(data.sottocategoria).forEach(s => {
        const currentCount = foundSubcats.get(s) || 0;
        foundSubcats.set(s, currentCount + 1);
      });
      
      if (typeof data.presidente === 'string' && data.presidente.trim()) {
        const p = data.presidente.trim();
        foundPresidenti.set(p, (foundPresidenti.get(p) || 0) + 1);
      }
      if (typeof data.relatore === 'string' && data.relatore.trim()) {
        const r = data.relatore.trim();
        foundRelatori.set(r, (foundRelatori.get(r) || 0) + 1);
      }
    }

    onProgress(`Scansione sentenze in corso: lette ${scanned} (Pagina #${pageCount})`, { 
      step: 2, 
      scannedSoFar: scanned, 
      pagesScanned: pageCount 
    });
  });

  onProgress("Verifica e Salvataggio metadati e contatori...", { step: 2, action: "saving" });

  // Funzione helper aggiornata per gestire Set (Creazione) e Update (Incremento)
  async function saveNewMetadata(parentRef: DocumentReference, subcollectionName: string, fieldName: string, values: Map<string, number>) {
    const subcollRef = parentRef.collection(subcollectionName);
    let addedCount = 0;
    let updatedCount = 0;
    
    let batch = db.batch();
    let batchWrites = 0;

    for (const [value, countOfToday] of values.entries()) {
      // Controlla se il valore esiste già
      const existing = await subcollRef.where(fieldName, '==', value).limit(1).get();
      
      if (existing.empty) {
        // NON ESISTE: Creiamo il nuovo documento impostando il contatore iniziale
        const newDocRef = subcollRef.doc();
        batch.set(newDocRef, { 
          [fieldName]: value, 
          sentences: countOfToday // Imposta il contatore
        });
        addedCount++;
      } else {
        // ESISTE: Incrementiamo il contatore esistente
        batch.update(existing.docs[0].ref, { 
          sentences: FieldValue.increment(countOfToday) 
        });
        updatedCount++;
      }

      batchWrites++;

      // Rispettiamo il limite di 500 scritture per batch
      if (batchWrites === 500) {
        await batch.commit();
        batch = db.batch();
        batchWrites = 0;
      }
    }
    
    if (batchWrites > 0) {
      await batch.commit();
    }
    
    return { added: addedCount, updated: updatedCount };
  }

  const timestamp = FieldValue.serverTimestamp();

  // Eseguiamo i salvataggi
  const [resSubcats, resPres, resRel] = await Promise.all([
    saveNewMetadata(taxonomyRef, "sottocategorie", "nome", foundSubcats),
    saveNewMetadata(magistrateRef, "presidenti", "nome", foundPresidenti),
    saveNewMetadata(magistrateRef, "relatori", "nome", foundRelatori),
  ]);

  await Promise.all([
    taxonomyRef.set({ lastScanAt: timestamp }, { merge: true }),
    magistrateRef.set({ lastScanAt: timestamp }, { merge: true })
  ]);

  onProgress(
    `Aggiornamento completato. Categorie: ${resSubcats.added} nuove, ${resSubcats.updated} aggiornate. ` +
    `Presidenti: ${resPres.added} nuovi, ${resPres.updated} aggiornati. ` +
    `Relatori: ${resRel.added} nuovi, ${resRel.updated} aggiornati.`, 
    { step: 2, action: "done", totalScanned: scanned }
  );
  
  return { 
    scanned, 
    newSubcats: resSubcats.added, 
    newPres: resPres.added, 
    newRel: resRel.added 
  };
}
