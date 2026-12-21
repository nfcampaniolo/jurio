import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { as, createRulesEnv, seedFirestore } from "./_env";
import firebase from "firebase/compat/app";
import "firebase/compat/firestore";

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createRulesEnv();
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedFirestore(env, {
    "register/admin": { planId: "admin" },
    "register/alice": { planId: "personale" },
    "register/bob": { planId: "business" },
    "register/prova": { planId: "prova" },
    "register/free": { planId: "free" },
  });
});

const db = (uid?: string) =>
  (uid ? as(env, uid) : env.unauthenticatedContext()).firestore();

describe("regola predefinita", () => {
  it("nega le collezioni non dichiarate", async () => {
    await assertFails(db("alice").doc("unknown/x").get());
    await assertFails(db("alice").doc("unknown/x").set({ a: 1 }));
  });
});

describe("documents", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "documents/d1": { user: "alice", visibleTo: ["bob"], nome_file: "atto.pdf", stato: "ok" },
    });
  });

  it("legge il proprietario e chi è in visibleTo, non gli altri", async () => {
    await assertSucceeds(db("alice").doc("documents/d1").get());
    await assertSucceeds(db("bob").doc("documents/d1").get());
    await assertFails(db("eve").doc("documents/d1").get());
    await assertFails(db().doc("documents/d1").get());
  });

  it("le query devono limitarsi ai documenti propri", async () => {
    await assertSucceeds(db("alice").collection("documents").where("user", "==", "alice").get());
    await assertFails(db("eve").collection("documents").get());
  });

  it("si crea solo a proprio nome e con un piano attivo, anche la prova", async () => {
    await assertSucceeds(db("alice").doc("documents/d2").set({ user: "alice" }));
    await assertSucceeds(db("prova").doc("documents/d3").set({ user: "prova", fascicoloIds: ["f1"] }));
    await assertFails(db("eve").doc("documents/d4").set({ user: "alice" }));
    // Senza piano (o con un piano scaduto) non si creano documenti: l'embedding lo paga Jurio.
    await assertFails(db("free").doc("documents/d5").set({ user: "free" }));
    await assertFails(db("eve").doc("documents/d6").set({ user: "eve" }));
  });

  it("alla creazione il client non sceglie chi vede il documento né l'esito dell'embedding", async () => {
    await assertFails(db("alice").doc("documents/d2").set({ user: "alice", visibleTo: ["bob"] }));
    await assertFails(db("alice").doc("documents/d2").set({ user: "alice", visibleTo: [] }));
    await assertFails(db("alice").doc("documents/d2").set({ user: "alice", isEmbeddingFinished: true }));
    await assertFails(db("alice").doc("documents/d2").set({ user: "alice", embedding: [0.1, 0.2] }));
  });

  it("il testo da indicizzare ha un tetto ampio (200 blocchi)", async () => {
    const blocks = (n: number) => Array.from({ length: n }, (_, i) => `blocco ${i}`);
    await assertSucceeds(db("alice").doc("documents/d2").set({ user: "alice", testo_integrale: blocks(200) }));
    await assertSucceeds(db("alice").doc("documents/d3").set({ user: "alice", testo_integrale: "testo intero" }));
    await assertFails(db("alice").doc("documents/d4").set({ user: "alice", testo_integrale: blocks(201) }));
    await assertFails(db("alice").doc("documents/d5").set({ user: "alice", testo_integrale: 42 }));
  });

  it("il proprietario rinomina il file e lo collega ai fascicoli, e non cambia altro", async () => {
    await assertSucceeds(db("alice").doc("documents/d1").update({ nome_file: "nuovo.pdf" }));
    await assertSucceeds(db("alice").doc("documents/d1").update({
      fascicoloIds: firebase.firestore.FieldValue.arrayUnion("f1"),
    }));
    await assertSucceeds(db("alice").doc("documents/d1").update({
      fascicoloIds: firebase.firestore.FieldValue.arrayRemove("f1"),
    }));
    await assertFails(db("alice").doc("documents/d1").update({ fascicoloIds: "f1" }));
    await assertFails(db("alice").doc("documents/d1").update({ visibleTo: ["eve"] }));
    await assertFails(db("alice").doc("documents/d1").update({ user: "eve" }));
    await assertFails(db("bob").doc("documents/d1").update({ nome_file: "x.pdf" }));
  });

  it("senza piano il proprietario rinomina e cancella ancora i propri documenti", async () => {
    await seedFirestore(env, { "documents/df": { user: "free", nome_file: "a.pdf" } });
    await assertSucceeds(db("free").doc("documents/df").update({ nome_file: "b.pdf" }));
    await assertSucceeds(db("free").doc("documents/df").delete());
  });

  it("cancella solo il proprietario", async () => {
    await assertFails(db("bob").doc("documents/d1").delete());
    await assertSucceeds(db("alice").doc("documents/d1").delete());
  });
});

describe("document_chunks (scritti solo dal server)", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "document_chunks/d1_chunk_0": { user: "alice", parentId: "d1", visibleTo: ["bob"], text: "testo" },
    });
  });

  it("li leggono il proprietario e chi è in visibleTo", async () => {
    await assertSucceeds(db("alice").doc("document_chunks/d1_chunk_0").get());
    await assertSucceeds(db("bob").doc("document_chunks/d1_chunk_0").get());
    await assertFails(db("eve").doc("document_chunks/d1_chunk_0").get());
  });

  it("nessun client li crea, modifica o cancella, nemmeno il proprietario o un admin", async () => {
    // Un chunk scritto dal client finirebbe nella ricerca AI di chi è in visibleTo.
    await assertFails(db("alice").doc("document_chunks/x_chunk_0").set({ user: "alice", parentId: "x", text: "t" }));
    await assertFails(db("alice").doc("document_chunks/x_chunk_1").set({ user: "alice", visibleTo: ["bob"], text: "t" }));
    await assertFails(db("alice").doc("document_chunks/d1_chunk_0").update({ fascicoloIds: ["f1"] }));
    await assertFails(db("alice").doc("document_chunks/d1_chunk_0").delete());
    await assertFails(db("admin").doc("document_chunks/d1_chunk_0").delete());
  });
});

describe("chats e messaggi", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "chats/c1": { user: "alice" },
      "chats/c1/messages/m1": { user: "alice", text: "ciao" },
    });
  });

  it("la chat e i messaggi sono solo del proprietario", async () => {
    await assertSucceeds(db("alice").doc("chats/c1").get());
    await assertSucceeds(db("alice").doc("chats/c1/messages/m1").get());
    await assertFails(db("eve").doc("chats/c1").get());
    await assertFails(db("eve").doc("chats/c1/messages/m1").get());
  });

  it("solo il proprietario segna l'apertura (lastOpenedAt, usata dalla conservazione dei dati)", async () => {
    const opened = { lastOpenedAt: firebase.firestore.FieldValue.serverTimestamp() };
    await assertSucceeds(db("alice").doc("chats/c1").update(opened));
    await assertFails(db("eve").doc("chats/c1").update(opened));
  });

  it("il proprietario della chat non si cambia dal client", async () => {
    await assertSucceeds(db("alice").doc("chats/c1").update({ title: "Nuovo titolo" }));
    await assertFails(db("alice").doc("chats/c1").update({ user: "bob" }));
  });

  it("i messaggi si scrivono solo nelle proprie chat e a proprio nome", async () => {
    await assertSucceeds(db("alice").doc("chats/c1/messages/m2").set({ user: "alice" }));
    await assertFails(db("eve").doc("chats/c1/messages/m3").set({ user: "eve" }));
  });
});

describe("fascicoli", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "fascicoli/f1": { user: "alice", visibleTo: ["bob"] },
      "fascicoli/f1/threads/t1": { user: "alice" },
      "fascicoli/f1/threads/t1/messages/m1": { user: "alice" },
    });
  });

  it("il fascicolo è leggibile da proprietario e condivisi", async () => {
    await assertSucceeds(db("alice").doc("fascicoli/f1").get());
    await assertSucceeds(db("bob").doc("fascicoli/f1").get());
    await assertFails(db("eve").doc("fascicoli/f1").get());
  });

  it("un fascicolo non ancora creato si può ascoltare", async () => {
    await assertSucceeds(db("eve").doc("fascicoli/nuovo").get());
    await assertFails(db().doc("fascicoli/nuovo").get());
  });

  it("i condivisi leggono thread e messaggi ma non li scrivono", async () => {
    await assertSucceeds(db("bob").doc("fascicoli/f1/threads/t1").get());
    await assertSucceeds(db("bob").doc("fascicoli/f1/threads/t1/messages/m1").get());
    await assertFails(db("bob").doc("fascicoli/f1/threads/t2").set({ user: "bob" }));
    await assertFails(db("bob").doc("fascicoli/f1/threads/t1/messages/m2").set({ user: "bob" }));
    await assertFails(db("eve").doc("fascicoli/f1/threads/t1").get());
  });

  it("il proprietario scrive thread e messaggi", async () => {
    await assertSucceeds(db("alice").doc("fascicoli/f1/threads/t2").set({ user: "alice" }));
    await assertSucceeds(db("alice").doc("fascicoli/f1/threads/t1/messages/m2").set({ user: "alice" }));
  });

  it("visibleTo e proprietario del fascicolo li scrive solo il server", async () => {
    await assertFails(db("alice").doc("fascicoli/f2").set({ user: "alice", visibleTo: ["eve"] }));
    await assertSucceeds(db("alice").doc("fascicoli/f2").set({ user: "alice", title: "Nuovo" }));
    await assertFails(db("alice").doc("fascicoli/f1").update({ visibleTo: ["bob", "eve"] }));
    await assertFails(db("alice").doc("fascicoli/f1").update({ user: "bob" }));
    await assertSucceeds(db("alice").doc("fascicoli/f1").update({ title: "Rinominato" }));
  });

  it("solo il proprietario modifica o cancella il fascicolo", async () => {
    await assertFails(db("bob").doc("fascicoli/f1").update({ nome: "x" }));
    await assertSucceeds(db("alice").doc("fascicoli/f1").update({ nome: "x" }));
  });
});

describe("users", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "teams/t1": { member_ids: ["alice", "bob"], owners: ["alice"] },
      "users/alice": { assignedTeamId: "t1" },
      "users/bob": { assignedTeamId: "t1" },
      "users/eve": {},
    });
  });

  it("ognuno legge e scrive i campi del proprio profilo", async () => {
    await assertSucceeds(db("alice").doc("users/alice").get());
    await assertSucceeds(db("alice").doc("users/alice").set({
      name: "Alice",
      surname: "Rossi",
      avatar: "users/alice/image_1080x1080.jpeg",
      role: "Avvocato",
      isAdult: true,
      consents: { privacy: true, terms: true, comms: false, marketing: false },
      email: "alice@example.test",
    }, { merge: true }));
    await assertSucceeds(db("alice").doc("users/alice").update({
      readBroadcasts: firebase.firestore.FieldValue.arrayUnion("b1"),
    }));
  });

  it("la registrazione crea il profilo con i soli campi del profilo", async () => {
    await assertSucceeds(db("nuovo").doc("users/nuovo").set({
      name: "Nuovo", surname: "", isAdult: true, email: "nuovo@example.test",
      consents: { privacy: true, terms: true, comms: false, marketing: false },
    }, { merge: true }));
    await assertFails(db("nuovo2").doc("users/nuovo2").set({ name: "X", status: "business" }, { merge: true }));
  });

  it.each([
    ["status", "business"],
    ["stripeCustomerId", "cus_altro"],
    ["assignedTeamId", "t2"],
    ["downgradeEmailSentAt", null],
    ["coupon", { id: "promo_x" }],
  ])("%s lo scrive solo il server", async (key, value) => {
    await assertFails(db("alice").doc("users/alice").set({ [key]: value }, { merge: true }));
    await assertFails(db("alice").doc("users/alice").update({ name: "Alice", [key]: value }));
  });

  it("l'email deve essere quella del login (la usano le email del server)", async () => {
    await assertFails(db("alice").doc("users/alice").set({ email: "vittima@example.test" }, { merge: true }));
    await assertSucceeds(db("alice").doc("users/alice").set({ email: "alice@example.test" }, { merge: true }));
  });

  it("i campi del profilo hanno tipo e lunghezza controllati", async () => {
    await assertFails(db("alice").doc("users/alice").set({ name: "x".repeat(201) }, { merge: true }));
    await assertFails(db("alice").doc("users/alice").set({ isAdult: "sì" }, { merge: true }));
    await assertFails(db("alice").doc("users/alice").set({ consents: { privacy: "sì" } }, { merge: true }));
    await assertFails(db("alice").doc("users/alice").set({ readBroadcasts: "b1" }, { merge: true }));
  });

  it("un campo vecchio fuori formato non blocca le altre modifiche", async () => {
    await seedFirestore(env, { "users/eve": { name: "x".repeat(500), status: "personale" } });
    await assertSucceeds(db("eve").doc("users/eve").update({ readBroadcasts: ["b1"] }));
  });

  it("il profilo non si cancella dal client (lo fa deleteAccount)", async () => {
    await assertFails(db("alice").doc("users/alice").delete());
  });

  it("i membri dello stesso team si vedono tra loro, gli altri no", async () => {
    await assertSucceeds(db("alice").doc("users/bob").get());
    await assertFails(db("eve").doc("users/bob").get());
    await assertFails(db("alice").doc("users/eve").get());
  });

  it("non si scrive il profilo di un altro", async () => {
    await assertFails(db("alice").doc("users/bob").set({ name: "x" }, { merge: true }));
  });

  it("lo storico dei consensi lo legge solo il titolare, anche se i colleghi vedono il profilo", async () => {
    await seedFirestore(env, { "users/bob/consent_events/e1": { source: "registrazione" } });
    await assertSucceeds(db("bob").doc("users/bob/consent_events/e1").get());
    await assertSucceeds(db("bob").collection("users/bob/consent_events").get());
    await assertFails(db("alice").doc("users/bob/consent_events/e1").get());
  });

  it("lo storico dei consensi lo scrive solo il server", async () => {
    await assertFails(db("bob").doc("users/bob/consent_events/e2").set({ source: "profilo" }));
    await assertFails(db("bob").doc("users/bob/consent_events/e1").delete());
  });
});

describe("register (piano dell'utente)", () => {
  it("si legge solo il proprio", async () => {
    await assertSucceeds(db("alice").doc("register/alice").get());
    await assertFails(db("alice").doc("register/bob").get());
  });

  it("il client non può cambiarsi il piano", async () => {
    await assertFails(db("alice").doc("register/alice").update({ planId: "admin" }));
    await assertFails(db("eve").doc("register/eve").set({ planId: "business" }));
  });

  it("i contatori d'uso sono solo in lettura", async () => {
    await seedFirestore(env, { "register/alice/usage/u1": { count: 3 } });
    await assertSucceeds(db("alice").doc("register/alice/usage/u1").get());
    await assertFails(db("alice").doc("register/alice/usage/u1").update({ count: 0 }));
    await assertFails(db("alice").doc("register/alice/usage/u2").set({ count: 0 }));
  });
});

describe("register/prompts", () => {
  const valid = { title: "Titolo", objective: "Obiettivo", content: "Testo" };

  beforeEach(async () => {
    await seedFirestore(env, {
      "register/alice/prompts/scrittura": { type: "scrittura", ...valid },
      "register/alice/prompts/altro": { type: "ricerca", ...valid },
    });
  });

  it("le istruzioni dell'add-in si modificano solo nei campi ammessi", async () => {
    const ref = db("alice").doc("register/alice/prompts/scrittura");
    await assertSucceeds(ref.update({ title: "Nuovo titolo" }));
    await assertFails(ref.update({ type: "playbook" }));
    await assertFails(ref.update({ title: "   " }));
    await assertFails(ref.update({ content: "x".repeat(10001) }));
  });

  it("gli altri prompt non si modificano dalla web app", async () => {
    await assertFails(db("alice").doc("register/alice/prompts/altro").update({ title: "x" }));
  });

  it("i prompt si creano solo lato server e non si toccano quelli altrui", async () => {
    await assertFails(db("alice").doc("register/alice/prompts/nuovo").set({ type: "scrittura", ...valid }));
    await assertFails(db("bob").doc("register/alice/prompts/scrittura").update({ title: "x" }));
    await assertFails(db("bob").doc("register/alice/prompts/scrittura").get());
  });
});

describe("banche dati (sentences, doctrine)", () => {
  beforeEach(async () => {
    await seedFirestore(env, { "sentences/s1": { testo: "..." }, "doctrine/d1": { testo: "..." } });
  });

  it("leggono solo gli utenti con un piano attivo", async () => {
    await assertSucceeds(db("alice").doc("sentences/s1").get());
    await assertSucceeds(db("prova").doc("doctrine/d1").get());
    await assertFails(db("free").doc("sentences/s1").get());
    await assertFails(db("senzaRegister").doc("sentences/s1").get());
    await assertFails(db().doc("sentences/s1").get());
  });

  it("scrivono solo gli admin, e solo in creazione", async () => {
    await assertFails(db("alice").doc("sentences/s2").set({ testo: "x" }));
    await assertSucceeds(db("admin").doc("sentences/s2").set({ testo: "x" }));
    await assertFails(db("admin").doc("sentences/s1").update({ testo: "y" }));
  });
});

describe("teams", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "teams/t1": {
        member_ids: ["owner", "coowner", "editor"],
        owners: ["owner"],
        co_owners: ["coowner"],
      },
      "teams/t1/members/editor": { role: "editor" },
      "teams/t1/activity/a1": { action: "member_added", actorUid: "owner" },
    });
  });

  it("il team è visibile solo ai membri", async () => {
    await assertSucceeds(db("editor").doc("teams/t1").get());
    await assertSucceeds(db("owner").doc("teams/t1").get());
    await assertFails(db("eve").doc("teams/t1").get());
  });

  it("team e membri si modificano solo dalle Cloud Functions", async () => {
    await assertFails(db("owner").doc("teams/t1").update({ name: "x" }));
    await assertFails(db("owner").doc("teams/t1/members/editor").update({ role: "owner" }));
    await assertFails(db("eve").doc("teams/t2").set({ owners: ["eve"], member_ids: ["eve"] }));
  });

  it("i membri leggono l'elenco dei membri, gli esterni no", async () => {
    await assertSucceeds(db("editor").doc("teams/t1/members/editor").get());
    await assertFails(db("eve").doc("teams/t1/members/editor").get());
  });

  it("il registro attività è visibile a owner, co-owner e admin", async () => {
    await assertSucceeds(db("owner").doc("teams/t1/activity/a1").get());
    await assertSucceeds(db("coowner").doc("teams/t1/activity/a1").get());
    await assertSucceeds(db("admin").doc("teams/t1/activity/a1").get());
    await assertFails(db("editor").doc("teams/t1/activity/a1").get());
    await assertFails(db("eve").doc("teams/t1/activity/a1").get());
  });

  it("nessuno scrive il registro attività dal client", async () => {
    await assertFails(db("owner").doc("teams/t1/activity/a2").set({ action: "team_deleted" }));
    await assertFails(db("admin").doc("teams/t1/activity/a1").delete());
  });
});

describe("notification", () => {
  beforeEach(async () => {
    await seedFirestore(env, { "notification/n1": { user: "alice", isRead: false, text: "Ciao" } });
  });

  it("il destinatario segna come letta e basta", async () => {
    await assertSucceeds(db("alice").doc("notification/n1").update({ isRead: true }));
    await assertFails(db("alice").doc("notification/n1").update({ text: "x" }));
    await assertFails(db("bob").doc("notification/n1").get());
    await assertFails(db("alice").doc("notification/n1").delete());
  });
});

describe("contenuti amministrati (meta, broadcast, prompt_library)", () => {
  it("leggono gli utenti autenticati, scrivono solo gli admin", async () => {
    await seedFirestore(env, { "meta/m1": { a: 1 }, "broadcast/b1": { a: 1 }, "prompt_library/p1": { a: 1 } });
    for (const path of ["meta/m1", "broadcast/b1", "prompt_library/p1"]) {
      await assertSucceeds(db("alice").doc(path).get());
      await assertFails(db().doc(path).get());
      await assertFails(db("alice").doc(path).set({ a: 2 }));
      await assertSucceeds(db("admin").doc(path).set({ a: 2 }));
    }
  });

  it("i piani sono pubblici in sola lettura", async () => {
    await seedFirestore(env, { "plans/personale": { price: 10 } });
    await assertSucceeds(db().doc("plans/personale").get());
    await assertFails(db("admin").doc("plans/personale").set({ price: 0 }));
  });
});

describe("dati solo lato server", () => {
  const serverOnly = [
    "logging/l1",
    "mail/m1",
    "stripeSessions/s1",
    "usage/alice/days/2026-12-10",
    "mcp_usage/alice/days/2026-12-10",
    "word_usage/alice/days/2026-12-10",
    "oauth_tokens/t1",
    "word_login_sessions/s1",
    "metadocument/m1",
  ];

  it.each(serverOnly)("%s non si scrive dal client", async (path) => {
    await assertFails(db("alice").doc(path).set({ user: "alice" }));
    await assertFails(db("admin").doc(path).set({ user: "admin" }));
  });

  it("le sessioni di login dell'add-in Word e i token OAuth non si leggono", async () => {
    await seedFirestore(env, { "word_login_sessions/s1": { uid: "alice" }, "oauth_tokens/t1": { user: "alice" } });
    await assertFails(db("alice").doc("word_login_sessions/s1").get());
    await assertFails(db("alice").doc("oauth_tokens/t1").get());
  });

  it("le statistiche d'uso si leggono solo per sé", async () => {
    await seedFirestore(env, { "usage/alice/days/d1": { n: 1 }, "word_usage_daily/d1": { n: 1 } });
    await assertSucceeds(db("alice").doc("usage/alice/days/d1").get());
    await assertFails(db("bob").doc("usage/alice/days/d1").get());
    await assertFails(db("alice").doc("word_usage_daily/d1").get());
    await assertSucceeds(db("admin").doc("word_usage_daily/d1").get());
  });
});

describe("oauth_codes", () => {
  it("li emette solo il server MCP: il client non li crea né li legge", async () => {
    await assertFails(db("alice").doc("oauth_codes/c1").set({ user: "alice" }));
    await assertFails(db("alice").doc("oauth_codes/c2").set({ user: "bob" }));
    await assertFails(db().doc("oauth_codes/c3").set({ user: "alice" }));
    await assertFails(db("alice").doc("oauth_codes/c1").get());
  });
});

describe("contacts", () => {
  // ID nel formato automatico di Firestore (20 caratteri alfanumerici), come addDoc.
  const ID = "AbCdEfGhIj0123456789";
  const contact = (overrides: Record<string, unknown> = {}) => ({
    name: "Ada Lovelace",
    email: "ada@example.test",
    subject: "Accesso",
    message: "Non riesco ad accedere al profilo.",
    consent: true,
    page: "/contatti",
    userAgent: "Mozilla/5.0",
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    ...overrides,
  });

  it("il modulo di contatto scrive anche senza login, leggono solo gli admin", async () => {
    await assertSucceeds(db().doc(`contacts/${ID}`).set(contact()));
    await assertFails(db("alice").doc(`contacts/${ID}`).get());
    await assertSucceeds(db("admin").doc(`contacts/${ID}`).get());
    await assertFails(db().doc(`contacts/${ID}`).set(contact({ subject: "Altro" }), { merge: true }));
  });

  it("accetta page e userAgent assenti o null", async () => {
    const minimal: Record<string, unknown> = contact();
    delete minimal.page;
    delete minimal.userAgent;
    await assertSucceeds(db().doc("contacts/AbCdEfGhIj0123456780").set(minimal));
    await assertSucceeds(db().doc("contacts/AbCdEfGhIj0123456781").set(contact({ page: null, userAgent: null })));
  });

  it("rifiuta un ID scelto dal client: finirebbe nelle email come numero di ticket", async () => {
    await assertFails(db().doc("contacts/www-sito-falso-it").set(contact()));
    await assertFails(db().doc("contacts/c1").set(contact()));
  });

  it.each([
    ["campi in più", { link: "https://sito-falso.example" }],
    ["nome vuoto", { name: "" }],
    ["nome oltre 100 caratteri", { name: "a".repeat(101) }],
    ["email senza dominio", { email: "ada@" }],
    ["email con spazi", { email: "ada @example.test" }],
    ["email oltre 254 caratteri", { email: `${"a".repeat(250)}@example.test` }],
    ["oggetto oltre 200 caratteri", { subject: "s".repeat(201) }],
    ["messaggio sotto 10 caratteri", { message: "breve" }],
    ["messaggio oltre 5000 caratteri", { message: "m".repeat(5001) }],
    ["senza consenso", { consent: false }],
    ["page non testuale", { page: 42 }],
    ["userAgent oltre 500 caratteri", { userAgent: "u".repeat(501) }],
    ["data scelta dal client", { createdAt: new Date("2020-01-01") }],
  ])("rifiuta: %s", async (_case, overrides) => {
    await assertFails(db().doc(`contacts/${ID}`).set(contact(overrides)));
  });

  it("rifiuta un messaggio senza i campi obbligatori", async () => {
    const withoutSubject: Record<string, unknown> = contact();
    delete withoutSubject.subject;
    await assertFails(db().doc(`contacts/${ID}`).set(withoutSubject));
  });

  it("accetta i valori al limite", async () => {
    await assertSucceeds(db().doc(`contacts/${ID}`).set(contact({
      name: "a".repeat(100), subject: "s".repeat(200), message: "m".repeat(5000), userAgent: "u".repeat(500),
    })));
  });
});

describe("consentLog", () => {
  it("il registro dei consensi cookie è solo del server", async () => {
    await seedFirestore(env, { "consentLog/r1": { consentId: "x", action: "accept_all" } });
    await assertFails(db().doc("consentLog/r1").get());
    await assertFails(db("alice").doc("consentLog/r1").get());
    await assertFails(db("admin").doc("consentLog/r1").get());
    await assertFails(db().collection("consentLog").add({ consentId: "x" }));
    await assertFails(db("alice").doc("consentLog/r2").set({ consentId: "x" }));
    await assertFails(db("admin").doc("consentLog/r1").delete());
  });
});

describe("contact_limits", () => {
  it("i contatori dei limiti del modulo contatti sono solo del server", async () => {
    await assertFails(db().doc("contact_limits/day_2026-12-18").get());
    await assertFails(db("admin").doc("contact_limits/day_2026-12-18").set({ confirmations: 0 }));
    await assertFails(db("alice").doc("contact_limits/day_2026-12-18").set({ confirmations: 0 }));
  });
});

describe("deep_analysis_sessions", () => {
  beforeEach(async () => {
    await seedFirestore(env, { "deep_analysis_sessions/s1": { user: "alice", job: { status: "queued" } } });
  });

  it("il client non imposta né modifica il job", async () => {
    await assertFails(db("alice").doc("deep_analysis_sessions/s2").set({ user: "alice", job: {} }));
    await assertSucceeds(db("alice").doc("deep_analysis_sessions/s3").set({ user: "alice" }));
    await assertFails(db("alice").doc("deep_analysis_sessions/s1").update({ job: { status: "done" } }));
    await assertSucceeds(db("alice").doc("deep_analysis_sessions/s1").update({ titolo: "x" }));
    // Apertura: sposta in avanti la scadenza per inattività; i colleghi del team non possono.
    await assertSucceeds(db("alice").doc("deep_analysis_sessions/s1").update({ lastOpenedAt: firebase.firestore.FieldValue.serverTimestamp() }));
    await assertFails(db("bob").doc("deep_analysis_sessions/s1").update({ lastOpenedAt: firebase.firestore.FieldValue.serverTimestamp() }));
    await assertFails(db("bob").doc("deep_analysis_sessions/s1").get());
  });

  it("gli avvii dei job li crea solo il server (il client non fa partire analisi da sé)", async () => {
    await seedFirestore(env, { "deep_analysis_sessions/s1/job_dispatches/j1": { jobId: "j1" } });
    await assertFails(db("alice").doc("deep_analysis_sessions/s1/job_dispatches/j2").set({ jobId: "j2" }));
    await assertFails(db("alice").doc("deep_analysis_sessions/s1/job_dispatches/j1").get());
    await assertFails(db("alice").doc("deep_analysis_sessions/s1/job_dispatches/j1").delete());
  });
});
