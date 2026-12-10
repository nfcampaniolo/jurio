import { Component, type ErrorInfo, type ReactNode } from "react";
import { ErrorScreen } from "@/shared/components/ErrorScreen";
import { isChunkLoadError, reloadOnceForStaleChunks, reportClientError } from "@/infrastructure/errorReporting";

interface AppErrorBoundaryProps {
  children: ReactNode;
  /** Quando cambia (es. il percorso), l'errore viene azzerato e la pagina riprova a disegnarsi. */
  resetKey?: string;
}

interface AppErrorBoundaryState {
  error: unknown;
}

/**
 * Evita la pagina bianca quando un componente va in errore: mostra una schermata di recupero
 * e segnala l'errore. Se manca un chunk dopo un deploy, ricarica la pagina una volta.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (isChunkLoadError(error)) {
      if (reloadOnceForStaleChunks()) return;
      reportClientError(error, "chunk_load");
      return;
    }
    reportClientError(error, "render", { componentStack: info.componentStack ?? undefined });
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    if (this.state.error === null) return this.props.children;

    const message = isChunkLoadError(this.state.error)
      ? "È disponibile una nuova versione di Jurio. Ricarica la pagina per continuare."
      : "La pagina non è stata caricata correttamente. L'errore è stato segnalato: ricarica la pagina per riprovare.";

    return <ErrorScreen message={message} />;
  }
}
