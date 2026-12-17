import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { execSync } from "child_process";

/** Versione mostrata in Error Reporting: commit corrente, o data della build se git non c'è. */
function appRelease(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return new Date().toISOString().slice(0, 16);
  }
}

export default defineConfig({
  define: {
    __APP_RELEASE__: JSON.stringify(appRelease()),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "spa-fallback-to-app-html",
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          const url = req.url?.split("?")[0] ?? "";

          // Esclude solo se termina con una reale estensione file (es. .js, .css, .png, .wasm)
          const hasFileExtension = /\.[a-zA-Z0-9]+$/.test(url);
          const isInternalVite =
            url.startsWith("/@") ||
            url.startsWith("/src/") ||
            url.startsWith("/node_modules/");

          const isHtmlRequest = req.headers.accept?.includes("text/html");

          if (req.method === "GET" && isHtmlRequest && !hasFileExtension && !isInternalVite) {
            req.url = "/app.html";
          }

          next();
        });
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@functions": path.resolve(__dirname, "functions/src"),
    },
  },
  server: {
    headers: {
      // Necessari per @ffmpeg/ffmpeg e WebAssembly ad alte prestazioni
      "Cross-Origin-Embedder-Policy": "credentialless",
      "Cross-Origin-Opener-Policy": "same-origin",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Embedder-Policy": "credentialless",
      "Cross-Origin-Opener-Policy": "same-origin",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext", // Ottimale per React 19, Tesseract e top-level await
    rollupOptions: {
      input: {
        app: path.resolve(__dirname, "app.html"),
      },
      // Esclude moduli server se accidentalmente referenziati nel codice client
      external: [
        "express",
        "firebase-admin",
        "firebase-functions",
        "@google-cloud/tasks",
        "@google-cloud/vision",
      ],
    },
  },
  test: {
    globals: true,
    // Due progetti: il frontend in jsdom, le Cloud Functions in node come in produzione
    // (con jsdom la loro suite impiegava più del doppio). include, exclude, setupFiles ed
    // environment stanno solo nei progetti: con extends: true gli array si sommerebbero.
    // Le regole si provano con gli emulatori: npm run test:rules (vitest.rules.config.ts).
    projects: [
      {
        extends: true,
        test: {
          name: "app",
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
          include: ["tests/**/*.{test,spec}.{ts,tsx}", "src/**/*.{test,spec}.{ts,tsx}"],
          exclude: [...configDefaults.exclude, "tests/rules/**", "tests/functions/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "functions",
          environment: "node",
          include: ["tests/functions/**/*.{test,spec}.ts"],
        },
      },
    ],
    coverage: {
      reporter: ["lcov", "text", "json-summary"],
      // Soglie appena sotto i valori del 2026-12-10 (87,9 / 79,1 / 88,3 / 89,6):
      // la CI fallisce se la copertura scende. Alzarle quando i valori crescono.
      thresholds: {
        statements: 87,
        branches: 78,
        functions: 87,
        lines: 89,
      },
      reportsDirectory: "coverage",
      include: ["src/**/*.{ts,tsx,js,jsx}", "functions/src/**/*.ts"],
      exclude: ["src/test/**", "functions/src/**/*.d.ts", "**/*.d.ts"],
    },
  },
});