import { describe, expect, it } from "vitest";
import { anonimizzaTesto } from "@functions/mpc/anonimizza";
import { anonymizeSentenceFields } from "@functions/privacy/sentenceAnonymization";
import { buildMaskedSentenceText } from "@functions/support/maskedSentenceText";

/**
 * Casi ricostruiti dalle sentenze in cui estraiTestoDocumento mostrava nomi di persone fisiche
 * (Cass. civ. 3 27833/2026, Cass. pen. 4 14444/2025, Cass. civ. 3 29691/2024, Cass. civ. 3 8038/2025,
 * Cass. pen. 4 10883/2025, Cass. civ. 1 16280/2025). I nomi sono inventati.
 */
const casi: Array<[string, string, string[]]> = [
  [
    "ordine «Cognome Nome» con cognome fuori elenco",
    "Con atto di citazione Pirrone Antonella e Pirrone Giuseppe convenivano in giudizio Cutrupi Salvatore.",
    ["Pirrone", "Antonella", "Giuseppe", "Cutrupi", "Salvatore"],
  ],
  [
    "cognome isolato con articolo",
    "Il Cutrupi, in stato di ebbrezza, colpiva la ricorrente. La Corte ha ritenuto che il Cutrupi fosse responsabile e che i Pirrone non avessero provato il danno. Secondo il Pirrone la caduta era dovuta all'urto.",
    ["Cutrupi", "Pirrone"],
  ],
  [
    "nome proprio isolato dopo la prima menzione",
    "La ricorrente Antonella Pirrone perdeva conoscenza. Antonella veniva trasportata al pronto soccorso; il nipote Davide, sentito come teste, confermava.",
    ["Antonella", "Pirrone", "Davide"],
  ],
  [
    "nomi dopo «tale», «teste», «testimone»",
    "La vittima, tale Bressan Iolanda, era stata vista dal teste Zanchetta e dal testimone Ferraresi Gino, titolare del negozio.",
    ["Bressan", "Iolanda", "Zanchetta", "Ferraresi", "Gino"],
  ],
  [
    "«Dott.» davanti a un consulente o a un professionista, non a un magistrato",
    "Il consulente tecnico del P.M., dott. Ercole Brambati, ha accertato la frattura; il praticante avvocato Michele Lollobrigida era presente.",
    ["Ercole", "Brambati", "Michele", "Lollobrigida"],
  ],
  [
    "avvocata con abbreviazione al femminile",
    "La madre, rappresentata e difesa dall'avv.ta Ludovica Sperandeo e dall'Avv.ssa Teresa Quagliarella, chiede l'affidamento.",
    ["Ludovica", "Sperandeo", "Teresa", "Quagliarella"],
  ],
  [
    "parte indicata dal ruolo processuale",
    "Il ricorrente Zanchetta lamenta la violazione dell'art. 2051 c.c.; l'imputato Kovalenko era già stato condannato.",
    ["Zanchetta", "Kovalenko"],
  ],
  [
    "nome spezzato da un a capo del PDF",
    "ricorso proposto da Antonella\nPirrone, rappresentata dall'avvocato Paolo\nGallo.",
    ["Antonella", "Pirrone", "Paolo", "Gallo"],
  ],
];

describe("anonimizzaTesto — casi segnalati su estraiTestoDocumento", () => {
  it.each(casi)("%s", (_nome, testo, dati) => {
    const out = anonimizzaTesto(testo);
    for (const dato of dati) expect(out).not.toContain(dato);
  });

  it("non maschera magistrati, uffici e luoghi", () => {
    const testo =
      "Composta dagli Ill.mi Sigg.ri Magistrati: Dott. ROSSI Mario - Presidente - Dott.ssa VERDI Anna - Rel. Consigliere - " +
      "udite le conclusioni del Sostituto Procuratore Generale Dott. Carlo Neri; " +
      "sentito l'Avvocato Generale dott. Luigi Salvato. Il Presidente della Sezione dott. Giacomo Travaglino. " +
      "Il Consigliere estensore Dott. Paolo Spaziani. Il fatto è avvenuto a Santa Maria Capua Vetere e a Reggio Emilia, " +
      "presso il Palazzo di giustizia di Atri. La Corte d'appello di Milano e il Tribunale di Roma. " +
      "Il Collegio osserva che la Corte territoriale ha correttamente applicato il Regolamento.";

    expect(anonimizzaTesto(testo)).toBe(testo);
  });
});

describe("anonimizzaTesto — nomi di leggi e di precedenti", () => {
  it("lascia i nomi delle leggi anche quando una parte ha lo stesso cognome", () => {
    const out = anonimizzaTesto(
      "Il ricorso è proposto da Giuseppe Pinto. Il Pinto chiede l'equa riparazione ai sensi della legge Pinto; " +
        "ricorre anche Maria Severino, cui si applica il decreto Severino."
    );

    expect(out).toContain("della legge Pinto");
    expect(out).toContain("il decreto Severino");
    expect(out).not.toMatch(/Giuseppe|Maria|da Pinto|Il Pinto|Severino,/);
  });

  it("lascia le leggi citate con il solo articolo", () => {
    const testo = "Il reato previsto dalla Merlin; la Merlin punisce lo sfruttamento. Dopo la Cartabia, con la Cartabia.";
    expect(anonimizzaTesto(testo)).toBe(testo);
  });

  it("lascia i titoli delle sentenze CEDU, pubblicati così dalla Corte", () => {
    const testo = "Corte EDU, De Tommaso c. Italia; Corte EDU, Grande Camera, Cordella c. Italia; la sentenza Contrada c. Italia.";
    expect(anonimizzaTesto(testo)).toBe(testo);
  });

  it("maschera le parti dei precedenti citati: il precedente resta citabile per numero e Rv", () => {
    const out = anonimizzaTesto(
      "Cass. pen., Sez. 1, n. 12232/2012, Di Giacomo, Rv. 252923; Cass. pen., Sez. 5, n. 48044 del 2/7/2019, Di Giacinto, Rv. 277850; " +
        "Cass. pen., Sez. 1, n. 37832 del 05/04/2019, Okoronko Samuel, Rv. 276842; Cass. pen., Sez. 1, n. 25833 del 23/04/2012, Testi, Rv. 253102; " +
        "Sez. 2, n. 4471 del 2020, D'aguanno, Rv. 278012; Sez. U, Dasgupta, ha affermato l'obbligo; " +
        "la sentenza Mannino ha definito il concorso esterno e la Mannino resta un precedente fondamentale."
    );

    expect(out).toContain("n. 12232/2012, [omissis], Rv. 252923");
    expect(out).toContain("n. 48044 del 2/7/2019, [omissis], Rv. 277850");
    expect(out).toContain("n. 37832 del 05/04/2019, [omissis], Rv. 276842");
    expect(out).toContain("n. 25833 del 23/04/2012, [omissis], Rv. 253102");
    expect(out).toContain("n. 4471 del 2020, [omissis], Rv. 278012");
    expect(out).toContain("Sez. U, [omissis], ha affermato");
    expect(out).toContain("la sentenza [omissis] ha definito");
    expect(out).not.toMatch(/Giacomo|Giacinto|Okoronko|Samuel|Testi|aguanno|Dasgupta|Mannino/);
  });

  it("maschera la parte tra parentesi dopo il numero e dopo le Sezioni Unite", () => {
    expect(anonimizzaTesto("Cass. pen., Sez. 4, n. 20416 del 04/03/2021 (La Rosa); conf. S.U. Franzese.")).toBe(
      "Cass. pen., Sez. 4, n. 20416 del 04/03/2021 ([omissis]); conf. S.U. [omissis]."
    );
  });

  it("non tocca sezioni, magistrati e organi che seguono numero o sezione", () => {
    const testo =
      "Cass. civ., n. 5068/2016, Sez. U; Cass. n. 1234/2019, Pres. Rossi, Rel. Bianchi; Sezioni Unite Penali; " +
      "la sentenza Cass. n. 10/2020; la sentenza della Corte; Sez. U, n. 18287 del 2018; " +
      "Cass. n. 123/2019, Giust. civ.; Cass. n. 456/2018, Foro it.; Cass. n. 789/2017, CED.";
    expect(anonimizzaTesto(testo)).toBe(testo);
  });

  it("maschera la parte che ha lo stesso cognome di un precedente citato", () => {
    const out = anonimizzaTesto("L'imputato Mario Mannino invoca la sentenza Mannino; il Mannino era incensurato.");

    expect(out).not.toMatch(/Mario|Mannino/);
  });
});

describe("anonimizzaTesto — regioni, uffici, enti, sigle e società", () => {
  it.each([
    ["regioni dopo l'articolo", "La CTR della Lombardia ha confermato l'avviso; rinvio alla Corte di giustizia tributaria della Lombardia."],
    ["sede dell'ufficio con un nome proprio", "Il Tribunale di Torre Annunziata e il Tribunale di Santa Maria Capua Vetere; il TAR Puglia e la CTR Campania."],
    ["unione di comuni", "Il Ministero della Cultura e l'Unione dei Colli Mantovani hanno impugnato l'ordinanza."],
    ["enti con l'articolo", "Il Comitato nega la dipendenza; il parere del Comitato è sindacabile. La nota della Capitaneria; la Capitaneria di Porto."],
    ["enti al plurale e codici", "Funzioni ai Comuni; la legge attribuisce ai Comuni i provvedimenti. Codice del Consumo; Codice del Consumo."],
    ["commissari e soprintendenze", "Il Commissario per gli usi civici; la giurisdizione del Commissario. La Soprintendenza; parere della Soprintendenza."],
    ["sigla sciolta tra parentesi", "Il Programma Integrato di Intervento (PRINT) approvato in variante; le aree del PRINT sono vincolate."],
    ["sigla senza vocali", "Il Comitato di Verifica aveva negato il nesso; il TAR riteneva che il CVCS dovesse considerare il CVCS."],
    ["questore", "Il decreto del Questore di Caserta; il Questore annullava il permesso."],
    ["presidente del collegio", "La sentenza è stata emessa dal collegio presieduto da Grazia Rosa Anna Miccoli, con relatore Renata Sessa."],
    ["nomi propri di enti", "Il Consiglio Superiore della Magistratura e la Scuola Superiore della Magistratura; Corte dei Conti, Sez. II; la Corte dei Conti."],
    ["luoghi dopo il nome di un ente", "Un terreno nel Parco della Murgia materana; il Parco della Murgia è vincolato."],
    ["sostantivi comuni con la maiuscola", "L'iscrizione alla Gestione separata; non iscritti alla Gestione separata. Interpretazione della Risoluzione; la Risoluzione n. 2."],
    ["plurali di enti e uffici", "La composizione dei Comitati di gestione; rinnovare i membri dei Comitati. La Squadra mobile; con la Squadra mobile."],
    ["abbreviazioni", "Art. 5 del Reg. CE n. 44/2001 e art. 7 del Reg. UE n. 1215/2012."],
    ["sigle qualsiasi", "Rinvio pregiudiziale alla CGUE; la CGUE si è pronunciata. Il TSAP ha accertato; il TSAP ha valutato. Continuava a percepire la CIGS; la CIGS è sospesa."],
    ["luogo tra parentesi dopo un ente", "Caccia in area protetta (Parco dei Nebrodi) e trasporto di un suino nero dei Nebrodi."],
    ["enti con sede o nome composto", "Ex dipendenti del Banco di Napoli; l'obbligazione del Banco di Napoli. Un ufficiale della Marina Militare chiede l'anzianità nella Marina."],
    ["plurali in -gli e parole comuni che sono anche cognomi", "La nomina dei Consigli di disciplina non abroga i Consigli. Vincolo sulle Mura Pontificie Vaticane."],
    ["Stati", "La Corte ha disposto la consegna alla Germania; la Germania ha chiesto. La cooperazione con la Tunisia; aiuti alla Tunisia."],
    ["sigla nota", "Il GIP aveva convalidato il DASPO; il DASPO è stato annullato. Manca il DURC; il DURC è irregolare."],
    ["società con un nome di persona", "Istanza dell'Agenzia Rocco Zecca e figli s.a.s.; il Fallimento Castelli Re s.p.a. ricorre; promosso da Vittoria Assicurazioni S.p.A. contro Adriano Finance s.r.l."],
  ])("lascia invariato: %s", (_nome, testo) => {
    expect(anonimizzaTesto(testo)).toBe(testo);
  });

  it("maschera la parte ma non la sede dell'ufficio con lo stesso nome", () => {
    const out = anonimizzaTesto("Ricorso proposto da Di Napoli Armando avverso la sentenza della Corte d'Appello di Napoli; il Di Napoli era incensurato.");

    expect(out).toContain("Corte d'Appello di Napoli");
    expect(out).not.toMatch(/Armando|da Di Napoli|il Di Napoli/);
  });

  it("continua a mascherare le persone accanto a enti e società", () => {
    const out = anonimizzaTesto(
      "Il sindaco del Comune di Roma, Mario Rossi, e il ricorrente Bianchi contro la Regione Lazio; " +
        "il legale rappresentante della Rossi Costruzioni s.r.l., sig. Luigi Verdi. Il BIANCHI lamenta; il BIANCHI insiste."
    );

    expect(out).not.toMatch(/Mario|Rossi,|Bianchi|BIANCHI|Luigi|Verdi/);
    expect(out).toContain("Comune di Roma");
    expect(out).toContain("Regione Lazio");
  });

  it("copre nei campi della massimazione le parti nominate per esteso solo nel testo integrale", () => {
    const pdf = [
      "REPUBBLICA ITALIANA",
      "Dott. MARIO BIANCHI - Presidente -",
      "Dott. GIULIA NERI - Relatore -",
      "ha pronunciato la seguente",
      "SENTENZA",
      "sul ricorso proposto da:",
      "BRAMBILLOTTI UGO, nato a Bari il 01/01/1970;",
      "avverso la sentenza della Corte d'Appello di Bari.",
      "RITENUTO IN FATTO",
      "Il Brambillotti lamenta la durata del processo, richiamando Sez. U, n. 1234/2019, Mannino, Rv. 275000.",
    ].join("\n");
    const { blocks, partySurnames } = buildMaskedSentenceText(pdf);
    const fields = {
      massima: "Il Brambillotti non ha diritto all'indennizzo, come già affermato dalla Presidente Bianchi.",
      fattispecie_rilevante: "Il BRAMBILLOTTI agiva ex legge Pinto davanti alla Corte d'Appello di Bari.",
    };

    const changes = anonymizeSentenceFields(fields, partySurnames);

    // Magistrati e parti dei precedenti non sono parti del giudizio: non si propagano.
    expect(partySurnames.map((w) => w.toLowerCase())).toEqual(["brambillotti"]);
    expect(blocks.map((b) => b.text).join("\n")).not.toMatch(/BRAMBILLOTTI|\bUGO\b|Brambillotti|Mannino/);
    expect(changes.massima).toBe("Il [omissis] non ha diritto all'indennizzo, come già affermato dalla Presidente Bianchi.");
    expect(changes.fattispecie_rilevante).toBe("Il [omissis] agiva ex legge Pinto davanti alla Corte d'Appello di Bari.");
  });
});
