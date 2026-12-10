import { Request, Response } from "express";
import { withSecureApiEndpoint } from "../_utils";
import { getDb, getAdminAuth, getAdmin } from "../_deps";
import { FieldValue } from "firebase-admin/firestore";
import {
  AssignTeamSeatRequestBody,
  AssignTeamSeatResponse,
  ChangeTeamMemberRoleRequestBody,
  ChangeTeamMemberRoleResponse,
  RemoveTeamMemberRequestBody,
  RemoveTeamMemberResponse,
  TeamMemberRole,
} from "./_interfaces";
import { enqueueWelcomeTeamEmail, enqueueRemoveTeamEmail } from "../email/team/logic";
import { updateUserDocuments, removeUserVisibilityFromDocuments, validateTeamUser } from "./_utils";
import { logSafeError } from "../_logging";
import { buildTeamActivity, newTeamActivityRef } from "./_activity";

const db = getDb();
const admin = getAdmin();

export async function executeAssignTeamSeat(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (callerUid): Promise<void> => {
    if (!(await validateTeamUser(callerUid, res))) return;

    // 2. Sanitizzazione e Type-Safety Input
    const body = (req.body ?? {}) as AssignTeamSeatRequestBody;
    
    const teamIdRaw = typeof body.teamId === "string" ? body.teamId : "";
    const emailRaw = typeof body.email === "string" ? body.email : "";
    const voucherRaw = typeof body.voucher === "string" ? body.voucher : "";

    const teamId = teamIdRaw.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100);

    if (!teamId) {
      res.status(400).json({ error: "Bad Request: Missing or invalid 'teamId'" });
      return;
    }

    if (!emailRaw && !voucherRaw) {
      res.status(400).json({ error: "Bad Request: Devi fornire 'email' o 'voucher'" });
      return;
    }

    const cleanVoucher = voucherRaw ? voucherRaw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").substring(0, 50) : "";
    const isInviteFlow = !!emailRaw.trim();
    let targetUid: string;
    let targetEmail: string;

    // 3. Determinazione UID ed Email (Con controllo preventivo su Firebase Auth)
    if (isInviteFlow) {
      targetEmail = emailRaw.trim().toLowerCase().substring(0, 254);
      try {
        const userRecord = await getAdminAuth().getUserByEmail(targetEmail);
        targetUid = userRecord.uid;
      } catch (err: any) {
        if (err?.code === 'auth/user-not-found') {
          res.status(404).json({ errorCode: "user-not-found", error: "L'utente non è ancora registrato." });
          return;
        }
        throw err;
      }
    } else {
      targetUid = callerUid;
      const userRecord = await getAdminAuth().getUser(callerUid);
      targetEmail = typeof userRecord.email === "string" ? userRecord.email : ""; 
    }

    // 4. Transazione Atomica su Firestore
    const out = await db.runTransaction(async (tx) => {
      const teamRef = db.collection("teams").doc(teamId);
      const registerRef = db.collection("register").doc(targetUid);

      const [teamSnap, registerSnap] = await Promise.all([
        tx.get(teamRef),
        tx.get(registerRef)
      ]);

      if (!teamSnap.exists) {
        throw new Error("NOT_FOUND: Team non trovato");
      }
      
      const teamData = teamSnap.data() as Record<string, any>;
      const registerData = registerSnap.exists ? registerSnap.data() : {};

      // Controllo permessi se è un flusso di invito
      if (isInviteFlow) {
        const owners = Array.isArray(teamData.owners) ? teamData.owners : [];
        const coOwners = Array.isArray(teamData.co_owners) ? teamData.co_owners : [];
        
        const isOwner = owners.includes(callerUid);
        const isCoOwner = coOwners.includes(callerUid);
        
        if (!isOwner && !isCoOwner) {
          throw new Error("FORBIDDEN: Solo i proprietari o co-proprietari possono assegnare i posti");
        }
      }

      const memberIds = Array.isArray(teamData.member_ids) ? teamData.member_ids : [];
      if (memberIds.includes(targetUid)) {
        throw new Error("CONFLICT: L'utente fa già parte del Workspace");
      }

      const isAlreadyBusiness = registerData?.planId === "business";
      const vouchers = Array.isArray(teamData.vouchers) ? teamData.vouchers : [];
      const updatedVouchers = [...vouchers];
      
      let grantBusiness = false;
      let expireTimestamp: any;
      const now = admin.firestore.Timestamp.now();

      if (isAlreadyBusiness) {
        expireTimestamp = registerData?.expire ?? admin.firestore.Timestamp.fromMillis(now.toMillis() + (365 * 24 * 60 * 60 * 1000));
        if (!isInviteFlow) {
          const vIndex = vouchers.findIndex((v: any) => v && v.id === cleanVoucher);
          if (vIndex === -1) {
            throw new Error("EXHAUSTED: Il voucher fornito non è valido o non appartiene a questo team");
          }
        }
      } else {
        let voucherIndex = -1;
        if (isInviteFlow) {
          voucherIndex = vouchers.findIndex((v: any) => v && v.used === false);
        } else {
          voucherIndex = vouchers.findIndex((v: any) => v && v.id === cleanVoucher && v.used === false); 
        }

        if (voucherIndex === -1) {
          if (isInviteFlow) {
            throw new Error("EXHAUSTED: Nessun posto disponibile nel team");
          } else {
            throw new Error("EXHAUSTED: Il voucher fornito è già stato utilizzato o non è valido");
          }
        }

        const usedVoucher = vouchers[voucherIndex];
        const durationDays = typeof usedVoucher.duration === "number" ? usedVoucher.duration : 365;

        updatedVouchers[voucherIndex] = {
          ...usedVoucher,
          used: true,
          assignedTo: targetUid,
          assignedAt: now
        };
        
        grantBusiness = true;
        expireTimestamp = admin.firestore.Timestamp.fromMillis(now.toMillis() + (durationDays * 24 * 60 * 60 * 1000));
      }

      // Scritture atomiche nel batch della transazione
      tx.update(teamRef, {
        vouchers: updatedVouchers,
        member_ids: admin.firestore.FieldValue.arrayUnion(targetUid) 
      });

      tx.set(teamRef.collection("members").doc(targetUid), {
        role: "editor",
        date_start: now,
        expire: expireTimestamp,
        email: targetEmail
      });

      const expireSec = Math.floor(expireTimestamp.toMillis() / 1000);
      
      tx.set(db.collection("users").doc(targetUid), { 
        status: "business",
        assignedTeamId: teamId 
      }, { merge: true });
      
      tx.set(registerRef, { 
        planId: "business",
        status: "active",
        provider: "team_invite",
        assignedTeamId: teamId,
        start: now,
        expire: expireTimestamp,
        expireSec,
        update: now
      }, { merge: true });

      tx.set(newTeamActivityRef(teamId), buildTeamActivity({
        teamId,
        action: isInviteFlow ? "member_added" : "member_joined",
        actorUid: callerUid,
        targetUid,
        targetEmail,
        details: { seatConsumed: grantBusiness },
      }));

      const teamNameStr = typeof teamData.name === "string" ? teamData.name : "Workspace";

      return { 
        success: true, 
        targetUid, 
        targetEmail,
        teamName: teamNameStr,
        voucherUsed: grantBusiness 
      } as AssignTeamSeatResponse;
    });

    // 5. Effetti collaterali fuori transazione (Email di benvenuto team)
    if (out && out.targetEmail) {
      void enqueueWelcomeTeamEmail({ 
        email: out.targetEmail, 
        teamName: out.teamName 
      }).catch(mailErr => {
        logSafeError("TEAM_WELCOME_EMAIL_FAILED", mailErr);
      });
    }

    // 6. Risposta al Client
    res.status(200).json(out);
  });
}

export async function executeRemoveTeamMember(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (requesterUid): Promise<void> => {
    if (!(await validateTeamUser(requesterUid, res))) return;

    // 2. Sanitizzazione e Type-Safety Input
    const body = (req.body ?? {}) as RemoveTeamMemberRequestBody;
    
    const teamIdRaw = typeof body.teamId === "string" ? body.teamId : "";
    const uidDeleteRaw = typeof body.uidDelete === "string" ? body.uidDelete : "";
    const revokeDocumentAccess = typeof body.revokeDocumentAccess === "boolean" ? body.revokeDocumentAccess : false;

    const teamId = teamIdRaw.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100);
    const uidDelete = uidDeleteRaw.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100);

    if (!teamId || !uidDelete) {
      res.status(400).json({ error: "Bad Request: Missing or invalid 'teamId' or 'uidDelete'" });
      return;
    }

    // 3. Verifica Team e Permessi
    const teamRef = db.collection("teams").doc(teamId);
    const teamSnap = await teamRef.get();
    if (!teamSnap.exists) {
      res.status(404).json({ error: "Not Found: Team non trovato" });
      return;
    }

    const teamData = teamSnap.data() as Record<string, any>;
    const owners = Array.isArray(teamData.owners) ? teamData.owners : [];

    const isOwner = owners.includes(requesterUid); 
    const isSelfLeave = requesterUid === uidDelete;

    if (!isOwner && !isSelfLeave) {
      res.status(403).json({ error: "Forbidden: You don't have permission to remove this member" });
      return;
    }

    // Blocco di sicurezza fondamentale contro l'orphaning dei workspace
    if (isSelfLeave && owners.includes(uidDelete) && owners.length <= 1) {
      res.status(400).json({ error: "Bad Request: You cannot leave the workspace because you are the only owner left." });
      return;
    }

    // 4. Recupero dati membro (Email)
    const teamMemberRef = teamRef.collection("members").doc(uidDelete);
    const memberSnap = await teamMemberRef.get();
    const targetEmail = memberSnap.exists && typeof memberSnap.data()?.email === "string" 
      ? memberSnap.data()!.email 
      : undefined;

    // 5. Gestione accesso documenti
    if (revokeDocumentAccess === true) {
      const targetOwnerUid = isSelfLeave ? owners.find((id: string) => id !== uidDelete) : requesterUid;
      if (targetOwnerUid) {
        await updateUserDocuments(uidDelete, targetOwnerUid);
      }
    }
    await removeUserVisibilityFromDocuments(uidDelete);

    // 6. Commit del batch di cancellazione / aggiornamento
    const batch = db.batch();
    
    const userRef = db.collection("users").doc(uidDelete);
    batch.update(userRef, { 
      assignedTeamId: FieldValue.delete() 
    });
    
    const regRef = db.collection("register").doc(uidDelete);
    batch.update(regRef, { 
      assignedTeamId: FieldValue.delete(),
      provider: FieldValue.delete()
    });

    batch.update(teamRef, {
      member_ids: FieldValue.arrayRemove(uidDelete),
      owners: FieldValue.arrayRemove(uidDelete),
      co_owners: FieldValue.arrayRemove(uidDelete)
    });
    
    batch.delete(teamMemberRef);

    batch.set(newTeamActivityRef(teamId), buildTeamActivity({
      teamId,
      action: isSelfLeave ? "member_left" : "member_removed",
      actorUid: requesterUid,
      targetUid: uidDelete,
      targetEmail,
      details: { documentsTransferred: revokeDocumentAccess },
    }));

    await batch.commit();

    // 7. Effetti collaterali (Invio email di rimozione se non è auto-uscita)
    if (targetEmail && !isSelfLeave) {
      const teamNameStr = typeof teamData.name === "string" ? teamData.name : "Workspace";
      void enqueueRemoveTeamEmail({ 
        email: targetEmail, 
        teamName: teamNameStr 
      }).catch(mailErr => {
        logSafeError("TEAM_MEMBER_REMOVAL_EMAIL_FAILED", mailErr);
      });
    }

    // 8. Risposta al Client
    const responsePayload: RemoveTeamMemberResponse = { 
      success: true, 
      message: "Team member removed successfully" 
    };

    res.status(200).json(responsePayload);
  });
}
const TEAM_MEMBER_ROLES: readonly TeamMemberRole[] = ["owner", "co-owner", "editor", "viewer"];

function isTeamMemberRole(value: unknown): value is TeamMemberRole {
  return typeof value === "string" && (TEAM_MEMBER_ROLES as readonly string[]).includes(value);
}

/**
 * Cambio di ruolo di un membro. Solo un owner può farlo (promuovere a owner è un'escalation
 * di privilegi) e mai su sé stesso, quindi resta sempre almeno un owner.
 * Il ruolo nel documento members e gli array owners/co_owners del team, che sono quelli
 * usati per i permessi, vengono aggiornati insieme nella stessa transazione.
 */
export async function executeChangeTeamMemberRole(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (callerUid): Promise<void> => {
    if (!(await validateTeamUser(callerUid, res))) return;

    const body = (req.body ?? {}) as ChangeTeamMemberRoleRequestBody;
    const teamId = typeof body.teamId === "string"
      ? body.teamId.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100)
      : "";
    const targetUid = typeof body.targetUid === "string"
      ? body.targetUid.trim().replace(/[^a-zA-Z0-9_-]/g, "").substring(0, 100)
      : "";
    const role = body.role;

    if (!teamId || !targetUid || !isTeamMemberRole(role)) {
      res.status(400).json({ error: "Bad Request: 'teamId', 'targetUid' e 'role' (owner|co-owner|editor|viewer) sono obbligatori" });
      return;
    }
    if (targetUid === callerUid) {
      res.status(400).json({ error: "Bad Request: Non puoi cambiare il tuo stesso ruolo" });
      return;
    }

    const teamRef = db.collection("teams").doc(teamId);
    const memberRef = teamRef.collection("members").doc(targetUid);

    const outcome = await db.runTransaction(async (tx) => {
      const [teamSnap, memberSnap] = await Promise.all([tx.get(teamRef), tx.get(memberRef)]);
      if (!teamSnap.exists) return { status: "not_found" as const };

      const teamData = teamSnap.data() as Record<string, any>;
      const owners: string[] = Array.isArray(teamData.owners) ? teamData.owners : [];
      const coOwners: string[] = Array.isArray(teamData.co_owners) ? teamData.co_owners : [];
      const memberIds: string[] = Array.isArray(teamData.member_ids) ? teamData.member_ids : [];

      if (!owners.includes(callerUid)) return { status: "forbidden" as const };
      if (!memberSnap.exists || !memberIds.includes(targetUid)) return { status: "not_member" as const };

      const memberData = memberSnap.data() as Record<string, any>;
      const previousRole = isTeamMemberRole(memberData.role) ? memberData.role : "editor";
      const arraysInSync =
        owners.includes(targetUid) === (role === "owner") &&
        coOwners.includes(targetUid) === (role === "co-owner");

      if (previousRole === role && arraysInSync) return { status: "unchanged" as const };

      tx.update(memberRef, { role });
      tx.update(teamRef, {
        owners: role === "owner" ? FieldValue.arrayUnion(targetUid) : FieldValue.arrayRemove(targetUid),
        co_owners: role === "co-owner" ? FieldValue.arrayUnion(targetUid) : FieldValue.arrayRemove(targetUid),
      });
      tx.set(newTeamActivityRef(teamId), buildTeamActivity({
        teamId,
        action: "role_changed",
        actorUid: callerUid,
        targetUid,
        targetEmail: typeof memberData.email === "string" ? memberData.email : undefined,
        details: { from: previousRole, to: role },
      }));
      return { status: "updated" as const };
    });

    if (outcome.status === "not_found") {
      res.status(404).json({ error: "Not Found: Team non trovato" });
      return;
    }
    if (outcome.status === "forbidden") {
      res.status(403).json({ error: "Forbidden: Solo i proprietari possono cambiare i ruoli" });
      return;
    }
    if (outcome.status === "not_member") {
      res.status(404).json({ error: "Not Found: L'utente non fa parte del Workspace" });
      return;
    }

    const responsePayload: ChangeTeamMemberRoleResponse = {
      success: true,
      changed: outcome.status === "updated",
      role,
    };
    res.status(200).json(responsePayload);
  });
}
