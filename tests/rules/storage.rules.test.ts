import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  type RulesTestContext,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { as, createRulesEnv, seedFirestore } from "./_env";

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createRulesEnv();
});

afterAll(async () => {
  await env?.cleanup();
});

const ctx = (uid?: string) => (uid ? as(env, uid) : env.unauthenticatedContext());

/** Il task di upload è un thenable: lo trasformo in una Promise vera per assertSucceeds/assertFails. */
function upload(c: RulesTestContext, path: string, contentType = "application/pdf", body = "%PDF-1.4"): Promise<unknown> {
  return new Promise((resolve, reject) => {
    c.storage().ref(path).putString(body, "raw", { contentType }).then(resolve, reject);
  });
}

const read = (c: RulesTestContext, path: string) => c.storage().ref(path).getMetadata();
const remove = (c: RulesTestContext, path: string) => c.storage().ref(path).delete();

async function seedFiles(paths: string[]): Promise<void> {
  await env.withSecurityRulesDisabled(async (admin) => {
    for (const path of paths) await upload(admin, path);
  });
}

beforeEach(async () => {
  await env.clearStorage();
  await env.clearFirestore();
  await seedFirestore(env, {
    "register/admin": { planId: "admin" },
    "register/alice": { planId: "personale" },
    "register/free": { planId: "free" },
    "documents/d1": { user: "alice", visibleTo: ["bob"] },
    "sentences/cc1": { fonte: "https://www.cortecostituzionale.it/" },
    "sentences/cass1": { fonte: "https://www.italgiure.giustizia.it/" },
  });
});

describe("documenti degli utenti", () => {
  beforeEach(async () => {
    await seedFiles(["users/alice/documents/d1.pdf"]);
  });

  it("legge il proprietario e chi ha il documento condiviso", async () => {
    await assertSucceeds(read(ctx("alice"), "users/alice/documents/d1.pdf"));
    await assertSucceeds(read(ctx("bob"), "users/alice/documents/d1.pdf"));
    await assertFails(read(ctx("eve"), "users/alice/documents/d1.pdf"));
    await assertFails(read(ctx(), "users/alice/documents/d1.pdf"));
  });

  it("scrive e cancella solo il proprietario", async () => {
    await assertSucceeds(upload(ctx("alice"), "users/alice/documents/d2.pdf"));
    await assertFails(upload(ctx("bob"), "users/alice/documents/d3.pdf"));
    await assertFails(remove(ctx("bob"), "users/alice/documents/d1.pdf"));
    await assertSucceeds(remove(ctx("alice"), "users/alice/documents/d1.pdf"));
  });
});

describe("immagine del profilo", () => {
  beforeEach(async () => {
    await seedFirestore(env, {
      "users/alice": { name: "Alice", assignedTeamId: "t1" },
      "users/dave": { name: "Dave" },
      "teams/t1": { member_ids: ["alice", "bob"], owners: ["carol"] },
    });
    await seedFiles([
      "users/alice/image_1080x1080.jpeg",
      "users/alice/image.jpeg",
      "users/dave/image_1080x1080.jpeg",
    ]);
  });

  it("la versione ridotta la vedono il proprietario e lo stesso team, come nome ed email", async () => {
    await assertSucceeds(read(ctx("alice"), "users/alice/image_1080x1080.jpeg"));
    await assertSucceeds(read(ctx("bob"), "users/alice/image_1080x1080.jpeg"));
    await assertSucceeds(read(ctx("carol"), "users/alice/image_1080x1080.jpeg"));
    await assertFails(read(ctx("eve"), "users/alice/image_1080x1080.jpeg"));
    await assertFails(read(ctx(), "users/alice/image_1080x1080.jpeg"));
  });

  it("senza team la vede solo il proprietario", async () => {
    await assertSucceeds(read(ctx("dave"), "users/dave/image_1080x1080.jpeg"));
    await assertFails(read(ctx("alice"), "users/dave/image_1080x1080.jpeg"));
    await assertFails(read(ctx(), "users/dave/image_1080x1080.jpeg"));
  });

  it("l'originale la vede solo il proprietario, anche nel team", async () => {
    await assertSucceeds(read(ctx("alice"), "users/alice/image.jpeg"));
    await assertFails(read(ctx("bob"), "users/alice/image.jpeg"));
    await assertFails(read(ctx("carol"), "users/alice/image.jpeg"));
  });
});

describe("altri file dell'utente", () => {
  beforeEach(async () => {
    await seedFiles(["users/alice/allegati/a.pdf"]);
  });

  it("i file fuori da documents/ li legge solo il proprietario", async () => {
    await assertSucceeds(read(ctx("alice"), "users/alice/allegati/a.pdf"));
    await assertFails(read(ctx("eve"), "users/alice/allegati/a.pdf"));
    await assertFails(read(ctx(), "users/alice/allegati/a.pdf"));
  });

  it("si scrive solo nella propria cartella", async () => {
    await assertSucceeds(upload(ctx("alice"), "users/alice/allegati/b.pdf"));
    await assertFails(upload(ctx("eve"), "users/alice/allegati/c.pdf"));
    await assertFails(remove(ctx("eve"), "users/alice/allegati/a.pdf"));
  });
});

describe("report interni", () => {
  beforeEach(async () => {
    await seedFiles(["reports/usage/2026-12.json"]);
  });

  it("li leggono solo gli admin e nessuno li scrive dal client", async () => {
    await assertSucceeds(read(ctx("admin"), "reports/usage/2026-12.json"));
    await assertFails(read(ctx("alice"), "reports/usage/2026-12.json"));
    await assertFails(upload(ctx("admin"), "reports/usage/2027-01.json", "application/json", "{}"));
  });
});

describe("sentenze", () => {
  beforeEach(async () => {
    await seedFiles(["sentences/cc1.pdf", "sentences/cass1.pdf"]);
  });

  it("i clienti leggono solo le sentenze della Corte costituzionale", async () => {
    await assertSucceeds(read(ctx("alice"), "sentences/cc1.pdf"));
    await assertFails(read(ctx("alice"), "sentences/cass1.pdf"));
    await assertFails(read(ctx("free"), "sentences/cc1.pdf"));
    await assertFails(read(ctx(), "sentences/cc1.pdf"));
  });

  it("gli admin leggono tutto e caricano solo documenti o immagini", async () => {
    await assertSucceeds(read(ctx("admin"), "sentences/cass1.pdf"));
    await assertSucceeds(upload(ctx("admin"), "sentences/nuova.pdf"));
    await assertFails(upload(ctx("admin"), "sentences/script.html", "text/html", "<script></script>"));
    await assertFails(upload(ctx("alice"), "sentences/altra.pdf"));
  });
});

describe("configurazioni pubbliche", () => {
  beforeEach(async () => {
    await seedFiles(["dataConfig.json", "plansConfig.json", "case-study/caso.pdf"]);
  });

  it("si leggono senza login e non si scrivono", async () => {
    for (const path of ["dataConfig.json", "plansConfig.json", "case-study/caso.pdf"]) {
      await assertSucceeds(read(ctx(), path));
      await assertFails(upload(ctx("admin"), path));
    }
  });

  it("i percorsi non dichiarati sono chiusi", async () => {
    await assertFails(upload(ctx("alice"), "varie/file.pdf"));
  });
});
