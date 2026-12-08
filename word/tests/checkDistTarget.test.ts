import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TARGETS } = require("../build-targets") as typeof import("../build-targets");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { verificaDist } = require("../scripts/check-dist-target") as {
  verificaDist: (manifestXml: string | null, progetto?: string) => string | null;
};

const manifest = (id: string) => `<OfficeApp><Id>${id}</Id></OfficeApp>`;

describe("Predeploy hosting word: build coerente con il progetto", () => {
  it("consente la build di produzione verso jurio-it", () => {
    expect(verificaDist(manifest(TARGETS.production.manifestId), "jurio-it")).toBeNull();
  });

  it("consente la build di staging verso jurio-it-dev", () => {
    expect(verificaDist(manifest(TARGETS.staging.manifestId), "jurio-it-dev")).toBeNull();
  });

  it("blocca la build di staging verso la produzione e indica il comando giusto", () => {
    const errore = verificaDist(manifest(TARGETS.staging.manifestId), "jurio-it");
    expect(errore).toContain('build "staging"');
    expect(errore).toContain("npm run deploy:prod");
  });

  it("blocca la build di produzione verso dev", () => {
    expect(verificaDist(manifest(TARGETS.production.manifestId), "jurio-it-dev")).toContain("npm run deploy:dev");
  });

  it("blocca la build del dev server locale in qualsiasi progetto", () => {
    expect(verificaDist(manifest(TARGETS.development.manifestId), "jurio-it")).not.toBeNull();
    expect(verificaDist(manifest(TARGETS.development.manifestId), "jurio-it-dev")).not.toBeNull();
  });

  it("blocca se manca la build, l'Id è sconosciuto o il progetto non è noto", () => {
    expect(verificaDist(null, "jurio-it")).toContain("non esiste");
    expect(verificaDist(manifest("00000000-0000-0000-0000-000000000000"), "jurio-it")).toContain("non corrisponde");
    expect(verificaDist(manifest(TARGETS.production.manifestId), undefined)).toContain("GCLOUD_PROJECT");
  });
});
