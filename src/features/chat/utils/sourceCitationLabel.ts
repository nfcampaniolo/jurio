import type { Source } from "@/interfaces/interfaces";

function normalizeLabel(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/gi, "")
    .toUpperCase();
}

export function getSourceCitationLabel(source: Source, fallback = "Documento"): string {
  const court = source.organo_giudicante?.trim() ?? "";
  const section = source.sezione?.trim() ?? "";
  const identifier = source.identificativo?.trim() ?? "";
  const number = source.numero_sentenza?.trim() ?? "";

  const date = source.data_pubblicazione?.trim() ?? "";

  if (!number && (court || section)) {
    return [court, section, date].filter(Boolean).join(" · ");
  }

  if (identifier) {
    if (court && normalizeLabel(identifier) === normalizeLabel(court)) {
      return `${court} n. ${number}`;
    }

    const normalizedIdentifier = normalizeLabel(identifier);
    const normalizedCourt = normalizeLabel(court);
    return court && !normalizedIdentifier.startsWith(normalizedCourt)
      ? `${court}: ${identifier}`
      : identifier;
  }

  if (number) return `${court || "Sent."} n. ${number}`;
  return fallback;
}

/**
 * Una fonte giurisprudenziale con il solo organo ("CORTE DI CASSAZIONE"), senza numero né data, non si può
 * riconoscere: non va mostrata. Il backend non le produce più, ma restano nelle chat salvate in precedenza.
 */
export function isDisplayableSource(source: Source): boolean {
  if (!source._type?.startsWith("giurisprudenza_")) return true;
  const number = source.numero_sentenza?.trim() ?? "";
  const date = source.data_pubblicazione?.trim() ?? "";
  const identifier = source.identificativo?.trim() ?? "";
  const court = source.organo_giudicante?.trim() ?? "";
  if (number || date) return true;
  return Boolean(identifier) && normalizeLabel(identifier) !== normalizeLabel(court);
}
