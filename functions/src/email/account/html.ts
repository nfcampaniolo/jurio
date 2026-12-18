import { SITE_URL, button, callout, escapeHtml, link, paragraph, renderEmailLayout } from "../_layout";

export interface InactivityNoticeEmailData {
  nome: string;
  chat: number;
  analisi: number;
  /** Data della cancellazione, già formattata (es. "18 gennaio 2027"). */
  deleteOnLabel: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function itemsLabel({ chat, analisi }: Pick<InactivityNoticeEmailData, "chat" | "analisi">): string {
  const parts = [
    chat > 0 ? plural(chat, "conversazione", "conversazioni") : "",
    analisi > 0 ? plural(analisi, "deep analysis", "deep analysis") : "",
  ].filter(Boolean);
  return parts.join(" e ");
}

export const inactivityNoticeSubject = ({ deleteOnLabel }: Pick<InactivityNoticeEmailData, "deleteOnLabel">): string =>
  `Alcune conversazioni su Jurio verranno cancellate il ${deleteOnLabel}`;

/** Comunicazione di servizio: si invia anche a chi ha disattivato le comunicazioni facoltative. */
export const generateInactivityNoticeEmail = (data: InactivityNoticeEmailData): string => {
  const items = escapeHtml(itemsLabel(data));
  const data_ = escapeHtml(data.deleteOnLabel);
  return renderEmailLayout({
    title: "Conversazioni in scadenza | Jurio",
    preheader: `${itemsLabel(data)} non aperte da quasi due anni verranno cancellate il ${data.deleteOnLabel}.`,
    eyebrow: "Conservazione dei dati",
    heading: "Alcune conversazioni stanno per essere cancellate",
    body: `
      ${paragraph(`Ciao ${escapeHtml(data.nome)},`)}
      ${paragraph(`nel tuo account ci sono <strong>${items}</strong> che non apri né modifichi da quasi due anni.`)}
      ${paragraph(`Per proteggere i tuoi dati e quelli dei tuoi clienti, Jurio cancella le conversazioni e le deep analysis inattive da 24 mesi. Queste verranno eliminate il <strong>${data_}</strong>.`)}
      ${callout("<strong>Vuoi conservarle?</strong> Basta aprirle su Jurio prima di quella data: il conteggio riparte da zero. Se non ti servono più, non devi fare nulla.", "accent")}
      ${button(SITE_URL, "Apri Jurio")}
    `,
    footerNote: `È una comunicazione di servizio legata al tuo account. Le durate di conservazione sono indicate nell'${link(`${SITE_URL}/privacy`, "informativa privacy")}.`,
  });
};
