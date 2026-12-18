import { matchRoutes } from "react-router-dom";
import { appRoutes } from "@/routes/routes";

/** Modello della rotta (es. /chat/:chatId) al posto dell'indirizzo reale, per le statistiche. */
export function routePattern(pathname: string): string {
  const matches = matchRoutes(appRoutes, pathname);
  const path = matches?.[matches.length - 1]?.route.path;
  return !path || path === "*" ? "/pagina-non-trovata" : path;
}
