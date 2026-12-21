/**
 * Dati del fornitore del servizio e titolare del trattamento: unico punto per le pagine statiche
 * (informative, termini, footer).
 *
 * Oggi si indica solo "Jurio". Alla costituzione della società basta compilare i campi qui sotto:
 * name diventa "Jurio S.r.l.", address l'indirizzo completo della sede legale, e P.IVA, REA, capitale
 * e PEC compaiono da soli nelle pagine legali e nei footer. I campi vuoti restano nascosti.
 *
 * Gli stessi valori stanno in src/shared/config/legalEntity.ts (app) e functions/src/legalEntity.ts
 * (email): tests/hosting/config/legalEntity.test.ts controlla che coincidano.
 *
 * Nelle pagine:
 *   data-entity="campo"        testo del campo (es. name, address)
 *   data-entity-email="campo"  link mailto: (email, pec)
 *   data-entity-if="campo"     elemento mostrato solo se il campo è compilato ("details" per la riga legale)
 *   data-entity-details        riga legale completa: denominazione, sede, P.IVA, REA, capitale, PEC
 */
(function () {
  var entity = {
    name: "Jurio",
    address: "Torino, Italia",
    email: "contatti@jurio.it",
    pec: "",
    vatNumber: "",
    taxCode: "",
    rea: "",
    shareCapital: ""
  };

  /** Riga con i dati societari; vuota finché non c'è almeno uno di P.IVA, C.F., REA, capitale o PEC. */
  function details(e) {
    var parts = [];
    if (e.vatNumber && (!e.taxCode || e.taxCode === e.vatNumber)) {
      parts.push((e.taxCode ? "C.F. e P.IVA " : "P.IVA ") + e.vatNumber);
    } else {
      if (e.taxCode) parts.push("C.F. " + e.taxCode);
      if (e.vatNumber) parts.push("P.IVA " + e.vatNumber);
    }
    if (e.rea) parts.push("REA " + e.rea);
    if (e.shareCapital) parts.push("Capitale sociale € " + e.shareCapital);
    if (e.pec) parts.push("PEC " + e.pec);
    if (!parts.length) return "";
    return [e.name, "Sede legale: " + e.address].concat(parts).join(" · ");
  }

  function value(field) {
    return field === "details" ? details(entity) : entity[field] || "";
  }

  function within(root, selector) {
    var found = Array.prototype.slice.call(root.querySelectorAll(selector));
    if (root.matches && root.matches(selector)) found.unshift(root);
    return found;
  }

  function apply(root) {
    within(root, "[data-entity]").forEach(function (el) {
      el.textContent = value(el.getAttribute("data-entity"));
    });
    within(root, "[data-entity-email]").forEach(function (el) {
      var address = value(el.getAttribute("data-entity-email"));
      el.textContent = address;
      el.setAttribute("href", "mailto:" + address);
    });
    within(root, "[data-entity-details]").forEach(function (el) {
      el.textContent = details(entity);
    });
    within(root, "[data-entity-if]").forEach(function (el) {
      if (value(el.getAttribute("data-entity-if"))) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    });
  }

  window.JurioLegalEntity = { data: entity, details: function (e) { return details(e || entity); }, apply: apply };

  function start() {
    apply(document);
    // Header e footer arrivano con fetch dopo il caricamento: si completano appena entrano nella pagina.
    new MutationObserver(function (records) {
      records.forEach(function (record) {
        record.addedNodes.forEach(function (node) {
          if (node.nodeType === 1) apply(node);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
