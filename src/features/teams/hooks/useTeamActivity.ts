import { useEffect, useState } from "react";
import { collection, getDocs, limit, onSnapshot, orderBy, query, type Timestamp } from "firebase/firestore";
import { getDb } from "@/infrastructure/db";
import type { MemberLabels, TeamActivityEntry } from "../teamActivityText";

export const TEAM_ACTIVITY_PAGE_SIZE = 50;

/** Ultime voci del registro attività (leggibile solo da owner e co-owner, vedi firestore.rules). */
export function useTeamActivity(teamId: string) {
  const [entries, setEntries] = useState<TeamActivityEntry[]>([]);
  const [members, setMembers] = useState<MemberLabels>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let isMounted = true;
    let unsubscribe: (() => void) | undefined;

    const setup = async () => {
      try {
        const db = await getDb();
        if (!isMounted) return;

        // Etichette dei membri attuali: una lettura basta, l'elenco cambia di rado.
        void getDocs(collection(db, `teams/${teamId}/members`))
          .then((snap) => {
            if (!isMounted) return;
            const labels = new Map<string, string>();
            snap.docs.forEach((d) => {
              const email = d.data().email;
              if (typeof email === "string" && email) labels.set(d.id, email);
            });
            setMembers(labels);
          })
          .catch(() => undefined);

        const q = query(
          collection(db, `teams/${teamId}/activity`),
          orderBy("createdAt", "desc"),
          limit(TEAM_ACTIVITY_PAGE_SIZE)
        );

        unsubscribe = onSnapshot(
          q,
          (snapshot) => {
            if (!isMounted) return;
            setEntries(
              snapshot.docs.map((d) => {
                const data = d.data();
                const createdAt = data.createdAt as Timestamp | null | undefined;
                return {
                  id: d.id,
                  action: String(data.action ?? ""),
                  actorUid: String(data.actorUid ?? ""),
                  targetUid: typeof data.targetUid === "string" ? data.targetUid : null,
                  targetEmail: typeof data.targetEmail === "string" ? data.targetEmail : null,
                  details: (data.details ?? {}) as TeamActivityEntry["details"],
                  createdAt: createdAt?.toDate ? createdAt.toDate() : null,
                };
              })
            );
            setError(false);
            setLoading(false);
          },
          (err) => {
            console.error("Errore nel caricamento del registro attività:", err);
            if (!isMounted) return;
            setError(true);
            setLoading(false);
          }
        );
      } catch (err) {
        console.error("Errore nel caricamento del registro attività:", err);
        if (isMounted) {
          setError(true);
          setLoading(false);
        }
      }
    };

    void setup();

    return () => {
      isMounted = false;
      unsubscribe?.();
    };
  }, [teamId]);

  return { entries, members, loading, error };
}
