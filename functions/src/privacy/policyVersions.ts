/**
 * Versioni dei documenti legali pubblicati. Devono coincidere con `document.version` in
 * public/privacy.html e public/termini.html (lo controlla tests/hosting/config/policyVersions.test.ts):
 * il registro dei consensi dell'account le annota a ogni scelta dell'utente.
 * Se cambia una delle due pagine, aggiornare qui e pubblicare insieme Hosting e Functions.
 */
export const PRIVACY_VERSION = "1.4";
export const TERMS_VERSION = "2.0";
