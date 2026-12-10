import { describe, expect, it } from "vitest";
import {
  digestLeadCount,
  generateLeadsDigestEmail,
  leadsDigestSubject,
  type LeadsDigestData,
} from "../../../../functions/src/email/internal/html";

const lead = (name: string, status = "Prova") => ({
  email: `${name.toLowerCase()}@example.com`,
  name,
  status,
  details: ["Collegato a Claude: 12 richieste MCP", "<script>x</script>"],
});

const empty: LeadsDigestData = {
  dateLabel: "11 dicembre 2026",
  deniedNoPlan: [],
  trialsEnding: [],
  trialsConnected: [],
  paidExpiring: [],
  trialsNotConnected: 0,
};

describe("leads digest HTML", () => {
  it("conta i contatti e compone l'oggetto solo con le sezioni presenti", () => {
    const data = { ...empty, deniedNoPlan: [lead("Ada")], trialsEnding: [lead("Bea"), lead("Cleo")] };

    expect(digestLeadCount(data)).toBe(3);
    expect(leadsDigestSubject(data)).toBe("Contatti Jurio del 11 dicembre 2026: 1 senza piano su MCP, 2 prove in scadenza");
    expect(leadsDigestSubject({ ...empty, trialsConnected: [lead("Ada")], paidExpiring: [lead("Bea")] }))
      .toBe("Contatti Jurio del 11 dicembre 2026: 1 prove collegate, 1 clienti in scadenza");
  });

  it("mostra le sezioni in ordine di priorità, con link mailto e dettagli sanificati", () => {
    const html = generateLeadsDigestEmail({
      ...empty,
      deniedNoPlan: [lead("Ada", "Senza piano (era Business annuale)")],
      paidExpiring: [lead("Bea", "Essential annuale")],
      trialsNotConnected: 4,
    });

    expect(html).toContain("Senza piano, ma usano ancora Jurio dall'assistente AI (1)");
    expect(html.indexOf("Senza piano, ma usano")).toBeLessThan(html.indexOf("Clienti in scadenza entro 3 giorni"));
    expect(html).not.toContain("Prove in scadenza entro 2 giorni");
    expect(html).toContain("mailto:ada@example.com?subject=Jurio%3A%20posso%20aiutarti%3F");
    expect(html).toContain("Senza piano (era Business annuale)");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>x");
    expect(html).toContain("ci sono 4 prove attive");
    expect(html).toContain("Non inoltrarlo fuori dal team");
    expect(html).not.toContain("Il team di Jurio");
  });

  it("usa il singolare per una sola prova non collegata", () => {
    const html = generateLeadsDigestEmail({ ...empty, trialsConnected: [lead("Ada")], trialsNotConnected: 1 });

    expect(html).toContain("c'è 1 prova attiva");
  });
});
