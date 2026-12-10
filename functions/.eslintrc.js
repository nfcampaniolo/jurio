module.exports = {
  root: true,
  env: {
    es6: true,
    node: true,
  },
  extends: [
    "eslint:recommended",
    "plugin:import/errors",
    "plugin:import/warnings",
    "plugin:import/typescript",
    "plugin:@typescript-eslint/recommended",
  ],
  parser: "@typescript-eslint/parser",
  parserOptions: {
    project: ["tsconfig.json", "tsconfig.dev.json"],
    sourceType: "module",
  },
  ignorePatterns: [
    "/lib/**/*", // Ignore built files.
    "/generated/**/*", // Ignore generated files.
  ],
  plugins: [
    "@typescript-eslint",
    "import",
  ],
  // Niente preset di stile (era "google": 10.000 segnalazioni di formattazione mai seguite dal codice).
  // Restano le regole che trovano errori veri; la CI le fa rispettare (npm run lint).
  rules: {
    "import/no-unresolved": 0,
    // while (true) per la paginazione è voluto
    "no-constant-condition": ["error", { checkLoops: false }],
    // .catch(() => {}) sulle pulizie "best effort" e i callback opzionali vuoti sono voluti
    "@typescript-eslint/no-empty-function": ["error", { allow: ["arrowFunctions", "asyncFunctions"] }],
  },
};
