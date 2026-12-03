import { z } from 'genkit';

export const FonteSchema = z.object({
  id: z.string(),
  titolo: z.string(),
  url: z.string().optional(),
  score: z.number().optional(),
});

export const FonteDettagliataSchema = z.object({
  id: z.string().optional().describe("L'identificativo esatto (id) restituito dal tool. DEVE essere sempre conservato per creare il link."),
  url: z.string().optional().describe("L'indirizzo web (url) restituito dal tool, se presente."),
  tipo: z.enum(["Sezioni Unite", "Cassazione", "Merito", "Altra"]).describe("La gerarchia dell'organo giudicante."),
  riferimento: z.string().describe("Estremi della pronuncia (es. Cass. Civ. n. 1234/2023)."),
  data: z.string().optional().describe("Data della pronuncia, se verificata."),
  rilevanza: z.string().describe("Spiegazione sintetica del perché questa specifica fonte è pertinente alla tesi."),
});

export const ContrastoSchema = z.object({
  riferimento: z.string().describe("Estremi della pronuncia contrastante."),
  descrizione: z.string().describe("Breve sintesi dell'orientamento difforme."),
});

export const TesiReviewSchema = z.object({
  id: z.string().describe("Identificativo univoco della tesi analizzata (es. T1, T2)."),
  testoOriginale: z.string().describe("Copia-incolla letterale, contiguo e verbatim dal testo dell'utente. VIETATO parafrasare o correggere errori."),
  tesiGiuridica: z.string().describe("Formulazione sintetica e tecnica della questione giuridica individuata nel frammento."),
  semaforo: z.enum(["VERDE", "GIALLO", "ROSSO"]),
  livelloVerifica: z.enum(["ALTO", "MEDIO", "BASSO"]).describe("Riflette la qualità e la quantità delle fonti trovate, non la correttezza della tesi."),
  motivazione: z.string().describe("Spiegazione tecnica e sintetica del motivo della classificazione a semaforo."),
  orientamento: z.string().describe("Ricostruzione dell'attuale orientamento giurisprudenziale rilevato."),
  fonti: z.array(FonteDettagliataSchema).describe("Fonti REALI restituite dai tool a supporto della decisione."),
  contrasti: z.array(ContrastoSchema).optional().describe("Eventuali orientamenti difformi rilevati."),
  notaRicerca: z.string().optional().describe("Eventuali limitazioni riscontrate durante la ricerca (es. 'Nessuna pronuncia a Sezioni Unite rinvenuta')."),
});

export const ReviewListSchema = z.object({
  tesi: z.array(TesiReviewSchema).describe("Lista delle tesi giuridiche individuate e analizzate. Vuoto se non ci sono tesi rilevanti.")
});

/** Tipi di risposta che l'add-in sa raccogliere: decidono il campo mostrato all'utente. */
export const TIPI_DOMANDA = ["testo_breve", "testo_lungo", "scelta", "data", "importo"] as const;
export const MAX_DOMANDE = 5;
/** Giri di domande al massimo: oltre si redige comunque, con [●] per i dati mancanti. */
export const MAX_GIRI_DOMANDE = 5;
/** Domande accumulate nei vari giri (con o senza risposta). */
export const MAX_INFORMAZIONI = MAX_DOMANDE * MAX_GIRI_DOMANDE;

export const DomandaSchema = z.object({
  id: z.string().describe("Identificativo breve e univoco, es. 'parte_assistita'."),
  domanda: z.string().describe("Domanda chiara e sintetica rivolta all'avvocato."),
  tipo: z.enum(TIPI_DOMANDA).describe(
    "testo_breve: nome o dato di una riga; testo_lungo: fatti o descrizioni; scelta: alternative chiuse (compila 'opzioni'); data: una data; importo: una somma in euro."
  ),
  opzioni: z.array(z.string()).optional().describe("Solo per tipo 'scelta': da 2 a 5 alternative."),
  obbligatoria: z.boolean().describe("true solo se senza questo dato il documento non è redigibile in modo efficace."),
});

export const RichiestaInformazioniSchema = z.object({
  servonoInformazioni: z.boolean().describe("true solo se mancano elementi ESSENZIALI per il tipo di testo richiesto."),
  motivo: z.string().optional().describe("Una frase: perché servono queste informazioni."),
  domande: z.array(DomandaSchema).optional().describe(`Al massimo ${MAX_DOMANDE} domande, solo sugli elementi essenziali mancanti.`),
});

export type Domanda = z.infer<typeof DomandaSchema>;
export type RichiestaInformazioni = { motivo: string; domande: Domanda[] };
/** Domanda già posta all'avvocato e relativa risposta ("" se lasciata vuota). */
export type InformazioneGiro = { domanda: string; risposta: string };
