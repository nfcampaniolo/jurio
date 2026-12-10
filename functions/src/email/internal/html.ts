import { emailTheme as t } from "../emailStyles";
import { escapeHtml, link, paragraph, renderEmailLayout, sectionLabel } from "../_layout";

/**
 * Riepilogo giornaliero interno dei contatti caldi (destinatario: il team).
 * Contiene indirizzi email degli utenti: resta interno e i documenti `mail` scadono dopo 90 giorni.
 */

export interface DigestLead {
  email: string;
  name: string;
  /** Piano o stato, es. "Prova", "Essential annuale", "Senza piano (era Business annuale)". */
  status: string;
  /** Dettagli in testo semplice (vengono sanificati qui). */
  details: string[];
}

export interface LeadsDigestData {
  /** Data del riepilogo già formattata, es. "11 dicembre 2026". */
  dateLabel: string;
  deniedNoPlan: DigestLead[];
  trialsEnding: DigestLead[];
  trialsConnected: DigestLead[];
  paidExpiring: DigestLead[];
  /** Prove attive non ancora collegate a un assistente AI (solo il numero). */
  trialsNotConnected: number;
}

export const digestLeadCount = (d: LeadsDigestData) =>
  d.deniedNoPlan.length + d.trialsEnding.length + d.trialsConnected.length + d.paidExpiring.length;

export const leadsDigestSubject = (d: LeadsDigestData): string => {
  const parts: string[] = [];
  if (d.deniedNoPlan.length) parts.push(`${d.deniedNoPlan.length} senza piano su MCP`);
  if (d.trialsEnding.length) parts.push(`${d.trialsEnding.length} prove in scadenza`);
  if (d.trialsConnected.length) parts.push(`${d.trialsConnected.length} prove collegate`);
  if (d.paidExpiring.length) parts.push(`${d.paidExpiring.length} clienti in scadenza`);
  return `Contatti Jurio del ${d.dateLabel}: ${parts.join(", ")}`;
};

const leadTable = (leads: DigestLead[]) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px 0; border:1px solid ${t.border}; border-radius:10px; border-collapse:separate;">
    ${leads.map((lead, index) => {
      const border = index ? ` border-top:1px solid ${t.border};` : "";
      const mailto = `mailto:${lead.email}?subject=${encodeURIComponent("Jurio: posso aiutarti?")}`;
      return `
    <tr>
      <td valign="top" style="padding:12px 16px; width:42%; font-size:14px; color:${t.text};${border}">
        <strong>${escapeHtml(lead.name)}</strong><br />
        ${link(mailto, escapeHtml(lead.email))}
      </td>
      <td valign="top" style="padding:12px 16px; font-size:13px; line-height:1.6; color:${t.muted};${border}">
        <strong style="color:${t.text};">${escapeHtml(lead.status)}</strong><br />
        ${lead.details.map(escapeHtml).join("<br />")}
      </td>
    </tr>`;
    }).join("")}
  </table>`;

const section = (title: string, hint: string, leads: DigestLead[]) =>
  leads.length
    ? `${sectionLabel(`${title} (${leads.length})`)}${paragraph(hint, "margin:0 0 8px 0; font-size:13px; color:#5f6672;")}${leadTable(leads)}`
    : "";

export const generateLeadsDigestEmail = (d: LeadsDigestData) =>
  renderEmailLayout({
    title: "Contatti caldi | Jurio",
    preheader: leadsDigestSubject(d),
    eyebrow: "Notifica interna",
    heading: `Contatti caldi del ${escapeHtml(d.dateLabel)}`,
    body: `
      ${paragraph("Chi contattare oggi, in ordine di priorità. Un messaggio personale a questi utenti converte più di qualsiasi email automatica: clicca sull'indirizzo per scrivere.")}
      ${section("Senza piano, ma usano ancora Jurio dall'assistente AI", "Nelle ultime 24 ore hanno chiamato Jurio via MCP e sono stati rifiutati per piano mancante.", d.deniedNoPlan)}
      ${section("Prove in scadenza entro 2 giorni", "Ordinate per attività: chi ha usato di più è il più vicino all'acquisto.", d.trialsEnding)}
      ${section("Prove attive con Jurio collegato", "Hanno collegato Jurio a un assistente AI: buon momento per chiedere com'è andata.", d.trialsConnected)}
      ${section("Clienti in scadenza entro 3 giorni", "Hanno già ricevuto il promemoria automatico: un contatto diretto aiuta il rinnovo.", d.paidExpiring)}
      ${d.trialsNotConnected ? paragraph(`Inoltre ${d.trialsNotConnected === 1 ? "c'è 1 prova attiva" : `ci sono ${d.trialsNotConnected} prove attive`} non ancora collegata a un assistente AI.`, "margin-top:20px; font-size:13px; color:#5f6672;") : ""}
    `,
    footerNote: "Riepilogo automatico generato ogni mattina solo se ci sono contatti da segnalare. Non inoltrarlo fuori dal team: contiene dati personali degli utenti.",
    signature: false,
  });
