import { defineConfig } from "vitest/config";

/**
 * Test delle regole di Firestore e Storage. Servono gli emulatori: si lanciano con
 * `npm run test:rules`, che li avvia (Java 21+) ed esegue questa configurazione.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/rules/**/*.test.ts"],
    // Firestore e Storage dell'emulatore sono condivisi: i file non devono girare in parallelo.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
