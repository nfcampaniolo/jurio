import * as admin from "firebase-admin";
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, Firestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";

// Variabile per memorizzare l'istanza ed evitare di riconfigurare settings()
let db: Firestore;

const DEFAULT_APP_NAME = "[DEFAULT]";

/**
 * Inizializza l'app di default se manca.
 * Non basta `getApps().length`: nei trigger Firestore firebase-functions crea un'app
 * con nome (`__FIREBASE_FUNCTIONS_SDK__`) per decodificare l'evento, e senza questo
 * controllo `getFirestore()` fallisce con "The default Firebase app does not exist".
 */
function ensureDefaultApp(): void {
  if (!getApps().some((app) => app.name === DEFAULT_APP_NAME)) {
    initializeApp();
  }
}

export function getDb(): Firestore {
  // 1. Inizializza l'app di default se necessario
  ensureDefaultApp();
  // 2. Inizializza Firestore e applica le impostazioni solo la prima volta
  if (!db) {
    db = getFirestore();
    db.settings({ 
      ignoreUndefinedProperties: true
    });
  }
  return db;
}

export function getAdminAuth() {
  ensureDefaultApp();
  return getAuth();
}

export function getAdminStorage() {
  ensureDefaultApp();
  return getStorage();
}

export function getAdmin() {
  return admin;
}

export function sanitize<T>(obj: T): T {
  if (obj === undefined) return null as T;

  if (obj === null || typeof obj !== "object") {
    return obj;
  }
  if (
    obj instanceof Date ||
    obj instanceof admin.firestore.Timestamp ||
    obj instanceof admin.firestore.FieldValue
  ) {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => sanitize(item)) as unknown as T;
  }
  return Object.fromEntries(
    Object.entries(obj as Record<string, unknown>)
      .filter((entry) => entry[1] !== undefined)
      .map(([k, v]) => [k, sanitize(v)])
  ) as T;
}
