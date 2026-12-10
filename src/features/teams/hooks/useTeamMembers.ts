import { useEffect, useState } from "react";
import { collection, onSnapshot, doc, getDoc } from "firebase/firestore";
import { useNavigate } from "react-router-dom";
import { toast } from "react-hot-toast";
import { fetchWithSecurity } from "@/config/apiClient";
import { getAssign } from "@/config/env";
import { getDb } from "@/infrastructure/db";
import { getAvatar } from "@/shared/services/storage";
import type { TeamMember } from "@/interfaces/interfaces";

export interface EnrichedTeamMember extends TeamMember {
  displayName: string;
  avatarUrl?: string;
}

export interface UseTeamMembersProps {
  teamId: string;
  currentUserUid: string;
}

const REMOVE_MEMBER_ENDPOINT = getAssign().REMOVE_MEMBER_ENDPOINT;
const CHANGE_MEMBER_ROLE_URL = getAssign().CHANGE_MEMBER_ROLE_URL;

export function useTeamMembers({ teamId, currentUserUid }: UseTeamMembersProps) {
  const [members, setMembers] = useState<EnrichedTeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    let isMounted = true;
    let unsubscribe: (() => void) | undefined;

    const setupSubscription = async () => {
      setLoading(true);
      try {
        const db = await getDb();
        if (!isMounted) return;

        const q = collection(db, `teams/${teamId}/members`);

        unsubscribe = onSnapshot(q, async (snapshot) => {
          const membersPromises = snapshot.docs.map(async (memberDoc) => {
            const uid = memberDoc.id;
            const memberData = memberDoc.data() as TeamMember;

            let displayName = memberData.email || uid;
            let avatarUrl: string | undefined = undefined;

            try {
              const userRef = doc(db, `users/${uid}`);
              const userSnap = await getDoc(userRef);

              if (userSnap.exists()) {
                const userData = userSnap.data();
                const name = userData.name || "";
                const surname = userData.surname || "";

                if (name || surname) {
                  displayName = `${name} ${surname}`.trim();
                }
              }
              avatarUrl = await getAvatar(uid);
            } catch (err) {
              console.log(err);
            }

            return {
              ...memberData,
              uid,
              displayName,
              avatarUrl,
            } as EnrichedTeamMember;
          });

          const resolvedMembers = await Promise.all(membersPromises);

          if (isMounted) {
            setMembers(resolvedMembers);
            setLoading(false);
          }
        });
      } catch (error) {
        console.error("Errore nel caricamento dei membri del team:", error);
        if (isMounted) setLoading(false);
      }
    };

   void setupSubscription();

    return () => {
      isMounted = false;
      if (unsubscribe) {
        unsubscribe();
      }
    };
  }, [teamId]);

  const handleRoleChange = async (targetUid: string, newRole: string) => {
    if (targetUid === currentUserUid) {
      toast.error("Non puoi cambiare il tuo stesso ruolo!");
      return;
    }

    try {
      if (!CHANGE_MEMBER_ROLE_URL) throw new Error("URL Cloud Function non configurato");

      const response = await fetchWithSecurity(CHANGE_MEMBER_ROLE_URL, {
        teamId,
        targetUid,
        role: newRole,
      });

      if (response.status === 403) {
        toast.error("Solo i proprietari del Workspace possono cambiare i ruoli.");
        return;
      }
      if (!response.ok) {
        throw new Error("Errore durante la risposta dal server");
      }

      // Il ruolo arriva anche dalla sottoscrizione ai membri; l'aggiornamento locale evita il ritardo.
      setMembers((prev) =>
        prev.map((m) => (m.uid === targetUid ? { ...m, role: newRole as TeamMember["role"] } : m))
      );
      toast.success("Ruolo aggiornato con successo");
    } catch (e: unknown) {
      toast.error("Errore nell'aggiornamento del ruolo. Riprova.");
      console.error(e);
    }
  };

  const getInitial = (nameStr?: string) => {
    if (!nameStr) return "?";
    return nameStr.charAt(0).toUpperCase();
  };

  const removeMember = async (uidDelete: string, revokeDocumentAccess: boolean) => {
    try {
      // 1. Chiamata HTTP tramite l'helper di sicurezza
      const response = await fetchWithSecurity(REMOVE_MEMBER_ENDPOINT, {
        teamId,
        uidDelete,
        revokeDocumentAccess,
      });
      const data = await response.json();

      // 2. Gestione Errori dal Backend
      if (!response.ok) {
        throw new Error(data.error || "Errore durante l'operazione sul server");
      }

      // 3. Aggiornamento UI ottimistico (solo dopo conferma server)
      setMembers((prevMembers) => prevMembers.filter((m) => m.uid !== uidDelete));

      // 4. Gestione Redirect post-abbandono
      if (uidDelete === currentUserUid) {
       void navigate("/profilo");
      }
    } catch (error: unknown) {
      console.error("[removeMember] Error:", error);
      toast.error("Impossibile completare l'operazione");
      throw error;
    }
  };

  return {
    members,
    loading,
    handleRoleChange,
    getInitial,
    removeMember,
  };
}