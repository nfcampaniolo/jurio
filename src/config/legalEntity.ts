/**
 * Fornitore del servizio e titolare del trattamento, per il footer dell'app.
 * Stessi valori di public/legal-entity.js (pagine statiche) e functions/src/legalEntity.ts (email):
 * li confronta tests/hosting/config/legalEntity.test.ts. Alla costituzione della società si aggiornano tutti e tre.
 */
export interface LegalEntity {
  /** Denominazione mostrata: "Jurio S.r.l." alla costituzione. */
  name: string;
  /** Sede legale: l'indirizzo completo alla costituzione. */
  address: string;
  email: string;
  pec: string;
  vatNumber: string;
  /** Codice fiscale, se diverso dalla P.IVA. */
  taxCode: string;
  /** Es. "TO-1234567". */
  rea: string;
  /** Es. "10.000,00 i.v.". */
  shareCapital: string;
}

/** I campi societari restano vuoti finché la società non è costituita. */
export const LEGAL_ENTITY: Readonly<LegalEntity> = {
  name: "Jurio",
  address: "Torino, Italia",
  email: "contatti@jurio.it",
  pec: "",
  vatNumber: "",
  taxCode: "",
  rea: "",
  shareCapital: "",
};

/** Riga con i dati societari; vuota finché non c'è almeno uno di P.IVA, C.F., REA, capitale o PEC. */
export function legalEntityDetails(e: LegalEntity = LEGAL_ENTITY): string {
  const parts: string[] = [];
  if (e.vatNumber && (!e.taxCode || e.taxCode === e.vatNumber)) {
    parts.push(`${e.taxCode ? "C.F. e P.IVA" : "P.IVA"} ${e.vatNumber}`);
  } else {
    if (e.taxCode) parts.push(`C.F. ${e.taxCode}`);
    if (e.vatNumber) parts.push(`P.IVA ${e.vatNumber}`);
  }
  if (e.rea) parts.push(`REA ${e.rea}`);
  if (e.shareCapital) parts.push(`Capitale sociale € ${e.shareCapital}`);
  if (e.pec) parts.push(`PEC ${e.pec}`);
  if (!parts.length) return "";
  return [e.name, `Sede legale: ${e.address}`, ...parts].join(" · ");
}
