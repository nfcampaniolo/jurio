import type { WordPromptType } from "@/interfaces/interfaces";

/** Testi e ancore di ciascuna sezione (le ancore sono usate dai link "Gestisci" dell'add-in Word). */
export const WORD_PROMPT_SECTIONS: Record<
  WordPromptType,
  { anchor: string; heading: string; description: string; empty: string; contentLabel: string; idPrefix: string }
> = {
  scrittura: {
    anchor: "istruzioni-scrittura",
    heading: "Istruzioni di scrittura",
    description:
      "Le istruzioni salvate dalla Redazione con fonti dell'add-in Word. Si usano solo per redigere testi con fonti, non per l'analisi dei documenti.",
    empty:
      'Nessuna istruzione salvata. In Word, nella Redazione con fonti, scrivi le istruzioni e spunta "Salva istruzione per riutilizzarla".',
    contentLabel: "Testo dell'istruzione",
    idPrefix: "wp",
  },
  playbook: {
    anchor: "playbook-revisione",
    heading: "Playbook di revisione",
    description:
      "I playbook salvati dalla Revisione con semaforo dell'add-in Word: i criteri con cui Jurio sceglie e valuta clausole e tesi. Si usano solo per la revisione, non per l'analisi dei documenti.",
    empty:
      'Nessun playbook salvato. In Word, nella Revisione con semaforo, scrivi i criteri e spunta "Salva come playbook per riutilizzarlo".',
    contentLabel: "Criteri del playbook",
    idPrefix: "pb",
  },
};
