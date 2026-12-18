import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ParlaConNoi } from "@/shared/components/ParlaConNoi";

const WORD_SITE_URL = "https://word.jurio.it";

const strong = "font-semibold text-(--color-text)";
const linkClass = "font-bold underline underline-offset-2 text-(--color-text) hover:text-(--color-primary)";

/**
 * Figura della guida. Finché il file non è caricato in public/guida-image/ la figura è nascosta in
 * produzione; in sviluppo mostra un riquadro con il nome del file atteso.
 */
function Figura({ src, alt, didascalia }: { src: string; alt: string; didascalia: string }) {
  const [mancante, setMancante] = useState(false);
  if (mancante && !import.meta.env.DEV) return null;

  return (
    <figure className="my-4">
      <div className="flex justify-center">
        {mancante ? (
          <div className="w-full max-w-md aspect-4/3 flex items-center justify-center p-4 rounded-lg border-2 border-dashed border-(--color-border) text-sm text-(--color-muted) text-center">
            Immagine da caricare: {src.replace("https://jurio.it", "public")}
          </div>
        ) : (
          <img
            src={src}
            alt={alt}
            loading="lazy"
            onError={() => setMancante(true)}
            className="rounded-lg border border-(--color-border) shadow-xs max-w-full"
          />
        )}
      </div>
      <figcaption className="text-md text-(--color-muted) font-light mt-2 text-center italic">{didascalia}</figcaption>
    </figure>
  );
}

/** Scheda di uno strumento del pannello: titolo, etichetta con/senza AI, descrizione e passaggi. */
function Strumento({
  titolo,
  ai,
  children,
}: {
  titolo: string;
  ai: boolean;
  children: ReactNode;
}) {
  return (
    <div className="relative p-5 rounded-lg border border-(--color-border) bg-(--color-surface) shadow-xs space-y-2.5 overflow-hidden">
      <div className="absolute top-0 left-0 right-0 h-0.5 bg-(--color-primary) opacity-70" />
      <div className="flex items-center justify-between flex-wrap gap-2 mt-0.5">
        <h3 className="font-medium text-(--color-text) text-md tracking-tight">{titolo}</h3>
        <span className="text-[10px] font-bold uppercase tracking-wider text-(--color-text) bg-(--color-bg) border border-(--color-border) px-2 py-0.5 rounded-sm">
          {ai ? "Con AI · 1 richiesta" : "Senza AI · inclusa"}
        </span>
      </div>
      <div className="text-md text-(--color-muted) font-light leading-relaxed space-y-2">{children}</div>
    </div>
  );
}

export default function AddInWord() {
  return (
    <div className="space-y-8">
      {/* Intestazione Sezione */}
      <div>
        <div className="flex items-center gap-2 flex-wrap mb-2">
          <span className="text-md font-bold tracking-widest text-(--color-text) uppercase bg-(--color-surface) border border-(--color-border) px-2.5 py-1 rounded-sm shadow-xs">
            1. Casi d'uso
          </span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-(--color-text) bg-(--color-surface) border border-(--color-border) px-2.5 py-0.5 rounded-sm shadow-xs">
            Microsoft Word
          </span>
        </div>
        <h1 className="text-2xl sm:text-3xl md:text-4xl font-medium text-(--color-text) tracking-tight mt-1 mb-2.5">
          Add-in Word
        </h1>
        <p className="text-md text-(--color-muted) font-light leading-relaxed">
          Il componente aggiuntivo porta Jurio dentro Microsoft Word: un pannello laterale affiancato al
          documento aperto permette di cercare giurisprudenza, revisionare clausole, riscrivere passaggi e
          redigere paragrafi con fonti verificate, senza cambiare finestra. Funziona con Word sul web, per
          Windows e per Mac (Microsoft 365 o Office 2021 e successivi) e usa le stesse credenziali di jurio.it.
        </p>
        <p className="mt-3 p-3 rounded-lg border border-(--color-border) border-l-4 border-l-(--color-primary) bg-(--color-surface) text-md text-(--color-muted) font-light leading-relaxed">
          <strong className={strong}>Installazione:</strong> la procedura per Word sul web, Mac, Windows e
          per la distribuzione a tutto lo studio tramite Microsoft 365 è descritta su{" "}
          <a href={WORD_SITE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
            word.jurio.it
          </a>
          , da cui si scarica anche il manifest. Questa guida spiega come usare gli strumenti una volta
          installato il componente.
        </p>
      </div>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 1: Primo avvio */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            1. Primo avvio e accesso
          </h2>
          <p className="text-md text-(--color-muted) font-light leading-relaxed">
            Il pannello si apre dal gruppo <strong className={strong}>Jurio</strong> nella scheda{" "}
            <strong className={strong}>Home</strong> di Word, con il pulsante{" "}
            <strong className={strong}>Apri Jurio</strong>.
          </p>
        </div>

        <div className="relative p-5 rounded-lg border border-(--color-border) bg-(--color-surface) shadow-(--shadow-soft) overflow-hidden space-y-2">
          <div className="absolute top-0 left-0 right-0 h-0.75 bg-(--color-primary) opacity-90 z-20" />
          <h3 className="text-md font-bold uppercase tracking-wider text-(--color-text) mt-1">Accedi con Jurio</h3>
          <ul className="space-y-2 text-md text-(--color-muted) font-light leading-relaxed">
            <li className="flex items-start">
              <span className="text-(--color-text) mr-2 font-bold">1.</span>
              <span>
                Nel pannello seleziona <strong className={strong}>Accedi con Jurio</strong>: si apre il browser
                su jurio.it, dove entri come di consueto (Google, email o altro metodo).
              </span>
            </li>
            <li className="flex items-start">
              <span className="text-(--color-text) mr-2 font-bold">2.</span>
              <span>
                Verifica che il codice mostrato sul sito coincida con quello del pannello e scegli{" "}
                <strong className={strong}>Autorizza Word</strong>.
              </span>
            </li>
            <li className="flex items-start">
              <span className="text-(--color-text) mr-2 font-bold">3.</span>
              <span>
                Torna in Word: il pannello completa l'accesso da solo. La richiesta scade dopo 10 minuti; in
                alternativa puoi accedere direttamente con email e password.
              </span>
            </li>
          </ul>
        </div>

        <Figura
          src="https://jurio.it/guida-image/word_1.webp"
          alt="Pannello Jurio aperto in Word con la schermata di accesso e il pulsante Accedi con Jurio"
          didascalia="Figura 1: Il pannello Jurio aperto accanto al documento, con la schermata di accesso."
        />

        <p className="text-md text-(--color-muted) font-light leading-relaxed">
          La schermata iniziale mostra il piano attivo, le richieste AI ancora disponibili nel mese e gli
          strumenti divisi in due gruppi: <strong className={strong}>Ricerca</strong>, senza intelligenza
          artificiale, e <strong className={strong}>Assistenza AI</strong>.
        </p>

        <Figura
          src="https://jurio.it/guida-image/word_2.webp"
          alt="Schermata iniziale del pannello con il piano attivo, le richieste AI disponibili e gli strumenti divisi tra Ricerca e Assistenza AI"
          didascalia="Figura 2: La schermata iniziale con il piano, le richieste AI del mese e gli strumenti."
        />
      </section>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 2: Piani e richieste AI */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            2. Piani e richieste AI
          </h2>
          <p className="text-md text-(--color-muted) font-light leading-relaxed">
            Tutti gli strumenti sono disponibili sia nel piano Essential sia nel piano Business. Cambia solo
            il numero di richieste AI.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 gap-3.5">
          <div className="relative p-4 rounded-lg border border-(--color-border) bg-(--color-surface) shadow-xs space-y-1 overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-0.5 bg-(--color-primary) opacity-70" />
            <h3 className="font-medium text-(--color-text) text-md tracking-tight mt-0.5">Essential</h3>
            <p className="text-md text-(--color-muted) font-light leading-relaxed">
              <strong className={strong}>10 richieste AI al mese</strong>, condivise tra tutti gli strumenti
              di assistenza AI. La ricerca in banca dati resta illimitata anche a richieste esaurite.
            </p>
          </div>
          <div className="relative p-4 rounded-lg border border-(--color-border) bg-(--color-surface) shadow-xs space-y-1 overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-0.5 bg-(--color-primary) opacity-70" />
            <h3 className="font-medium text-(--color-text) text-md tracking-tight mt-0.5">Business</h3>
            <p className="text-md text-(--color-muted) font-light leading-relaxed">
              <strong className={strong}>Nessun tetto mensile</strong> alle richieste AI; restano i normali
              limiti giornalieri di utilizzo. È il piano indicato per chi usa l'AI in Word ogni giorno.
            </p>
          </div>
        </div>

        <p className="text-md text-(--color-muted) font-light leading-relaxed">
          Ogni utilizzo di uno strumento AI consuma una richiesta; sotto il pulsante di avvio il pannello
          indica quante ne restano. Il piano si gestisce dalla pagina{" "}
          <Link to="/profilo/piani" className={linkClass}>
            Piani
          </Link>{" "}
          del profilo; i dettagli sono nella guida{" "}
          <Link to="/guida/quote" className={linkClass}>
            Quote di utilizzo
          </Link>
          .
        </p>
      </section>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 3: Strumenti */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            3. Gli strumenti
          </h2>
          <p className="text-md text-(--color-muted) font-light leading-relaxed">
            Quasi tutti gli strumenti partono dal testo del documento: con{" "}
            <strong className={strong}>Selezione</strong> il pannello acquisisce il passaggio evidenziato in
            Word, con <strong className={strong}>Tutto l'atto</strong> l'intero documento. Il testo acquisito
            resta modificabile prima dell'invio e i campi di testo accettano la dettatura vocale.
          </p>
        </div>

        <div className="space-y-3.5">
          <Strumento titolo="Ricerca in banca dati" ai={false}>
            <p>Cerca provvedimenti nella banca dati di Jurio in tre modalità:</p>
            <ul className="space-y-1.5">
              <li>
                • <strong className={strong}>Concetto</strong>: descrivi un principio o una fattispecie; la
                ricerca semantica restituisce le massime più vicine per significato.
              </li>
              <li>
                • <strong className={strong}>Estremi</strong>: numero/anno, ECLI o URN del provvedimento.
              </li>
              <li>
                • <strong className={strong}>Norma</strong>: un articolo di legge o di codice (es. art. 1456
                c.c.) per trovare i provvedimenti che lo applicano.
              </li>
            </ul>
            <p>
              Su ogni risultato <strong className={strong}>Cita nel testo</strong> inserisce la citazione nel
              punto del cursore, con il collegamento al provvedimento;{" "}
              <strong className={strong}>Nota a piè di pagina</strong> la inserisce come nota, dove la
              versione di Word lo consente.
            </p>
          </Strumento>

          <Strumento titolo="Chiedi al documento" ai>
            <p>
              Una conversazione sull'atto aperto. Scegli il contesto da inviare con la domanda (
              <strong className={strong}>Tutto il documento</strong>, <strong className={strong}>Selezione</strong>{" "}
              o <strong className={strong}>Nessuno</strong>, fino a 60.000 caratteri) e, se serve, un fascicolo
              e fino a 5 documenti già caricati su Jurio. Le risposte citano la giurisprudenza utilizzata e
              indicano da quale documento ricavano l'informazione.
            </p>
            <p>
              <strong className={strong}>Inserisci come commento</strong> appunta la risposta a margine. Le
              conversazioni avviate da Word non vengono salvate nello storico della chat.
            </p>
          </Strumento>

          <Strumento titolo="Revisione con semaforo" ai>
            <p>
              Esamina clausole e tesi del testo acquisito e assegna a ciascuna un esito{" "}
              <strong className={strong}>verde</strong>, <strong className={strong}>giallo</strong> o{" "}
              <strong className={strong}>rosso</strong>, con la motivazione, gli eventuali orientamenti
              difformi e le fonti di riferimento.
            </p>
            <p>
              I criteri di revisione si indicano scegliendo un <strong className={strong}>playbook</strong>{" "}
              (di Jurio o personale) oppure scrivendoli liberamente; i criteri scritti possono essere salvati
              come nuovo playbook. <strong className={strong}>Appunta a margine</strong> inserisce il commento
              sulla singola clausola, <strong className={strong}>Appunta tutti</strong> su tutte quelle
              rilevate.
            </p>
          </Strumento>

          <Figura
            src="https://jurio.it/guida-image/word_3.webp"
            alt="Risultati della Revisione con semaforo nel pannello accanto al contratto"
            didascalia="Figura 3: La Revisione con semaforo: esito, tesi e verdetto per ogni clausola, da appuntare a margine."
          />

          <Strumento titolo="Giurisprudenza per il documento" ai>
            <p>
              Con un clic Jurio redige una sintesi giuridica dell'atto (intero o solo selezione), la usa per
              interrogare la banca dati e restituisce i precedenti pertinenti, citabili nel testo come nella
              ricerca. Per documenti molto estesi seleziona la parte da analizzare e scegli{" "}
              <strong className={strong}>Solo selezione</strong>.
            </p>
          </Strumento>

          <Strumento titolo="Redazione con fonti" ai>
            <p>
              Redige un paragrafo argomentato su un singolo concetto, con citazioni tratte dalla banca dati.
              Puoi guidare la scrittura con un <strong className={strong}>modello</strong> di istruzioni (di
              Jurio o salvato da te) oppure con istruzioni libere, e allegare fino a 5 documenti di Jurio per
              allineare il testo ai fatti del caso.
            </p>
            <p>
              Se mancano informazioni essenziali (parti, date, importi) il pannello può porre alcune domande
              prima di redigere: rispondi oppure scegli <strong className={strong}>Redigi comunque</strong>, e
              i dati mancanti saranno segnati con <strong className={strong}>[●]</strong>. Queste domande non
              consumano richieste AI. Se la banca dati non contiene fonti pertinenti il pannello lo segnala e
              il testo non contiene citazioni.
            </p>
            <p>
              Il risultato è modificabile: <strong className={strong}>Inserisci</strong> lo scrive al posto
              della selezione, <strong className={strong}>Commento</strong> lo appunta a margine.
            </p>
          </Strumento>

          <Strumento titolo="Riscrittura" ai>
            <p>
              Riscrive il passaggio acquisito secondo una <strong className={strong}>direttiva</strong> (es.
              "rendi la clausola più stringente sul foro competente"), anche alla luce di un fascicolo e di
              documenti del caso, così da mantenere coerenti parti, definizioni, importi e termini.
            </p>
            <p>
              La proposta è modificabile prima dell'uso: <strong className={strong}>Sostituisci nel
              documento</strong> la scrive al posto del testo selezionato in Word,{" "}
              <strong className={strong}>Appunta come commento</strong> la lascia a margine per la revisione.
            </p>
          </Strumento>
        </div>
      </section>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 4: Istruzioni e playbook personali */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            4. Modelli di scrittura e playbook personali
          </h2>
          <p className="text-md text-(--color-muted) font-light leading-relaxed">
            Le istruzioni di <strong className={strong}>Redazione con fonti</strong> e i criteri della{" "}
            <strong className={strong}>Revisione con semaforo</strong> si salvano dal pannello attivando
            l'opzione di salvataggio e indicando titolo e obiettivo. Si ritrovano nella web app, dove possono
            essere modificati o eliminati:
          </p>
        </div>
        <ul className="text-md text-(--color-muted) font-light space-y-1.5 leading-relaxed">
          <li>
            •{" "}
            <Link to="/profilo/prompt-builder#istruzioni-scrittura" className={linkClass}>
              Istruzioni di scrittura
            </Link>{" "}
            per la Redazione con fonti;
          </li>
          <li>
            •{" "}
            <Link to="/profilo/prompt-builder#playbook-revisione" className={linkClass}>
              Playbook di revisione
            </Link>{" "}
            per la Revisione con semaforo.
          </li>
        </ul>
        <p className="text-md text-(--color-muted) font-light leading-relaxed">
          Per usare fascicoli e documenti negli strumenti, caricali prima su Jurio (profilo, chat o fascicolo),
          attendi l'elaborazione e premi <strong className={strong}>Aggiorna</strong> nel selettore dei documenti
          del pannello.
        </p>
      </section>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 5: Riservatezza */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            5. Riservatezza e controllo del documento
          </h2>
        </div>
        <div className="relative p-5 rounded-lg border border-(--color-border) bg-(--color-surface) shadow-(--shadow-soft) overflow-hidden space-y-2">
          <div className="absolute top-0 left-0 right-0 h-0.75 bg-(--color-primary) opacity-90 z-20" />
          <ul className="text-md text-(--color-muted) font-light space-y-1.5 leading-relaxed mt-1">
            <li>
              • <strong className={strong}>Nessuna modifica senza conferma:</strong> ogni inserimento,
              commento o sostituzione richiede un'azione esplicita.
            </li>
            <li>
              • <strong className={strong}>Solo il testo che invii:</strong> il pannello legge la selezione
              o il documento solo quando lo chiedi tu. Il testo serve a rispondere alla richiesta, non viene
              salvato sui server Jurio né usato per addestrare modelli.
            </li>
            <li>
              • <strong className={strong}>AI generativa nell'Unione Europea:</strong> i testi sono elaborati da
              Google Vertex AI in UE; nomi, email e altri dati personali vengono pseudonimizzati prima dell'invio.
              Le ricerche usano anche gli embedding di OpenAI, sempre senza dati personali.
            </li>
            <li>
              • <strong className={strong}>Nulla sul dispositivo:</strong> il contenuto del pannello resta
              in memoria e si cancella alla chiusura o all'uscita.
            </li>
          </ul>
        </div>
      </section>

      <hr className="border-(--color-border)" />

      {/* SEZIONE 6: Problemi */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base sm:text-lg font-medium text-(--color-text) tracking-tight mb-1.5">
            6. Se qualcosa non funziona
          </h2>
        </div>
        <ul className="text-md text-(--color-muted) font-light space-y-1.5 leading-relaxed">
          <li>
            • <strong className={strong}>Il pulsante Apri Jurio non compare</strong> o il pannello non si
            carica: consulta la sezione{" "}
            <a href={`${WORD_SITE_URL}#problemi`} target="_blank" rel="noopener noreferrer" className={linkClass}>
              Risoluzione dei problemi
            </a>{" "}
            su word.jurio.it.
          </li>
          <li>
            • <strong className={strong}>Il commento non viene appuntato:</strong> la Revisione cerca nel
            documento il testo della clausola; se nel frattempo è stato modificato, seleziona il passaggio e
            usa la Riscrittura o inserisci il commento manualmente.
          </li>
          <li>
            • <strong className={strong}>Gli strumenti AI sono disattivati:</strong> le richieste del mese
            sono esaurite; la ricerca in banca dati resta disponibile.
          </li>
          <li>
            • Per tutti gli altri casi scrivi all'
            <Link to="/guida/assistenza" className={linkClass}>
              assistenza
            </Link>
            .
          </li>
        </ul>
        <p className="text-md text-(--color-muted) font-light leading-relaxed">
          Per un esempio completo di utilizzo leggi il caso di studio{" "}
          <a href="/caso-studio/add-in-word-revisione-contratto" className={linkClass}>
            Revisione di un contratto in Word
          </a>
          ; per l'architettura,{" "}
          <a href="/tecnologia/intelligenza-artificiale-microsoft-word" className={linkClass}>
            Intelligenza artificiale in Microsoft Word
          </a>
          .
        </p>
      </section>

      <ParlaConNoi argomento="Add-in Word" />
    </div>
  );
}
