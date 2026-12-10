import { Request, Response } from "express";
import { FieldValue, WriteBatch, Query } from "firebase-admin/firestore";
import { withSecureApiEndpoint } from "../_utils";
import { updateUserDocuments, removeUserVisibilityFromDocuments, validateTeamUser } from "./_utils";
import { getDb } from "../_deps";
import {
  DeleteTeamRequestBody,
  DeleteTeamResponse,
  ShareAllTeamDocumentsRequestBody,
  ShareAllTeamDocumentsResponse,
  UpdateTeamSettingsRequestBody,
  UpdateTeamSettingsResponse,
} from "./_interfaces";
import { enqueueCloseTeamEmail } from "../email/team/logic";
import { logSafeError } from "../_logging";
import { buildTeamActivity, newTeamActivityRef, recordTeamActivity, TeamActivityDetails } from "./_activity";

const db = getDb();

export async function executeDeleteTeam(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (requesterUid): Promise<void> => {
    if (!(await validateTeamUser(requesterUid, res))) return;

    // 2. Sanitizzazione e Type-Safety Input
    const body = (req.body ?? {}) as DeleteTeamRequestBody;
    
    const teamIdRaw = typeof body.teamId === "string" ? body.teamId : "";
    const revokeDocumentAccess = typeof body.revokeDocumentAccess === "boolean" ? body.revokeDocumentAccess : false;

    const teamId = teamIdRaw.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100);

    if (!teamId) {
      res.status(400).json({ error: "Bad Request: Missing or invalid 'teamId'" });
      return;
    }

    // 3. Verifica Team e Permessi (Solo gli owner possono cancellare il team)
    const teamRef = db.collection("teams").doc(teamId);
    const teamSnap = await teamRef.get();

    if (!teamSnap.exists) {
      res.status(404).json({ error: "Not Found: Team non trovato" });
      return;
    }

    const teamData = teamSnap.data() as Record<string, any>;
    const owners = Array.isArray(teamData.owners) ? teamData.owners : [];

    if (!owners.includes(requesterUid)) {
      res.status(403).json({ error: "Forbidden: Only team owners can delete the team" });
      return;
    }

    // 4. Recupero membri ed email
    const membersSnap = await teamRef.collection("members").get();
    const allMemberIds = membersSnap.docs
      .map(doc => doc.id)
      .filter(id => typeof id === "string" && id.trim().length > 0);
      
    const allMemberEmails = membersSnap.docs
      .map(doc => doc.data()?.email)
      .filter((email): email is string => typeof email === "string" && email.trim().length > 0);

    const membersToReassign = allMemberIds.filter(id => id !== requesterUid);
    
    // 5. Riassegnazione o rimozione visibilità documenti
    const reassignPromises = membersToReassign.map(async (memberId) => {
      if (revokeDocumentAccess === true) {
         await updateUserDocuments(memberId, requesterUid);
      }
      await removeUserVisibilityFromDocuments(memberId); 
    });
    await Promise.all(reassignPromises);

    // 6. Costruzione Batch Multipli (Gestione limite 500 operazioni per batch di Firestore)
    const batches: WriteBatch[] = [];
    let currentBatch = db.batch();
    let operationCount = 0;

    const incrementBatch = () => {
      operationCount++;
      if (operationCount === 500) {
        batches.push(currentBatch);
        currentBatch = db.batch();
        operationCount = 0;
      }
    };

    // A) Pulizia profili utente e register dei membri
    for (const memberId of allMemberIds) {
      const userRef = db.collection("users").doc(memberId);
      currentBatch.update(userRef, {
        assignedTeamId: FieldValue.delete()
      });
      
      const regRef = db.collection("register").doc(memberId);
      currentBatch.update(regRef, { 
        assignedTeamId: FieldValue.delete(),
        provider: FieldValue.delete()
      });
      
      incrementBatch();
    }

    // B) Cancellazione documenti sub-collection members
    membersSnap.docs.forEach(docSnap => {
      currentBatch.delete(docSnap.ref);
      incrementBatch();
    });

    // C) Cancellazione documento principale del team
    currentBatch.delete(teamRef);
    incrementBatch();

    // D) Registro attività: la sotto-collection activity sopravvive al team fino alla scadenza TTL
    currentBatch.set(newTeamActivityRef(teamId), buildTeamActivity({
      teamId,
      action: "team_deleted",
      actorUid: requesterUid,
      details: { members: allMemberIds.length, documentsTransferred: revokeDocumentAccess },
    }));
    incrementBatch();

    if (operationCount > 0) {
      batches.push(currentBatch);
    }

    // Esecuzione parallela dei batch di Firestore
    await Promise.all(batches.map(batch => batch.commit()));

    // 7. Notifica massiva di chiusura team
    if (allMemberEmails.length > 0) {
      const teamNameStr = typeof teamData.name === "string" ? teamData.name : "Workspace";
      void enqueueCloseTeamEmail({ 
        email: allMemberEmails, 
        teamName: teamNameStr 
      }).catch(mailErr => {
        logSafeError("TEAM_CLOSURE_EMAIL_FAILED", mailErr);
      });
    }

    // 8. Risposta al Client
    const responsePayload: DeleteTeamResponse = { 
      success: true, 
      message: "Team deleted successfully and documents reassigned" 
    };

    res.status(200).json(responsePayload);
  });
}

export async function executeShareAllTeamDocuments(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (callerUid): Promise<void> => {
    if (!(await validateTeamUser(callerUid, res))) return;

    // 2. Sanitizzazione e Type-Safety Input
    const body = (req.body ?? {}) as ShareAllTeamDocumentsRequestBody;
    const teamIdRaw = typeof body.teamId === "string" ? body.teamId : "";
    
    const teamId = teamIdRaw.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100);

    if (!teamId) {
      res.status(400).json({ error: "Bad Request: Missing or invalid 'teamId'" });
      return;
    }

    // 3. Lettura Team e Controlli di Accesso
    const teamRef = db.collection("teams").doc(teamId);
    const teamSnap = await teamRef.get();

    if (!teamSnap.exists) {
      res.status(404).json({ error: "Not Found: Team non trovato" });
      return;
    }

    const teamData = teamSnap.data() as Record<string, any>;
    const owners = Array.isArray(teamData.owners) ? teamData.owners : [];
    const coOwners = Array.isArray(teamData.co_owners) ? teamData.co_owners : [];

    const isOwner = owners.includes(callerUid);
    const isCoOwner = coOwners.includes(callerUid);
    
    if (!isOwner && !isCoOwner) {
      res.status(403).json({ error: "Forbidden: Solo i manager possono forzare la condivisione dello storico" });
      return;
    }

    // 4. Recupero Membri del Team
    const membersSnap = await teamRef.collection("members").get();
    const memberIds = membersSnap.docs
      .map(doc => doc.id)
      .filter(id => typeof id === "string" && id.trim().length > 0);

    if (memberIds.length === 0) {
      const emptyPayload: ShareAllTeamDocumentsResponse = { 
        success: true, 
        updatedCount: 0, 
        message: "Nessun membro nel team" 
      };
      res.status(200).json(emptyPayload);
      return;
    }

    const bulkWriter = db.bulkWriter();
    let updatedCount = 0;

    const updateData = {
      visibleTo: FieldValue.arrayUnion(...memberIds)
    };

    const queueUpdates = async (query: Query) => {
      const snap = await query.get();
      snap.docs.forEach((doc) => {
        void bulkWriter.update(doc.ref, updateData);
        updatedCount++;
      });
    };

    // 5. Esecuzione Query Multiple e Aggiornamento Bulk
    for (const uid of memberIds) {
      await Promise.all([
        queueUpdates(db.collection("documents").where("user", "==", uid)),
        queueUpdates(db.collection("document_chunks").where("user", "==", uid)),
        queueUpdates(db.collection("fascicoli").where("user", "==", uid))
      ]);
    }

    await bulkWriter.close();

    await recordTeamActivity({
      teamId,
      action: "documents_shared",
      actorUid: callerUid,
      details: { updatedCount },
    });

    // 6. Risposta al Client
    const responsePayload: ShareAllTeamDocumentsResponse = { 
      success: true, 
      updatedCount,
      message: "Storico condiviso con successo" 
    };

    res.status(200).json(responsePayload);
  });
}
export const TEAM_NAME_MAX_LENGTH = 80;

/** Nome del Workspace: niente caratteri di controllo, spazi compattati, massimo 80 caratteri. */
export function sanitizeTeamName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TEAM_NAME_MAX_LENGTH)
    .trim();
}

/**
 * Nome e visibilità predefinita del Workspace. Sostituisce la scrittura diretta dal client,
 * che le regole Firestore negano (teams: allow write: if false).
 */
export async function executeUpdateTeamSettings(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (callerUid): Promise<void> => {
    if (!(await validateTeamUser(callerUid, res))) return;

    const body = (req.body ?? {}) as UpdateTeamSettingsRequestBody;
    const teamId = typeof body.teamId === "string"
      ? body.teamId.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100)
      : "";
    const name = sanitizeTeamName(body.name);
    const visibility = body.visibilityDefault;

    if (!teamId || !name || (visibility !== "team" && visibility !== "private")) {
      res.status(400).json({ error: "Bad Request: 'teamId', 'name' e 'visibilityDefault' (team|private) sono obbligatori" });
      return;
    }

    const teamRef = db.collection("teams").doc(teamId);

    const outcome = await db.runTransaction(async (tx) => {
      const teamSnap = await tx.get(teamRef);
      if (!teamSnap.exists) return "not_found" as const;

      const teamData = teamSnap.data() as Record<string, any>;
      const owners = Array.isArray(teamData.owners) ? teamData.owners : [];
      const coOwners = Array.isArray(teamData.co_owners) ? teamData.co_owners : [];
      if (!owners.includes(callerUid) && !coOwners.includes(callerUid)) return "forbidden" as const;

      const changes: TeamActivityDetails = {};
      if (teamData.name !== name) changes.name = name;
      if (teamData.visibility_default !== visibility) changes.visibilityDefault = visibility;
      if (Object.keys(changes).length === 0) return "unchanged" as const;

      tx.update(teamRef, { name, visibility_default: visibility });
      tx.set(newTeamActivityRef(teamId), buildTeamActivity({
        teamId,
        action: "settings_updated",
        actorUid: callerUid,
        details: changes,
      }));
      return "updated" as const;
    });

    if (outcome === "not_found") {
      res.status(404).json({ error: "Not Found: Team non trovato" });
      return;
    }
    if (outcome === "forbidden") {
      res.status(403).json({ error: "Forbidden: Solo i proprietari o co-proprietari possono modificare le impostazioni" });
      return;
    }

    const responsePayload: UpdateTeamSettingsResponse = { success: true, changed: outcome === "updated" };
    res.status(200).json(responsePayload);
  });
}
