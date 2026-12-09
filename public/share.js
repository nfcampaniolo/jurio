/**
 * Pulsanti di condivisione per articoli del blog, tecnologia e casi d'uso.
 * Uso: <div data-jurio-share></div> nel punto della pagina + <script src="/share.js" defer></script>.
 * Nessuno script di terze parti: solo link di condivisione, quindi nessun cookie e nessun consenso richiesto.
 */
(function () {
  "use strict";

  var ICONS = {
    share:
      '<path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    linkedin:
      '<path fill="currentColor" d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z"/>',
    whatsapp:
      '<path fill="currentColor" d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.06 2.88 1.21 3.08.15.2 2.1 3.2 5.08 4.48.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35zM12.05 21.8h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.9-9.88 2.64 0 5.12 1.03 6.99 2.9a9.82 9.82 0 0 1 2.89 6.99c0 5.45-4.44 9.88-9.89 9.88zm8.41-18.3A11.82 11.82 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.89c0 2.1.55 4.14 1.59 5.95L.06 24l6.3-1.65a11.88 11.88 0 0 0 5.68 1.45h.01c6.55 0 11.89-5.34 11.89-11.89 0-3.18-1.24-6.16-3.49-8.41z"/>',
    x: '<path fill="currentColor" d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.63 7.58H.48l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93zm-1.29 19.5h2.04L6.48 3.24H4.3l13.31 17.41z"/>',
    facebook:
      '<path fill="currentColor" d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07z"/>',
    email:
      '<path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm0 1 9 7 9-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    link:
      '<path d="M10 14a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5M14 10a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  };

  var CSS =
    ".jurio-share{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin:1.5rem 0 0}" +
    ".jurio-share--bottom{margin:clamp(2.5rem,5vw,4rem) auto 0;padding-top:1.5rem;border-top:1px solid var(--color-border,#ddd5ca)}" +
    ".jurio-share__label{margin-right:.35rem;color:var(--color-muted,#6a625a);font-size:.72rem;font-weight:800;letter-spacing:.14em;text-transform:uppercase}" +
    ".jurio-share__btn{display:inline-flex;align-items:center;justify-content:center;gap:.45rem;min-width:40px;height:40px;padding:0 .7rem;" +
    "border:1px solid var(--color-border,#ddd5ca);border-radius:3px;background:var(--color-surface,#fff);color:var(--color-text,#2a2521);" +
    "font:inherit;font-size:.82rem;font-weight:650;text-decoration:none;cursor:pointer;transition:border-color .18s ease,color .18s ease,transform .18s ease}" +
    ".jurio-share__btn:hover{border-color:#e3a536;color:var(--color-text,#2a2521);transform:translateY(-1px)}" +
    ".jurio-share__btn:focus-visible{outline:2px solid #e3a536;outline-offset:2px}" +
    ".jurio-share__btn svg{width:17px;height:17px;flex:none}" +
    ".jurio-share__btn--icon{padding:0}" +
    ".jurio-share__status{color:var(--color-muted,#6a625a);font-size:.8rem;min-height:1em}" +
    "@media print{.jurio-share{display:none}}";

  function pageInfo() {
    var canonical = document.querySelector('link[rel="canonical"]');
    var ogTitle = document.querySelector('meta[property="og:title"]');
    var url = canonical && /^https?:\/\//.test(canonical.href) ? canonical.href : location.origin + location.pathname;
    var title = ((ogTitle && ogTitle.content) || document.title || "").replace(/\s*\|\s*Jurio\s*$/, "");
    return { url: url, title: title };
  }

  function icon(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICONS[name] + "</svg>";
  }

  function link(name, label, href) {
    var a = document.createElement("a");
    a.className = "jurio-share__btn jurio-share__btn--icon";
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", "Condividi su " + label);
    a.title = label;
    a.innerHTML = icon(name);
    return a;
  }

  function button(name, label, text, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "jurio-share__btn" + (text ? "" : " jurio-share__btn--icon");
    b.setAttribute("aria-label", label);
    b.title = label;
    b.innerHTML = icon(name) + (text ? "<span>" + text + "</span>" : "");
    b.addEventListener("click", onClick);
    return b;
  }

  function copia(testo) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(testo);
    return new Promise(function (resolve, reject) {
      var t = document.createElement("textarea");
      t.value = testo;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(t);
      ok ? resolve() : reject(new Error("copia non riuscita"));
    });
  }

  function render(el) {
    var info = pageInfo();
    var u = encodeURIComponent(info.url);
    var t = encodeURIComponent(info.title);

    el.classList.add("jurio-share");
    // Negli articoli del blog la barra in fondo segue la larghezza della colonna di testo.
    var colonna = el.parentNode && el.parentNode.querySelector(".legal-content");
    if (colonna && el.classList.contains("jurio-share--bottom")) el.style.maxWidth = getComputedStyle(colonna).maxWidth;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", "Condividi questa pagina");
    el.innerHTML = '<span class="jurio-share__label">Condividi</span>';

    var status = document.createElement("span");
    status.className = "jurio-share__status";
    status.setAttribute("role", "status");

    // Condivisione nativa (app del telefono): solo su touch, su desktop i pulsanti bastano.
    if (navigator.share && window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
      el.appendChild(
        button("share", "Condividi con un'app", "Condividi", function () {
          navigator.share({ title: info.title, url: info.url }).catch(function () {});
        })
      );
    }
    el.appendChild(link("linkedin", "LinkedIn", "https://www.linkedin.com/sharing/share-offsite/?url=" + u));
    el.appendChild(link("whatsapp", "WhatsApp", "https://wa.me/?text=" + t + "%20" + u));
    el.appendChild(link("x", "X", "https://x.com/intent/post?text=" + t + "&url=" + u));
    el.appendChild(link("facebook", "Facebook", "https://www.facebook.com/sharer/sharer.php?u=" + u));

    var mail = link("email", "Email", "mailto:?subject=" + t + "&body=" + t + "%0A%0A" + u);
    mail.removeAttribute("target");
    mail.setAttribute("aria-label", "Condividi via email");
    el.appendChild(mail);

    el.appendChild(
      button("link", "Copia il link", "", function () {
        copia(info.url).then(
          function () {
            status.textContent = "Link copiato";
            setTimeout(function () {
              status.textContent = "";
            }, 2500);
          },
          function () {
            status.textContent = info.url;
          }
        );
      })
    );
    el.appendChild(status);
  }

  function init() {
    var nodi = document.querySelectorAll("[data-jurio-share]");
    if (!nodi.length) return;
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    for (var i = 0; i < nodi.length; i++) render(nodi[i]);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
