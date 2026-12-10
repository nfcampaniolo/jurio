import express, { type Request } from "express";
import helmet from "helmet";
import cors from "cors";
import { corsOptions } from "./config/cors";
import { metadataRouter } from "./routes/metadata.routes";
import { oauthRouter } from "./routes/oauth.routes";
import { mcpRouter } from "./routes/mcp.routes";

export const app = express();

// 1. Hardening Header e Limite Payload
app.use(helmet());
app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: false, limit: "10kb" }));

// 2. CORS Restrittivo
app.use(cors(corsOptions));

// 3. Normalizzazione URL: rimuove il prefisso /mcp se presente
app.use((req, res, next) => {
  if (req.url.startsWith("/mcp/")) {
    req.url = req.url.replace(/^\/mcp/, "");
  } else if (req.url === "/mcp") {
    req.url = "/";
  }
  next();
});

// 4. Chi apre l'indirizzo del server nel browser (es. cliccandolo in un'email) va alla guida.
//    I client MCP non chiedono text/html: i loro GET (stream SSE) e i POST passano oltre.
export const MCP_GUIDE_URL = "https://jurio.it/mcp-ai";

export function isBrowserNavigation(req: Pick<Request, "method" | "path" | "headers">): boolean {
  if (req.method !== "GET" || req.path !== "/") return false;
  if (req.headers.authorization) return false;
  const accept = String(req.headers.accept ?? "").toLowerCase();
  return accept.includes("text/html") && !accept.includes("text/event-stream");
}

app.use((req, res, next) => {
  if (isBrowserNavigation(req)) {
    res.redirect(302, `${MCP_GUIDE_URL}?utm_source=mcp_endpoint&utm_medium=redirect`);
    return;
  }
  next();
});

// 5. Moduli Applicativi
app.use(metadataRouter);
app.use(oauthRouter);
app.use(mcpRouter);

// 6. Fallback 404 per rotte non gestite
app.use((req, res) => {
  res.status(404).json({ error: "not_found", message: "Endpoint non trovato." });
});
