import { MCP_MANAGE_PLAN_URL, MCP_PLAN_REQUIRED_URL } from "../pianoRichiesto";

/** Risorsa MCP Apps della scheda piani: l'host (es. Claude) la mostra quando viene chiamato lo strumento pianiJurio. */
export const SCHEDA_PIANO_URI = "ui://jurio/piani.html";

/** Tipo MIME delle viste MCP Apps (estensione io.modelcontextprotocol/ui). */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

/** Versione del protocollo MCP Apps parlata dalla scheda. */
const MCP_APPS_PROTOCOL_VERSION = "2026-01-26";

/**
 * Scheda autonoma: niente risorse esterne (la CSP predefinita dell'host le blocca), solo stili e script inline.
 * Mostra all'inizio lo stato "nessun piano", il caso per cui nasce; il risultato dello strumento lo aggiorna.
 * Fuori da un host MCP Apps resta una pagina statica con link normali.
 */
export function schedaPianoHtml(): string {
  const config = JSON.stringify({
    protocolVersion: MCP_APPS_PROTOCOL_VERSION,
    urlPrezzi: MCP_PLAN_REQUIRED_URL,
    urlGestione: MCP_MANAGE_PLAN_URL,
  });

  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Piani Jurio</title>
<style>
  :root {
    --surface: #fffdf9;
    --ink: #2a2521;
    --muted: #6a625a;
    --rule: #e6dfd5;
    --ochre: #e3a536;
    --ochre-hover: #cf9226;
    --on-ochre: #231f1b;
    --ochre-text: #8a6114;
    --ochre-soft: rgba(227, 165, 54, 0.14);
    --ok: #2f6b45;
    --ok-soft: rgba(47, 107, 69, 0.12);
    --shadow: 0 1px 0 rgba(42, 37, 33, 0.04), 0 12px 32px -20px rgba(42, 37, 33, 0.35);
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, system-ui, sans-serif;
    --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
    --brand: Georgia, "Times New Roman", serif;
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --surface: #1e1b18; --ink: #ece6df; --muted: #a89e94; --rule: #38322d;
      --ochre-text: #e3a536; --ochre-soft: rgba(227, 165, 54, 0.16);
      --ok: #7fc29a; --ok-soft: rgba(127, 194, 154, 0.14);
      --shadow: 0 12px 32px -20px rgba(0, 0, 0, 0.7);
    }
  }
  :root[data-theme="dark"] {
    --surface: #1e1b18; --ink: #ece6df; --muted: #a89e94; --rule: #38322d;
    --ochre-text: #e3a536; --ochre-soft: rgba(227, 165, 54, 0.16);
    --ok: #7fc29a; --ok-soft: rgba(127, 194, 154, 0.14);
    --shadow: 0 12px 32px -20px rgba(0, 0, 0, 0.7);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: transparent; }
  body { font-family: var(--host-sans, var(--sans)); color: var(--ink); -webkit-font-smoothing: antialiased; }
  .card {
    position: relative; overflow: hidden;
    margin: 2px; padding: 24px 26px 22px;
    background: var(--surface); border: 1px solid var(--rule); border-radius: 14px;
    box-shadow: var(--shadow);
    animation: enter 320ms cubic-bezier(.2, .7, .2, 1) both;
  }
  .card::before {
    content: ""; position: absolute; inset: 0 0 auto 0; height: 3px;
    background: linear-gradient(90deg, var(--ochre), rgba(227, 165, 54, 0.25));
  }
  @keyframes enter { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .brand { display: inline-flex; align-items: center; gap: 10px; }
  .mark {
    display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 7px;
    background: var(--ochre); color: var(--on-ochre);
    font: 700 19px/1 var(--brand); padding-top: 2px;
  }
  .word { font: 700 18px/1 var(--brand); letter-spacing: 0.01em; }
  .pill {
    display: inline-flex; align-items: center; gap: 7px; padding: 5px 11px; border-radius: 999px;
    font-size: 12.5px; font-weight: 600; letter-spacing: 0.01em;
    background: var(--ochre-soft); color: var(--ochre-text);
  }
  .pill .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  [data-stato="attivo"] .pill { background: var(--ok-soft); color: var(--ok); }
  h1 {
    margin: 20px 0 8px; font: 600 22px/1.25 var(--serif); letter-spacing: -0.005em; text-wrap: balance;
  }
  .lead { margin: 0; font-size: 14.5px; line-height: 1.6; color: var(--muted); max-width: 62ch; }
  .features { list-style: none; margin: 18px 0 0; padding: 16px 0 0; border-top: 1px solid var(--rule); display: grid; gap: 11px; }
  .features li { display: grid; grid-template-columns: 20px 1fr; gap: 10px; align-items: start; font-size: 14px; line-height: 1.5; }
  .features strong { font-weight: 600; }
  .check {
    width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; margin-top: 1px;
    background: var(--ochre-soft); color: var(--ochre-text);
  }
  [data-stato="attivo"] .features { display: none; }
  .actions { display: flex; align-items: center; gap: 10px 18px; flex-wrap: wrap; margin-top: 22px; }
  .btn {
    display: inline-flex; align-items: center; gap: 8px; padding: 11px 18px; border-radius: 9px;
    font-size: 14.5px; font-weight: 600; text-decoration: none; cursor: pointer;
    background: var(--ochre); color: var(--on-ochre);
    transition: background-color 150ms ease, transform 150ms ease;
  }
  .btn:hover { background: var(--ochre-hover); }
  .btn:active { transform: translateY(1px); }
  .btn svg { transition: transform 150ms ease; }
  .btn:hover svg { transform: translateX(2px); }
  .link { font-size: 14px; font-weight: 600; color: var(--ochre-text); text-decoration: none; }
  .link:hover { text-decoration: underline; text-underline-offset: 3px; }
  .link[hidden] { display: none; }
  a:focus-visible { outline: 2px solid var(--ochre-text); outline-offset: 3px; }
  .note { margin: 16px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--muted); }
  @media (max-width: 420px) {
    .card { padding: 20px 18px 18px; }
    h1 { font-size: 20px; }
    .btn { width: 100%; justify-content: center; }
  }
</style>
</head>
<body>
<main class="card" id="card" data-stato="nessun_piano" aria-live="polite">
  <header class="top">
    <span class="brand"><span class="mark" aria-hidden="true">J</span><span class="word">Jurio</span></span>
    <span class="pill"><span class="dot" aria-hidden="true"></span><span id="pill">Nessun piano attivo</span></span>
  </header>
  <h1 id="titolo">Attiva Jurio nel tuo assistente</h1>
  <p class="lead" id="testo">Il connettore è collegato al tuo account, ma per cercare tra sentenze e norme serve un piano attivo. L'accesso dagli assistenti AI è incluso già dal piano Essential.</p>
  <ul class="features">
    <li><span class="check" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2 4.9 8.6 9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span><strong>Giurisprudenza</strong> di Cassazione, Corti d'Appello e Corte costituzionale, con ricerca semantica</span></li>
    <li><span class="check" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2 4.9 8.6 9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span><strong>Testo vigente delle norme</strong> dalla fonte ufficiale Normattiva, anche a una data passata</span></li>
    <li><span class="check" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2 4.9 8.6 9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span><strong>Estratti anonimizzati</strong> delle sentenze, con il link a ogni fonte</span></li>
  </ul>
  <div class="actions">
    <a class="btn" id="cta" data-link href="${MCP_PLAN_REQUIRED_URL}" target="_blank" rel="noopener noreferrer"><span id="cta-testo">Scopri i piani</span><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h9.5M8.5 3.5 13 8l-4.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></a>
    <a class="link" id="secondario" data-link href="${MCP_PLAN_REQUIRED_URL}" target="_blank" rel="noopener noreferrer" hidden>Confronta i piani</a>
  </div>
  <p class="note" id="nota">Dopo l'attivazione ripeti la richiesta: il collegamento resta valido, non serve ricollegare Jurio.</p>
</main>
<script>
(function () {
  "use strict";
  var CONFIG = ${config};
  var host = window.parent;
  var connected = false;
  var nextId = 1;
  var pending = {};

  function send(message) {
    if (host && host !== window) host.postMessage(message, "*");
  }
  function request(method, params, timeoutMs) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      send({ jsonrpc: "2.0", id: id, method: method, params: params });
      if (timeoutMs) {
        setTimeout(function () {
          if (pending[id]) { delete pending[id]; reject(new Error("timeout")); }
        }, timeoutMs);
      }
    });
  }
  function notify(method, params) {
    send({ jsonrpc: "2.0", method: method, params: params || {} });
  }

  function jurioUrl(value, fallback) {
    return typeof value === "string" && value.indexOf("https://jurio.it/") === 0 ? value : fallback;
  }
  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  function render(data) {
    if (!data || typeof data !== "object") return;
    var card = document.getElementById("card");
    var cta = document.getElementById("cta");
    var secondario = document.getElementById("secondario");
    var urlPrezzi = jurioUrl(data.urlPrezzi, CONFIG.urlPrezzi);
    if (data.stato === "attivo") {
      var piano = typeof data.piano === "string" && data.piano ? data.piano : "";
      card.setAttribute("data-stato", "attivo");
      setText("pill", piano ? "Piano " + piano + " attivo" : "Piano attivo");
      setText("titolo", piano ? "Il tuo piano " + piano + " è attivo" : "Il tuo piano Jurio è attivo");
      setText("testo", "Puoi usare le ricerche di Jurio in questa conversazione. Da qui gestisci l'abbonamento o confronti le funzioni incluse negli altri piani.");
      setText("cta-testo", "Gestisci il piano");
      cta.href = jurioUrl(data.urlGestione, CONFIG.urlGestione);
      secondario.href = urlPrezzi;
      secondario.hidden = false;
      setText("nota", "Le modifiche al piano valgono subito anche per questo collegamento.");
    } else {
      cta.href = urlPrezzi;
    }
    reportSize();
  }

  function applyContext(context) {
    if (!context || typeof context !== "object") return;
    if (context.theme === "light" || context.theme === "dark") {
      document.documentElement.setAttribute("data-theme", context.theme);
    }
    var variables = context.styles && context.styles.variables;
    if (variables && typeof variables["--font-sans"] === "string") {
      document.documentElement.style.setProperty("--host-sans", variables["--font-sans"]);
    }
  }

  var lastHeight = 0;
  function reportSize() {
    if (!connected) return;
    var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height && height !== lastHeight) {
      lastHeight = height;
      notify("ui/notifications/size-changed", { height: height });
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== host) return;
    var message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    var hasId = message.id !== undefined && message.id !== null;
    if (!message.method) {
      if (!hasId || !pending[message.id]) return;
      var call = pending[message.id];
      delete pending[message.id];
      if (message.error) call.reject(message.error); else call.resolve(message.result);
      return;
    }
    if (message.method === "ui/notifications/tool-result") {
      render(message.params && message.params.structuredContent);
    } else if (message.method === "ui/notifications/host-context-changed") {
      applyContext(message.params);
    }
    if (hasId) {
      if (message.method === "ping" || message.method === "ui/resource-teardown") {
        send({ jsonrpc: "2.0", id: message.id, result: {} });
      } else {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
      }
    }
  });

  // Nell'iframe dell'host la navigazione è bloccata: i link si aprono chiedendo all'host (ui/open-link).
  document.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a[data-link]") : null;
    if (!link || !connected) return;
    event.preventDefault();
    var url = link.href;
    request("ui/open-link", { url: url }).then(function (result) {
      if (result && result.isError) window.open(url, "_blank", "noopener,noreferrer");
    }, function () {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  });

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(reportSize).observe(document.documentElement);
  }

  request("ui/initialize", {
    protocolVersion: CONFIG.protocolVersion,
    appInfo: { name: "jurio-piani", version: "1.0.0" },
    appCapabilities: {}
  }, 10000).then(function (result) {
    connected = true;
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized");
    reportSize();
  }, function () {
    // Fuori da un host MCP Apps: la scheda resta statica e i link funzionano normalmente.
  });
})();
</script>
</body>
</html>`;
}
