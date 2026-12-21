import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchWithSecurity: vi.fn() }));
vi.mock("@word/firebase/functions", () => ({ fetchWithSecurity: mocks.fetchWithSecurity }));

import Search from "@word/tools/Search";
import { installWordMock } from "../mocks/office";
import { writeMemoryState } from "@word/tools/memoryState";
import { SSE_DONE, sseEvent, sseResponse } from "../mocks/sse";
import { jsonResponse } from "../mocks/http";

const writingPrompts = {
  jurio: [{ id: "sent", titolo: "Motivazione di sentenza", obiettivo: "Stile della motivazione in diritto" }],
  personali: [{ id: "mio1", titolo: "Atto di citazione", obiettivo: "Paragrafo in diritto" }],
};

const documentiJurio = {
  max: 5,
  documenti: [
    { id: "d1", nome: "Contratto fornitura.pdf", data: "2026-11-20T10:00:00.000Z", stato: "pronto",
      fascicoli: [{ id: "f1", titolo: "Scrooge c. Rossi" }] },
    { id: "d2", nome: "Mail Rossi.eml", data: "2026-11-25T10:00:00.000Z", stato: "pronto", fascicoli: [] },
    { id: "d3", nome: "Scansione.pdf", data: null, stato: "in_elaborazione", fascicoli: [] },
  ],
};

/** Instrada le chiamate a wordAgent: istruzioni e documenti (JSON), salvataggio (JSON), redazione (SSE). */
const route = (research: Response | (() => Promise<Response>), save?: () => Promise<Response>) =>
  mocks.fetchWithSecurity.mockImplementation(async (_url: string, body: { action: string }) => {
    if (body.action === "writing_prompts") return jsonResponse(writingPrompts);
    if (body.action === "documents") return jsonResponse(documentiJurio);
    if (body.action === "save_writing_prompt") {
      return save ? save() : jsonResponse({ id: "nuovo", titolo: "Nuova", obiettivo: "" }, 201);
    }
    return typeof research === "function" ? research() : research;
  });
const researchCalls = () =>
  mocks.fetchWithSecurity.mock.calls.filter((c) => (c[1] as { action: string }).action === "research");

const result = {
  result: {
    testoQuote: "Secondo Cass. 1234/2020, la clausola è nulla.",
    fonti: [{ id: "abc", titolo: "1234/2020", score: 0.91 }],
  },
};

const search = (text = "nullità clausola di rinuncia all'indennità") => {
  fireEvent.change(screen.getByPlaceholderText(/intelligenza artificiale/), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Cerca Fonti e Redigi" }));
};

describe("Search (Ricerca e inserimento)", () => {
  beforeEach(() => {
    mocks.fetchWithSecurity.mockReset();
    route(sseResponse([SSE_DONE]));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("con un modello scelto invia solo il modello: niente istruzioni scritte", async () => {
    render(<Search />);
    expect(await screen.findByRole("group", { name: "Istruzioni Jurio" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Le tue istruzioni" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Istruzioni (facoltative)"), { target: { value: "testo scritto prima" } });
    fireEvent.change(screen.getByLabelText("Modello di istruzioni"), { target: { value: "sent" } });
    expect(screen.getByText("Stile della motivazione in diritto")).toBeInTheDocument();
    expect(screen.queryByLabelText("Istruzioni (facoltative)")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Salva istruzione per riutilizzarla")).not.toBeInTheDocument();
    search("concetto");
    await waitFor(() => expect(researchCalls()).toHaveLength(1));
    expect(researchCalls()[0][1]).toEqual({
      action: "research",
      contesto: "concetto",
      promptIndirizzamento: "",
      promptId: "sent",
      filters: [],
    });
    expect(screen.getByRole("link", { name: "Gestisci" })).toHaveAttribute(
      "href",
      "https://jurio.it/profilo/prompt-builder#istruzioni-scrittura"
    );
  });

  it("il campo istruzioni è più alto e accetta fino a 10.000 caratteri", () => {
    render(<Search />);
    const campo = screen.getByLabelText("Istruzioni (facoltative)");
    expect(campo).toHaveAttribute("maxLength", "10000");
    expect(Number(campo.getAttribute("rows"))).toBeGreaterThanOrEqual(4);
  });

  it("senza modello invia le istruzioni scritte dall'utente", async () => {
    render(<Search />);
    fireEvent.change(screen.getByLabelText("Istruzioni (facoltative)"), { target: { value: " tono formale " } });
    search("concetto");
    await waitFor(() => expect(researchCalls()).toHaveLength(1));
    expect(researchCalls()[0][1]).toEqual({
      action: "research",
      contesto: "concetto",
      promptIndirizzamento: "tono formale",
      filters: [],
    });
  });

  it.each([
    ["titolo", { titolo: "", obiettivo: "Atti" }],
    ["obiettivo", { titolo: "Tono", obiettivo: " " }],
  ])("'Salva istruzione' senza %s blocca prima di qualsiasi chiamata", async (_l, campi) => {
    render(<Search />);
    const flag = screen.getByLabelText("Salva istruzione per riutilizzarla");
    expect(flag).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Istruzioni (facoltative)"), { target: { value: "tono formale" } });
    fireEvent.click(flag);
    fireEvent.change(screen.getByLabelText("Titolo dell'istruzione"), { target: { value: campi.titolo } });
    fireEvent.change(screen.getByLabelText("Obiettivo dell'istruzione"), { target: { value: campi.obiettivo } });
    search("concetto");
    expect(await screen.findByText("Per salvare l'istruzione indica titolo e obiettivo.")).toBeInTheDocument();
    expect(researchCalls()).toHaveLength(0);
    expect(mocks.fetchWithSecurity).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "save_writing_prompt" }));
  });

  it("salva l'istruzione con titolo e obiettivo, poi la usa come modello per la redazione", async () => {
    route(sseResponse([SSE_DONE]), async () =>
      jsonResponse({ id: "nuovo", titolo: "Tono formale", obiettivo: "Atti di parte" }, 201)
    );
    render(<Search />);
    await screen.findByRole("group", { name: "Le tue istruzioni" });
    fireEvent.change(screen.getByLabelText("Istruzioni (facoltative)"), { target: { value: " tono formale " } });
    fireEvent.click(screen.getByLabelText("Salva istruzione per riutilizzarla"));
    fireEvent.change(screen.getByLabelText("Titolo dell'istruzione"), { target: { value: " Tono formale " } });
    const obiettivo = screen.getByLabelText("Obiettivo dell'istruzione");
    expect(obiettivo.tagName).toBe("TEXTAREA");
    expect(obiettivo).toHaveAttribute("maxLength", "1000");
    fireEvent.change(obiettivo, { target: { value: " Atti di parte " } });
    search("concetto");
    await waitFor(() => expect(researchCalls()).toHaveLength(1));
    const actions = mocks.fetchWithSecurity.mock.calls.map((c) => (c[1] as { action: string }).action);
    expect(actions.indexOf("save_writing_prompt")).toBeLessThan(actions.indexOf("research"));
    expect(mocks.fetchWithSecurity).toHaveBeenCalledWith("https://wordagent.test", {
      action: "save_writing_prompt",
      titolo: "Tono formale",
      obiettivo: "Atti di parte",
      testo: "tono formale",
    });
    expect(researchCalls()[0][1]).toEqual({
      action: "research",
      contesto: "concetto",
      promptIndirizzamento: "",
      promptId: "nuovo",
      filters: [],
    });
    await waitFor(() => expect(screen.getByLabelText("Modello di istruzioni")).toHaveValue("nuovo"));
    expect(screen.getByRole("option", { name: "Tono formale" })).toBeInTheDocument();
  });

  it("se il salvataggio fallisce non avvia la redazione (nessuna quota AI consumata)", async () => {
    route(sseResponse([SSE_DONE]), async () =>
      jsonResponse({ error: "Bad Request", details: "Hai raggiunto il massimo di 50 istruzioni salvate." }, 409)
    );
    render(<Search />);
    fireEvent.change(screen.getByLabelText("Istruzioni (facoltative)"), { target: { value: "tono formale" } });
    fireEvent.click(screen.getByLabelText("Salva istruzione per riutilizzarla"));
    fireEvent.change(screen.getByLabelText("Titolo dell'istruzione"), { target: { value: "Tono" } });
    fireEvent.change(screen.getByLabelText("Obiettivo dell'istruzione"), { target: { value: "Atti" } });
    search("concetto");
    expect(await screen.findByText(/massimo di 50 istruzioni/)).toBeInTheDocument();
    expect(researchCalls()).toHaveLength(0);
  });

  it("se l'elenco delle istruzioni non si carica la redazione resta disponibile", async () => {
    mocks.fetchWithSecurity.mockImplementation(async (_url: string, body: { action: string }) => {
      if (body.action === "writing_prompts") throw new Error("rete");
      if (body.action === "documents") return jsonResponse(documentiJurio);
      return sseResponse([SSE_DONE]);
    });
    render(<Search />);
    expect(await screen.findByText("Impossibile caricare le istruzioni salvate.")).toBeInTheDocument();
    search("concetto");
    await waitFor(() => expect(researchCalls()).toHaveLength(1));
  });

  it("invia action=research con contesto e istruzioni", async () => {
    route(sseResponse([SSE_DONE]));
    render(<Search />);
    search("concetto");
    await waitFor(() => expect(researchCalls()).toHaveLength(1));
    expect(researchCalls()[0][1]).toEqual({
      action: "research",
      contesto: "concetto",
      promptIndirizzamento: "",
      filters: [],
    });
  });

  it("mostra la sintesi e le fonti restituite", async () => {
    route(sseResponse([sseEvent(result), SSE_DONE]));
    render(<Search />);
    search();
    expect(await screen.findByDisplayValue(/la clausola è nulla/)).toBeInTheDocument();
    expect(screen.getByLabelText("Esito della ricerca")).toHaveAttribute("rows", "12");
    expect(screen.getByRole("link", { name: "Provvedimento giuridico 1234/2020" })).toHaveAttribute(
      "href",
      "https://jurio.it/giurisprudenza/abc"
    );
    expect(screen.getByText("91%")).toBeInTheDocument();
  });

  it("senza fonti pertinenti mostra il testo con l'avviso e nessuna fonte", async () => {
    route(
      sseResponse([
        sseEvent({ result: { testoQuote: "Testo dal solo prompt.", fonti: [], senzaFonti: true } }),
        SSE_DONE,
      ])
    );
    render(<Search />);
    search();
    expect(await screen.findByDisplayValue("Testo dal solo prompt.")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Nessuna fonte pertinente in banca dati.");
    expect(screen.queryByText("Fonti utilizzate")).not.toBeInTheDocument();
  });

  it("con fonti non mostra l'avviso", async () => {
    route(sseResponse([sseEvent({ result: { ...result.result, senzaFonti: false } }), SSE_DONE]));
    render(<Search />);
    search();
    expect(await screen.findByDisplayValue(/la clausola è nulla/)).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByText("Fonti utilizzate")).toBeInTheDocument();
  });

  it("un testo vuoto è un errore, non un testo da inserire", async () => {
    route(sseResponse([sseEvent({ result: { testoQuote: "", fonti: [], senzaFonti: true } }), SSE_DONE]));
    render(<Search />);
    search();
    expect(
      await screen.findByText("Non è stato possibile redigere il testo: riformula il concetto o le istruzioni.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Inserisci" })).not.toBeInTheDocument();
  });

  it("mostra il caricamento finché l'elenco delle istruzioni non arriva", async () => {
    let rispondi: (r: Response) => void = () => {};
    mocks.fetchWithSecurity.mockImplementation((_url: string, body: { action: string }) =>
      body.action === "writing_prompts"
        ? new Promise<Response>((resolve) => (rispondi = resolve))
        : body.action === "documents"
          ? Promise.resolve(jsonResponse(documentiJurio))
          : Promise.resolve(sseResponse([SSE_DONE]))
    );
    render(<Search />);
    const select = screen.getByLabelText("Modello di istruzioni");
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute("aria-busy", "true");
    const riquadro = within(select.closest(".form-group") as HTMLElement);
    expect(riquadro.getByText("Caricamento…")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Caricamento delle istruzioni…" })).toBeInTheDocument();
    // intanto si possono già scrivere istruzioni proprie
    expect(screen.getByLabelText("Istruzioni (facoltative)")).toBeEnabled();

    rispondi(jsonResponse(writingPrompts));
    await waitFor(() => expect(select).toBeEnabled());
    expect(riquadro.queryByText("Caricamento…")).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Nessun modello: scrivo le mie istruzioni" })).toBeInTheDocument();
  });

  describe("documenti di Jurio", () => {
    it("elenca i documenti con fascicolo e stato, con note e link per caricarli", async () => {
      render(<Search />);
      expect(await screen.findByText("Contratto fornitura.pdf")).toBeInTheDocument();
      expect(screen.getByText("Fascicolo: Scrooge c. Rossi")).toBeInTheDocument();
      expect(screen.getByText("In elaborazione")).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: /Scansione\.pdf/ })).toBeDisabled();
      expect(screen.getByRole("link", { name: "Carica su Jurio" })).toHaveAttribute("href", expect.stringMatching(/\/profilo$/));
      expect(screen.getByText(/Jurio ne legge i passaggi pertinenti/)).toBeInTheDocument();
    });

    it("filtra per nome e per fascicolo", async () => {
      render(<Search />);
      await screen.findByText("Contratto fornitura.pdf");
      fireEvent.change(screen.getByLabelText("Filtra per fascicolo"), { target: { value: "f1" } });
      expect(screen.queryByText("Mail Rossi.eml")).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Filtra per fascicolo"), { target: { value: "" } });
      fireEvent.change(screen.getByLabelText("Cerca tra i documenti"), { target: { value: "mail" } });
      expect(screen.getByText("Mail Rossi.eml")).toBeInTheDocument();
      expect(screen.queryByText("Contratto fornitura.pdf")).not.toBeInTheDocument();
    });

    it("invia i documenti scelti e mostra quelli usati e gli avvisi", async () => {
      route(
        sseResponse([
          sseEvent({
            result: {
              testoQuote: "Diffida basata sul contratto.",
              fonti: [],
              senzaFonti: true,
              documentiUsati: [{ id: "d1", nome: "Contratto fornitura.pdf" }],
              avvisiDocumenti: ["Mail Rossi.eml: il documento è ancora in fase di elaborazione."],
            },
          }),
          SSE_DONE,
        ])
      );
      render(<Search />);
      fireEvent.click(await screen.findByRole("checkbox", { name: /Contratto fornitura\.pdf/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Mail Rossi\.eml/ }));
      expect(screen.getByRole("list", { name: "Documenti selezionati" })).toBeInTheDocument();
      search("diffida a Mario Rossi");
      await waitFor(() => expect(researchCalls()).toHaveLength(1));
      expect(researchCalls()[0][1]).toMatchObject({ action: "research", docs: ["d1", "d2"] });
      expect(await screen.findByText("Documenti utilizzati")).toBeInTheDocument();
      expect(screen.getByText(/ancora in fase di elaborazione/)).toBeInTheDocument();
      expect(screen.getByRole("note")).toHaveTextContent("e dei tuoi documenti");
    });

    it("al massimo 5 documenti", async () => {
      const molti = Array.from({ length: 6 }, (_, i) => ({
        id: `m${i}`, nome: `Doc ${i}.pdf`, data: null, stato: "pronto", fascicoli: [],
      }));
      mocks.fetchWithSecurity.mockImplementation(async (_u: string, body: { action: string }) =>
        body.action === "documents" ? jsonResponse({ max: 5, documenti: molti }) : jsonResponse(writingPrompts)
      );
      render(<Search />);
      await screen.findByText("Doc 0.pdf");
      for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`Doc ${i}\\.pdf`) }));
      expect(screen.getByRole("checkbox", { name: /Doc 5\.pdf/ })).toBeDisabled();
      expect(screen.getByText("Hai raggiunto il massimo di 5 documenti.")).toBeInTheDocument();
    });
  });

  describe("informazioni mancanti", () => {
    const domande = {
      esito: "domande",
      giro: 1,
      maxGiri: 5,
      motivo: "Per una diffida efficace servono alcuni dati.",
      domande: [
        { id: "parte", domanda: "Chi è la parte assistita?", tipo: "testo_breve", obbligatoria: true },
        { id: "fatti", domanda: "Inadempimento contestato", tipo: "testo_lungo", obbligatoria: false },
        { id: "importo", domanda: "Somma da recuperare", tipo: "importo", obbligatoria: false },
        { id: "termine", domanda: "Termine per adempiere", tipo: "data", obbligatoria: false },
        {
          id: "tipo",
          domanda: "Tipologia di diffida",
          tipo: "scelta",
          opzioni: ["Messa in mora (art. 1219 c.c.)", "Diffida ad adempiere (art. 1454 c.c.)"],
          obbligatoria: false,
        },
      ],
    };
    const testo = { result: { testoQuote: "Diffida a Mario Rossi per conto di Alfa S.r.l.", fonti: [], senzaFonti: true } };

    /** Primo giro → domande; secondo giro → testo. */
    const dueGiri = () => {
      let giro = 0;
      route(async () =>
        ++giro === 1 ? sseResponse([sseEvent({ result: domande }), SSE_DONE]) : sseResponse([sseEvent(testo), SSE_DONE])
      );
    };

    it("mostra un campo per domanda in base al tipo di risposta", async () => {
      dueGiri();
      render(<Search />);
      search("diffida a Mario Rossi");
      expect(await screen.findByRole("heading", { name: "Servono alcune informazioni" })).toBeInTheDocument();
      expect(screen.getByText("Per una diffida efficace servono alcuni dati.")).toBeInTheDocument();
      expect(screen.getByLabelText(/Chi è la parte assistita\?/)).toHaveAttribute("type", "text");
      expect(screen.getByLabelText(/Inadempimento contestato/).tagName).toBe("TEXTAREA");
      expect(screen.getByLabelText(/Somma da recuperare/)).toHaveAttribute("type", "number");
      expect(screen.getByLabelText(/Termine per adempiere/)).toHaveAttribute("type", "date");
      expect(screen.getByRole("group", { name: /Tipologia di diffida/ })).toBeInTheDocument();
      expect(screen.getAllByRole("radio")).toHaveLength(2);
      expect(screen.getByText(/Le domande non consumano richieste AI del mese\./)).toBeInTheDocument();
      expect(screen.getByText(/Se serve, seguiranno altre domande/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Inserisci" })).not.toBeInTheDocument();
    });

    it("'Invia le risposte' richiede le obbligatorie e invia le risposte in forma leggibile", async () => {
      dueGiri();
      render(<Search />);
      search("diffida a Mario Rossi");
      expect(await screen.findByText("Domande 1 di 5")).toBeInTheDocument();
      const completa = screen.getByRole("button", { name: "Invia le risposte" });
      expect(completa).toBeDisabled();
      fireEvent.change(screen.getByLabelText(/Chi è la parte assistita\?/), { target: { value: "Alfa S.r.l." } });
      fireEvent.change(screen.getByLabelText(/Somma da recuperare/), { target: { value: "1500.5" } });
      fireEvent.change(screen.getByLabelText(/Termine per adempiere/), { target: { value: "2026-12-31" } });
      fireEvent.click(screen.getByRole("radio", { name: "Diffida ad adempiere (art. 1454 c.c.)" }));
      expect(completa).toBeEnabled();
      fireEvent.click(completa);
      await waitFor(() => expect(researchCalls()).toHaveLength(2));
      expect(researchCalls()[1][1]).toEqual({
        action: "research",
        contesto: "diffida a Mario Rossi",
        promptIndirizzamento: "",
        informazioni: [
          { domanda: "Chi è la parte assistita?", risposta: "Alfa S.r.l." },
          { domanda: "Inadempimento contestato", risposta: "" },
          { domanda: "Somma da recuperare", risposta: "€ 1.500,50" },
          { domanda: "Termine per adempiere", risposta: "31/12/2026" },
          { domanda: "Tipologia di diffida", risposta: "Diffida ad adempiere (art. 1454 c.c.)" },
        ],
        giro: 1,
        filters: [],
      });
      expect(await screen.findByDisplayValue(/Diffida a Mario Rossi/)).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Servono alcune informazioni" })).not.toBeInTheDocument();
    });

    it("'Redigi comunque' redige anche senza le obbligatorie, con segnaposto", async () => {
      dueGiri();
      render(<Search />);
      search("diffida a Mario Rossi");
      fireEvent.click(await screen.findByRole("button", { name: /Redigi comunque/ }));
      await waitFor(() => expect(researchCalls()).toHaveLength(2));
      expect(researchCalls()[1][1]).toEqual({
        action: "research",
        contesto: "diffida a Mario Rossi",
        promptIndirizzamento: "",
        informazioni: domande.domande.map((d) => ({ domanda: d.domanda, risposta: "" })),
        giro: 1,
        redigiComunque: true,
        filters: [],
      });
      expect(await screen.findByDisplayValue(/Diffida a Mario Rossi/)).toBeInTheDocument();
    });

    it("più giri: accumula le risposte e all'ultimo giro propone 'Completa e redigi'", async () => {
      const giro2 = {
        esito: "domande",
        giro: 5,
        maxGiri: 5,
        motivo: "Ancora un dato.",
        domande: [{ id: "prove", domanda: "Ci sono prove scritte?", tipo: "testo_breve", obbligatoria: false }],
      };
      let n = 0;
      route(async () => {
        n += 1;
        if (n === 1) return sseResponse([sseEvent({ result: domande }), SSE_DONE]);
        if (n === 2) return sseResponse([sseEvent({ result: giro2 }), SSE_DONE]);
        return sseResponse([sseEvent(testo), SSE_DONE]);
      });
      render(<Search />);
      search("diffida a Mario Rossi");
      fireEvent.change(await screen.findByLabelText(/Chi è la parte assistita\?/), { target: { value: "Scrooge S.r.l." } });
      fireEvent.click(screen.getByRole("button", { name: "Invia le risposte" }));
      expect(await screen.findByText("Domande 5 di 5")).toBeInTheDocument();
      expect(screen.getByText(/Ultimo giro di domande/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(/Ci sono prove scritte\?/), { target: { value: "Email del 3 marzo" } });
      fireEvent.click(screen.getByRole("button", { name: "Completa e redigi" }));
      await waitFor(() => expect(researchCalls()).toHaveLength(3));
      const terzo = researchCalls()[2][1] as { informazioni: { domanda: string; risposta: string }[]; giro: number };
      expect(terzo.giro).toBe(5);
      expect(terzo.informazioni).toHaveLength(6);
      expect(terzo.informazioni[0]).toEqual({ domanda: "Chi è la parte assistita?", risposta: "Scrooge S.r.l." });
      expect(terzo.informazioni[5]).toEqual({ domanda: "Ci sono prove scritte?", risposta: "Email del 3 marzo" });
      expect(await screen.findByDisplayValue(/Diffida a Mario Rossi/)).toBeInTheDocument();
    });

    it("se l'invio delle risposte fallisce, il nuovo tentativo non le duplica", async () => {
      let n = 0;
      route(async () => {
        n += 1;
        if (n === 1) return sseResponse([sseEvent({ result: domande }), SSE_DONE]);
        if (n === 2) return sseResponse([], { ok: false, status: 500 });
        return sseResponse([sseEvent(testo), SSE_DONE]);
      });
      render(<Search />);
      search("diffida a Mario Rossi");
      fireEvent.change(await screen.findByLabelText(/Chi è la parte assistita\?/), { target: { value: "Alfa" } });
      fireEvent.click(screen.getByRole("button", { name: "Invia le risposte" }));
      expect(await screen.findByText("Errore server: 500")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Invia le risposte" }));
      await waitFor(() => expect(researchCalls()).toHaveLength(3));
      expect((researchCalls()[2][1] as { informazioni: unknown[] }).informazioni).toHaveLength(5);
    });

    it("una nuova ricerca dal pulsante principale riparte dal primo giro", async () => {
      dueGiri();
      render(<Search />);
      search("diffida a Mario Rossi");
      await screen.findByRole("heading", { name: "Servono alcune informazioni" });
      fireEvent.click(screen.getByRole("button", { name: "Cerca Fonti e Redigi" }));
      await waitFor(() => expect(researchCalls()).toHaveLength(2));
      expect(researchCalls()[1][1]).not.toHaveProperty("informazioni");
      expect(researchCalls()[1][1]).not.toHaveProperty("redigiComunque");
    });
  });

  it("ricompone un evento SSE spezzato su due letture di rete", async () => {
    const ev = sseEvent(result);
    route(sseResponse([ev.slice(0, 30), ev.slice(30), SSE_DONE]));
    render(<Search />);
    search();
    expect(await screen.findByDisplayValue(/la clausola è nulla/)).toBeInTheDocument();
  });

  it("mostra l'errore se la richiesta fallisce", async () => {
    route(sseResponse([], { ok: false, status: 500 }));
    render(<Search />);
    search();
    expect(await screen.findByText("Errore server: 500")).toBeInTheDocument();
  });

  it("mostra l'errore inviato nello stream", async () => {
    route(sseResponse([sseEvent({ error: { message: "Servizio non disponibile" } }), SSE_DONE]));
    render(<Search />);
    search();
    expect(await screen.findByText("Servizio non disponibile")).toBeInTheDocument();
  });

  it("chiama l'endpoint wordAgent configurato per l'ambiente", async () => {
    route(sseResponse([sseEvent(result), SSE_DONE]));
    render(<Search />);
    search();
    await waitFor(() => expect(mocks.fetchWithSecurity).toHaveBeenCalledWith("https://wordagent.test", expect.any(Object)));
  });

  it("'Cattura da Word' copia la selezione nel campo contesto", async () => {
    installWordMock({ selectionText: "Testo selezionato" });
    render(<Search />);
    fireEvent.click(screen.getByRole("button", { name: "Cattura da Word" }));
    expect(await screen.findByDisplayValue("Testo selezionato")).toBeInTheDocument();
  });

  it("'Inserisci' sostituisce la selezione con la sintesi (solo su azione esplicita)", async () => {
    const word = installWordMock();
    writeMemoryState("search_testoQuote", "Sintesi approvata");
    render(<Search />);
    expect(word.selection.insertText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Inserisci" }));
    await waitFor(() => expect(word.selection.insertText).toHaveBeenCalledWith("Sintesi approvata", "Replace"));
  });

  it("'Commento' inserisce la sintesi come commento sulla selezione", async () => {
    const word = installWordMock();
    writeMemoryState("search_testoQuote", "Sintesi approvata");
    render(<Search />);
    fireEvent.click(screen.getByRole("button", { name: "Commento" }));
    await waitFor(() => expect(word.selection.insertComment).toHaveBeenCalledWith("[Jurio AI] Sintesi approvata"));
  });

  it("non scrive il contesto nel localStorage", () => {
    render(<Search />);
    fireEvent.change(screen.getByPlaceholderText(/intelligenza artificiale/), { target: { value: "fatti riservati" } });
    expect(localStorage.length).toBe(0);
  });
});
