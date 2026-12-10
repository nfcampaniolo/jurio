/**
 * Riquadro "Preferisci parlarne con una persona?" per le pagine statiche (Word, MCP, casi d'uso).
 * Uso: <div data-jurio-contatto data-argomento="Add-in Word" [data-variante="chiaro"]></div>
 *      + <script src="/contatto.js?v=2" defer></script>.
 * data-argomento finisce nell'oggetto dell'email. Variante predefinita: fascia tortora; "chiaro" accanto ad altre fasce scure.
 * Solo link: nessuno script di terze parti, nessun cookie.
 * Stesso disegno, testi e indirizzi di src/shared/components/ParlaConNoi.tsx e src/config/contatti.ts:
 * se cambiano, aggiornarli in entrambi.
 */
(function () {
  "use strict";

  var EMAIL = "contatti@jurio.it";
  var INSTAGRAM = "https://ig.me/m/jurio.it";
  var LINKEDIN = "https://www.linkedin.com/company/jurio-it/";

  var ICONS = {
    email:
      '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="m22 6-10 7L2 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    instagram:
      '<rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.4" cy="6.6" r="1.2" fill="currentColor"/>',
    linkedin:
      '<path fill="currentColor" d="M6.94 5a2 2 0 1 1-4-.002 2 2 0 0 1 4 .002zM7 8.48H3V21h4V8.48zm6.32 0H9.34V21h3.94v-6.57c0-3.66 4.77-4 4.77 0V21H22v-7.93c0-6.17-7.06-5.94-8.72-2.91l.04-1.68z"/>',
    freccia:
      '<path d="M7 17 17 7M8 7h9v9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    persona:
      '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="2"/>',
    orologio:
      '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 6v6l4 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    copia:
      '<rect x="9" y="9" width="13" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" fill="none" stroke="currentColor" stroke-width="2"/>',
    ok: '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
  };

  // "html body" davanti a ogni regola: deve prevalere sugli stili generici dei link e dei titoli delle pagine.
  var P = "html body .jurio-contatto";
  var CSS = [
    P + "{--jc-ocra:#e3a536;--jc-ocra-hover:#cf9226;--jc-su-ocra:#231f1b;--jc-bg:#46403a;--jc-testo:#f4efe8;--jc-muted:#d6cdc2;" +
      "--jc-tile:rgba(255,255,255,.05);--jc-tile-hover:rgba(255,255,255,.1);--jc-bordo:rgba(255,255,255,.15);--jc-icona:rgba(255,255,255,.1);--jc-eyebrow:#e3a536;--jc-link-hover:#e3a536;" +
      "container-type:inline-size;position:relative;isolation:isolate;overflow:hidden;max-width:960px;margin:clamp(2rem,4vw,3rem) auto 0;" +
      "padding:clamp(1.5rem,4vw,2rem);border-radius:3px;background:var(--jc-bg);color:var(--jc-testo);text-align:left;" +
      "box-shadow:0 18px 40px -24px rgba(42,37,33,.55)}",
    P + ".jurio-contatto--chiaro{--jc-bg:var(--color-surface,#fff);--jc-testo:var(--color-text,#2a2521);--jc-muted:var(--color-muted,#6a625a);" +
      "--jc-tile:var(--color-bg,#f4f1ec);--jc-tile-hover:var(--color-bg,#f4f1ec);--jc-bordo:var(--color-border,#ddd5ca);--jc-icona:var(--color-surface,#fff);" +
      "--jc-eyebrow:#8a6114;--jc-link-hover:#8a6114;border:1px solid var(--jc-bordo);box-shadow:var(--shadow-soft,0 12px 28px -18px rgba(42,37,33,.3))}",
    "@media (prefers-color-scheme:dark){" + P + ".jurio-contatto--chiaro{--jc-eyebrow:#e3a536;--jc-link-hover:#e3a536}}",
    P + "::before{content:'';position:absolute;inset:0 0 auto;height:4px;background:var(--jc-ocra)}",
    P + "::after{content:'';position:absolute;z-index:-1;top:-6rem;right:-5rem;width:16rem;aspect-ratio:1;border:1px solid var(--jc-bordo);border-radius:50%;opacity:.7;pointer-events:none}",
    P + " *{box-sizing:border-box}",
    P + " .jc-testa{display:flex;flex-direction:column;gap:1.25rem}",
    "@container (min-width:32rem){" + P + " .jc-testa{flex-direction:row;align-items:flex-start}}",
    P + " .jc-avatar{display:flex;flex:none;align-items:center;justify-content:center;width:56px;height:56px;border-radius:50%;" +
      "background:var(--jc-ocra);color:var(--jc-su-ocra);font-family:var(--font-brand,Georgia,serif);font-size:1.5rem;font-weight:700;line-height:1}",
    P + " .jc-eyebrow{margin:0;color:var(--jc-eyebrow);font-size:.69rem;font-weight:800;letter-spacing:.16em;text-transform:uppercase}",
    P + " h2.jc-titolo{margin:.4rem 0 0;padding:0;color:var(--jc-testo);font-family:var(--font-serif,Georgia,serif);font-size:clamp(1.5rem,3vw,1.75rem);" +
      "font-weight:500;line-height:1.2;letter-spacing:-.02em;text-align:left}",
    P + " p.jc-testo{max-width:65ch;margin:.5rem 0 0;color:var(--jc-muted);font-size:.95rem;font-weight:300;line-height:1.65}",
    P + " ul{margin:0;padding:0;list-style:none}",
    P + " ul.jc-garanzie{display:flex;flex-wrap:wrap;gap:.4rem 1.25rem;margin-top:.75rem;color:var(--jc-muted);font-size:.875rem}",
    P + " .jc-garanzie li{display:inline-flex;align-items:center;gap:.4rem;margin:0}",
    P + " .jc-garanzie svg{width:16px;height:16px;color:var(--jc-ocra)}",
    P + " ul.jc-canali{display:grid;gap:.75rem;margin-top:1.5rem}",
    "@container (min-width:36rem){" + P + " ul.jc-canali{grid-template-columns:repeat(3,minmax(0,1fr))}}",
    P + " .jc-canali li{margin:0}",
    P + " a.jc-canale{display:flex;height:100%;min-height:64px;align-items:center;gap:.875rem;padding:.75rem 1rem;border:1px solid var(--jc-bordo);border-radius:3px;" +
      "background:var(--jc-tile);color:var(--jc-testo);text-decoration:none;transition:transform .2s ease,background .2s ease,border-color .2s ease}",
    P + " a.jc-canale:hover{transform:translateY(-2px);background:var(--jc-tile-hover);border-color:var(--jc-ocra);color:var(--jc-testo)}",
    P + " a.jc-canale--primario,html body .jurio-contatto a.jc-canale--primario:hover{color:var(--jc-su-ocra)}",
    P + " a.jc-canale--primario{background:var(--jc-ocra);border-color:var(--jc-ocra)}",
    P + " a.jc-canale--primario:hover{background:var(--jc-ocra-hover);border-color:var(--jc-ocra-hover)}",
    P + " a.jc-canale:focus-visible," + P + " button.jc-copia:focus-visible{outline:2px solid var(--jc-ocra);outline-offset:2px}",
    P + " .jc-icona{display:flex;flex:none;align-items:center;justify-content:center;width:40px;height:40px;border-radius:50%;background:var(--jc-icona)}",
    P + ".jurio-contatto--chiaro .jc-icona{border:1px solid var(--jc-bordo)}",
    P + " .jc-canale--primario .jc-icona{background:rgba(35,31,27,.1);border:0}",
    P + " .jc-icona svg{width:18px;height:18px}",
    P + " .jc-etichetta{flex:1;min-width:0;line-height:1.25}",
    P + " .jc-etichetta strong{display:block;font-size:.95rem;font-weight:650}",
    P + " .jc-etichetta small{display:block;margin-top:.15rem;overflow:hidden;color:var(--jc-muted);font-size:.8rem;text-overflow:ellipsis;white-space:nowrap}",
    P + " .jc-canale--primario .jc-etichetta small{color:rgba(35,31,27,.75)}",
    P + " .jc-freccia{width:16px;height:16px;flex:none;opacity:.6;transition:transform .2s ease,opacity .2s ease}",
    P + " a.jc-canale:hover .jc-freccia{opacity:1;transform:translate(2px,-2px)}",
    P + " p.jc-nota{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .5rem;margin:1rem 0 0;color:var(--jc-muted);font-size:.8rem}",
    P + " button.jc-copia{display:inline-flex;align-items:center;gap:.35rem;padding:0;border:0;border-radius:2px;background:none;color:inherit;" +
      "font:inherit;font-weight:650;text-decoration:underline;text-decoration-color:var(--jc-ocra);text-decoration-thickness:2px;text-underline-offset:4px;cursor:pointer}",
    P + " button.jc-copia:hover{color:var(--jc-link-hover)}",
    P + " button.jc-copia svg{width:14px;height:14px}",
    P + " .jc-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
    "@media (prefers-reduced-motion:reduce){" + P + " a.jc-canale," + P + " .jc-freccia{transition:none}" + P + " a.jc-canale:hover{transform:none}}",
    "@media print{.jurio-contatto{display:none}}",
  ].join("");

  function svg(nome, classe) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"' + (classe ? ' class="' + classe + '"' : "") + ">" + ICONS[nome] + "</svg>";
  }

  function el(tag, attrs, html) {
    var node = document.createElement(tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (html != null) node.innerHTML = html;
    return node;
  }

  function testo(tag, attrs, contenuto) {
    var node = el(tag, attrs);
    node.textContent = contenuto;
    return node;
  }

  function canale(icona, titolo, sottotitolo, href, primario) {
    var esterno = !/^mailto:/.test(href);
    var attrs = { class: "jc-canale" + (primario ? " jc-canale--primario" : ""), href: href };
    if (esterno) {
      attrs.target = "_blank";
      attrs.rel = "noopener noreferrer";
    }
    var a = el("a", attrs, '<span class="jc-icona">' + svg(icona) + "</span>");
    var etichetta = el("span", { class: "jc-etichetta" });
    etichetta.appendChild(testo("strong", {}, titolo));
    etichetta.appendChild(testo("small", {}, sottotitolo));
    a.appendChild(etichetta);
    a.insertAdjacentHTML("beforeend", svg("freccia", "jc-freccia"));
    if (esterno) a.appendChild(testo("span", { class: "jc-sr" }, " (si apre in una nuova scheda)"));
    var li = el("li", {});
    li.appendChild(a);
    return li;
  }

  function copiaNegliAppunti(button, stato) {
    var etichetta = button.querySelector("span");
    var timer;
    function mostra(ok) {
      button.querySelector("svg").outerHTML = svg(ok ? "ok" : "copia");
      etichetta.textContent = ok ? "Indirizzo copiato" : "Copia l'indirizzo";
    }
    button.addEventListener("click", function () {
      var riuscita = function () {
        mostra(true);
        stato.className = "jc-sr";
        stato.textContent = EMAIL + " copiato negli appunti";
      };
      var fallita = function () {
        stato.className = "";
        stato.textContent = "Copia non riuscita: l'indirizzo è " + EMAIL;
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(EMAIL).then(riuscita, fallita);
      else fallita();
      clearTimeout(timer);
      timer = setTimeout(function () {
        mostra(false);
        stato.className = "jc-sr";
        stato.textContent = "";
      }, 3000);
    });
  }

  function monta(host, n) {
    var argomento = host.getAttribute("data-argomento") || "";
    var chiaro = host.getAttribute("data-variante") === "chiaro";
    var oggetto = "Richiesta di contatto" + (argomento ? " - " + argomento : "");
    var id = "jurio-contatto-titolo-" + n;

    var box = el("section", { class: "jurio-contatto" + (chiaro ? " jurio-contatto--chiaro" : ""), "aria-labelledby": id });

    var testa = el("div", { class: "jc-testa" });
    testa.appendChild(testo("div", { class: "jc-avatar", "aria-hidden": "true" }, "J"));
    var corpo = el("div", {});
    corpo.appendChild(testo("p", { class: "jc-eyebrow" }, "Parla con noi"));
    corpo.appendChild(testo("h2", { class: "jc-titolo", id: id }, "Preferisci parlarne con una persona?"));
    corpo.appendChild(
      testo(
        "p",
        { class: "jc-testo" },
        "Per un dubbio sulla configurazione, sulla riservatezza dei dati o sul piano più adatto al tuo studio, scrivici dal canale che preferisci.",
      ),
    );
    var garanzie = el("ul", { class: "jc-garanzie" });
    garanzie.appendChild(el("li", {}, svg("persona") + "Risponde una persona, non un bot"));
    garanzie.appendChild(el("li", {}, svg("orologio") + "Di norma entro un giorno lavorativo"));
    corpo.appendChild(garanzie);
    testa.appendChild(corpo);

    var canali = el("ul", { class: "jc-canali" });
    canali.appendChild(canale("email", "Scrivi un'email", EMAIL, "mailto:" + EMAIL + "?subject=" + encodeURIComponent(oggetto), true));
    canali.appendChild(canale("instagram", "Instagram", "Messaggio diretto", INSTAGRAM));
    canali.appendChild(canale("linkedin", "LinkedIn", "Pagina di Jurio", LINKEDIN));

    var nota = el("p", { class: "jc-nota" });
    nota.appendChild(testo("span", {}, "Il programma di posta non si apre?"));
    var copia = el("button", { type: "button", class: "jc-copia" }, svg("copia") + "<span>Copia l'indirizzo</span>");
    var stato = el("span", { role: "status", "aria-live": "polite", class: "jc-sr" });
    nota.appendChild(copia);
    nota.appendChild(stato);
    copiaNegliAppunti(copia, stato);

    box.appendChild(testa);
    box.appendChild(canali);
    box.appendChild(nota);
    host.replaceChildren(box);
  }

  function init() {
    var hosts = document.querySelectorAll("[data-jurio-contatto]");
    if (!hosts.length) return;
    if (!document.getElementById("jurio-contatto-css")) {
      var style = el("style", { id: "jurio-contatto-css" });
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    for (var i = 0; i < hosts.length; i++) monta(hosts[i], i);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
