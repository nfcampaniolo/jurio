import { SentenceDoc } from "./_interfaces";

function normalizeUpperSpaces(s: string): string {
  return s.replaceAll(/\s+/g, " ").trim();
}

const parseSezione = (sezione?: string): string => {
  if (!sezione) return "sez";
  const s = sezione.toUpperCase();
  if (s.includes("SEZIONI UNITE")) return "unite";
  const mapping: Record<string, string> = {
    "PRIMA": "1", "SECONDA": "2", "TERZA": "3", "QUARTA": "4", 
    "QUINTA": "5", "SESTA": "6", "SETTIMA": "7", "FERIALE":"feriale",
    "II": "2", "III": "3", "IV": "4", "V": "5", "VI": "6", "VII": "7","PLENARIA":"adunanza.plenaria"
  };
  for (const [key, val] of Object.entries(mapping)) {
    if (s.includes(key)) return val;
  }
  return s.includes("PLENARIA") ? "adunanza.plenaria" : "sez";
};

export const generateUrn = (data: SentenceDoc): string => {
  const organoRaw = normalizeUpperSpaces(data.organo_giudicante ?? "");
  const organoUpper = organoRaw.toUpperCase();
  const tipo = data.tipo_documento?.toLowerCase();
  const tipiValidi = ["sentenza", "ordinanza", "decreto"];
  const num = data.numero_sentenza?.toString().trim().split("/")[0].trim();
  const dataSentenza = data.data_sentenza?.split("T")[0];

  if (!tipo || !tipiValidi.includes(tipo) || !dataSentenza || !num || !organoUpper) return "";

  const sezId = parseSezione(data.sezione);

  if (organoUpper.includes("COSTITUZIONALE")) return `urn:nir:corte.costituzionale:${tipo}:${dataSentenza};${num}`;
  if (organoUpper.includes("CASSAZIONE")) {
    const mat = data.materia?.toLowerCase().includes("civile") ? "civile" : "penale";
    const sezPart = sezId === "unite" ? "sezione.unite" : `sezione.${sezId}`;
    return `urn:nir:corte.cassazione;${mat};${sezPart}:${tipo}:${dataSentenza};${num}`;
  }
  if (organoUpper.includes("CONSIGLIO DI STATO")) {
    const sezPart = sezId === "adunanza.plenaria" ? sezId : `sezione.${sezId}`;
    return `urn:nir:consiglio.di.stato:${sezPart}:${tipo}:${dataSentenza};${num}`;
  }
  return ""; 
};

const STOPWORDS_ADMIN = new Set([
  "SUPREMA", "DEL", "DAL", "DELLA", "DELLO", "DEI", "DEGLI", "DELLE",
  "DI", "DA", "AL", "ALLA", "ALLE", "AGLI", "AI", "A", "IL", "LO",
  "LA", "I", "GLI", "LE",
]);

function tokenizeOrgano(s: string): string {
  return s.split(" ")
    .filter((t) => t.length >= 3 && !STOPWORDS_ADMIN.has(t.toUpperCase()))
    .slice(0, 4).map((t) => t.toLowerCase()).join(".");
}

function buildAuthorityCodeECLIFromOrgano(raw?: string): string {
  const s = normalizeUpperSpaces(raw ?? "");
  const upperS = s.toUpperCase();
  if (upperS.includes("CASSAZIONE")) return "CASS";
  if (upperS.includes("COSTITUZIONALE")) return "COST";
  if (upperS.includes("CONSIGLIO DI STATO")) return "CDS";
  if (upperS.includes("CONTI")) return "CCONT"; 
  if (upperS.includes("TRIBUNALE AMMINISTRATIVO") || /\bTAR\b/.test(upperS)) return "TAR";
  if (upperS.includes("APPELLO")) return "CAPP"; 
  if (upperS.includes("TRIBUNALE")) return "TRIB";
  if (upperS.includes("GIUDICE DI PACE")) return "GDP";
  return tokenizeOrgano(s);
}

function buildNumeroSentenza(data: SentenceDoc): string {
  const numero = data.numero_sentenza?.toString().trim() || "";
  if (!numero || numero.includes('/')) return numero;
  const anno = (data.data_sentenza?.trim() || "").split('-')[0];
  return (anno && anno.length === 4) ? `${numero}/${anno}` : numero;
}

function getNumSentenzaECLI(numeroNormalizzato: string): string {
  if (!numeroNormalizzato) return "";
  const parts = numeroNormalizzato.split('/');
  if (parts.length !== 2) return "";
  const parsedNum = parseInt(parts[0].trim(), 10);
  if (Number.isNaN(parsedNum)) return "";
  return `${parts[1].trim()}:${parsedNum}`;
}

function getEcliSuffix(data: SentenceDoc, authority: string): string | null {
  const tipo = data.tipo_documento?.toLowerCase();
  const materia = data.materia?.toLocaleLowerCase();
  if (authority === "CDS") {
    if (tipo === "sentenza") return "SENT";
    if (tipo === "ordinanza") return (data.tipo_ordinanza?.toLowerCase() || "").includes("cautelare") ? "OCAU" : "OCOL";
    if (tipo === "decreto") return (data.tipo_decreto?.toLowerCase() || "").includes("cautelare") ? "DCAU" : "DCOL";
    return null;
  } else if(authority === "CASS"){
    if (materia === "civile") return "CIV";
    if (materia === "penale") return "PEN";
  }
  return ""; 
}

export function generateEcli(data: SentenceDoc): string {
  const authority = buildAuthorityCodeECLIFromOrgano(data.organo_giudicante);
  if (!authority) return "";
  const num = getNumSentenzaECLI(buildNumeroSentenza(data)); 
  if (!num) return "";
  const suffix = getEcliSuffix(data, authority);
  if (suffix === null) return ""; 
  return `ECLI:IT:${authority}:${num}${suffix}`;
}

/**
 * Organi per cui l'ECLI calcolato coincide con quello ufficiale. Per TAR, corti d'appello e tribunali
 * il codice ufficiale contiene la sede (es. TARLAZ), che il calcolo non ricostruisce: lì vale quello salvato.
 */
const ECLI_AUTHORITIES_AFFIDABILI = new Set(["CASS", "COST", "CDS"]);

export interface ParsedEcli {
  authority: string;
  year: string;
  number: number;
  suffix: string;
}

/** "ECLI:IT:CDS:2026:08750DCOL" → { authority: "CDS", year: "2026", number: 8750, suffix: "DCOL" }. */
export function parseEcli(raw: string): ParsedEcli | null {
  const match = /^ECLI:IT:([A-Za-z0-9.]+):(\d{4}):(\d+)([A-Za-z]*)$/.exec(raw.trim());
  if (!match) return null;
  return {
    authority: match[1].toUpperCase(),
    year: match[2],
    number: parseInt(match[3], 10),
    suffix: match[4].toUpperCase(),
  };
}

export interface EcliCorrection {
  ecli: string;
  motivo: "mancante" | "formato non valido" | "autorità diversa" | "numero diverso" | "anno diverso";
}

/**
 * ECLI da scrivere sul documento, o null se quello salvato va tenuto.
 * Si sostituisce un ECLI presente solo quando contraddice i dati del provvedimento (autorità, numero o,
 * se il numero lo riporta, anno), e solo per gli organi il cui ECLI calcolato è affidabile. Una differenza
 * nel solo suffisso (OCAU/OCOL, DCAU/DCOL) non basta: il calcolo lo deduce da campi che possono mancare.
 */
export function ecliCorrection(data: SentenceDoc): EcliCorrection | null {
  const computed = generateEcli(data);
  const current = typeof data.ecli === "string" ? data.ecli.trim() : "";

  if (!current || !current.startsWith("ECLI:")) return computed ? { ecli: computed, motivo: "mancante" } : null;

  const expected = computed ? parseEcli(computed) : null;
  if (!expected || !ECLI_AUTHORITIES_AFFIDABILI.has(expected.authority)) return null;

  const saved = parseEcli(current);
  if (!saved) return { ecli: computed, motivo: "formato non valido" };
  if (saved.authority !== expected.authority) return { ecli: computed, motivo: "autorità diversa" };
  if (saved.number !== expected.number) return { ecli: computed, motivo: "numero diverso" };
  // Senza "/anno" nel numero l'anno calcolato viene dalla data della decisione, che può precedere il deposito.
  const annoNelNumero = String(data.numero_sentenza ?? "").includes("/");
  if (annoNelNumero && saved.year !== expected.year) return { ecli: computed, motivo: "anno diverso" };
  return null;
}

/**
 * Identità del provvedimento ricavata da organo e numero ("CDS:2026:8750"), "" se manca il numero.
 * Serve a non scambiare per duplicati due provvedimenti diversi che hanno lo stesso ECLI per errore.
 * Per gli organi con più sedi (TAR, corti d'appello, tribunali) il codice abbreviato non distingue la
 * sede: si usa il nome completo dell'organo, così TAR Lazio e TAR Lombardia restano distinti.
 */
export function sentenceIdentity(data: SentenceDoc): string {
  const num = getNumSentenzaECLI(buildNumeroSentenza(data));
  if (!num) return "";
  const authority = buildAuthorityCodeECLIFromOrgano(data.organo_giudicante);
  if (!authority) return "";
  const organo = ECLI_AUTHORITIES_AFFIDABILI.has(authority)
    ? authority
    : normalizeUpperSpaces(data.organo_giudicante ?? "").toUpperCase();
  return `${organo}:${num}`;
}

const normalizeMeta = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
export function extractSubcats(raw: unknown): string[] { 
  if (!raw) return [];
  if (typeof raw === "string") { const v = normalizeMeta(raw); return v ? [v] : []; }
  if (Array.isArray(raw)) return raw.filter(x => typeof x === "string").map(normalizeMeta).filter(Boolean);
  return []; 
}