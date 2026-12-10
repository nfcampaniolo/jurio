import { FiClock } from "react-icons/fi";
import { Loader2 } from "lucide-react";
import { useTeamActivity, TEAM_ACTIVITY_PAGE_SIZE } from "../hooks/useTeamActivity";
import { actorLabel, describeTeamActivity, formatActivityDate } from "../teamActivityText";

interface TeamActivityProps {
  teamId: string;
  currentUserUid: string;
}

export default function TeamActivity({ teamId, currentUserUid }: TeamActivityProps) {
  const { entries, members, loading, error } = useTeamActivity(teamId);

  return (
    <section
      className="relative p-6 sm:p-8 rounded-lg border border-(--color-border) shadow-(--shadow-soft) mx-auto w-full bg-(--color-surface) overflow-hidden"
      aria-labelledby="team-activity-title"
    >
      <div className="absolute top-0 left-0 right-0 h-0.75 bg-(--color-primary) opacity-90 z-20" />

      <div className="mb-6 mt-1">
        <h2
          id="team-activity-title"
          className="text-lg sm:text-xl font-medium text-(--color-text) tracking-tight flex items-center gap-2.5"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          <span className="p-1.5 rounded-md border border-(--color-border) bg-(--color-bg)">
            <FiClock className="w-4 h-4 text-(--color-text) opacity-80" />
          </span>
          Registro attività
        </h2>
        <p className="text-xs sm:text-sm text-(--color-muted) font-light mt-2 leading-relaxed">
          Chi ha aggiunto o rimosso membri, cambiato ruoli e impostazioni o condiviso documenti.
          Sono mostrate le ultime {TEAM_ACTIVITY_PAGE_SIZE} operazioni.
        </p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-(--color-muted) py-4" role="status">
          <Loader2 size={14} className="animate-spin" />
          <span className="text-xs font-bold uppercase tracking-widest">Caricamento…</span>
        </div>
      ) : error ? (
        <p className="text-xs sm:text-sm text-(--color-muted) font-light">
          Non è stato possibile caricare il registro. Riprova più tardi.
        </p>
      ) : entries.length === 0 ? (
        <p className="text-xs sm:text-sm text-(--color-muted) font-light">
          Nessuna attività registrata finora.
        </p>
      ) : (
        <ol className="divide-y divide-(--color-border) border border-(--color-border) rounded-md bg-(--color-bg) max-h-96 overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-4 px-4 py-3">
              <time
                className="shrink-0 sm:w-32 text-[11px] font-mono text-(--color-muted)"
                dateTime={entry.createdAt?.toISOString()}
              >
                {formatActivityDate(entry.createdAt)}
              </time>
              <span className="flex-1 text-xs sm:text-sm text-(--color-text) font-light">
                {describeTeamActivity(entry, members, currentUserUid)}
              </span>
              <span className="shrink-0 text-[11px] text-(--color-muted)">
                {actorLabel(entry, members, currentUserUid)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
