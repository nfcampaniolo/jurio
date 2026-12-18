import { FirebaseError } from "firebase/app";
import { getStorageClient } from "@/infrastructure/storageClient";

export async function uploadAvatar(file: File, uid: string): Promise<string> {
  const storage = await getStorageClient();
  const { ref, uploadBytes, getDownloadURL } = await import("firebase/storage");

  const avatarRef = ref(storage, `users/${uid}/image.jpeg`);
  await uploadBytes(avatarRef, file);
  return getDownloadURL(avatarRef);
}

/**
 * Limiti dei file dell'utente, uguali a quelli di storage.rules (users/{uid}/documents): si
 * controllano prima dell'analisi, così un file rifiutato non consuma l'AI e non lascia un
 * documento senza file.
 */
export const USER_FILE_MAX_BYTES = 100 * 1024 * 1024;
export const USER_MEDIA_MAX_BYTES = 500 * 1024 * 1024;

const USER_FILE_TYPES = [
  /^application\/(pdf|msword|rtf|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\..+|octet-stream)$/,
  /^message\/rfc822$/,
  /^text\/(plain|markdown|csv|rtf)$/,
  /^image\/(png|jpeg|webp|gif|heic|heif|tiff|bmp)$/,
  /^(audio|video)\/.+$/,
];

/** Il motivo per cui Storage rifiuterebbe il file, o null se va bene. */
export function userFileUploadProblem(file: File): string | null {
  // Senza tipo, l'SDK carica il file come application/octet-stream.
  const contentType = file.type || "application/octet-stream";
  if (!USER_FILE_TYPES.some((pattern) => pattern.test(contentType))) {
    return `Il formato del file "${file.name}" non è supportato.`;
  }
  if (file.size === 0) {
    return `Il file "${file.name}" è vuoto.`;
  }
  const isMedia = /^(audio|video)\//.test(contentType);
  const maxBytes = isMedia ? USER_MEDIA_MAX_BYTES : USER_FILE_MAX_BYTES;
  if (file.size >= maxBytes) {
    return `Il file "${file.name}" è troppo grande: il limite è di 100 MB, 500 MB per audio e video.`;
  }
  return null;
}

/** Immagine del profilo: solo foto, fino a 10 MB (storage.rules, users/{uid}/image.jpeg). */
export const AVATAR_MAX_BYTES = 10 * 1024 * 1024;

export function avatarUploadProblem(file: File): string | null {
  if (!/^image\/(png|jpeg|webp|gif|heic|heif|tiff|bmp)$/.test(file.type)) {
    return "Scegli una foto in formato JPEG, PNG, WebP, GIF o HEIC.";
  }
  if (file.size >= AVATAR_MAX_BYTES) {
    return "La foto è troppo grande: il limite è di 10 MB.";
  }
  return null;
}

export async function loadSentence(
  file: File,
  uid: string,
  collectionName: string
): Promise<string> {
  const storage = await getStorageClient();
  const { ref, uploadBytes, getDownloadURL } = await import("firebase/storage");

  const pdfRef = ref(storage, `${collectionName}/${uid}.pdf`);
  await uploadBytes(pdfRef, file);
  return getDownloadURL(pdfRef);
}

export async function getDocumentStorage(
  id: string,
  collectionName: string
): Promise<string | null> {
  const storage = await getStorageClient();
  const { ref, getDownloadURL } = await import("firebase/storage");
  const pdfRef = ref(storage, `${collectionName}/${id}.pdf`);
  try {
    return await getDownloadURL(pdfRef);
  } catch (e: unknown) {
    if (e instanceof FirebaseError && e.code === "storage/object-not-found") {
      return null; // file non esiste
    }
    throw e; // altri errori vanno propagati
  }
}

export async function deleteDocumentStorage(
  id: string,
  collectionName: string
): Promise<void> {
  const storage = await getStorageClient();
  const { ref, deleteObject } = await import("firebase/storage");

  const pdfRef = ref(storage, `${collectionName}/${id}.pdf`);
  try {
    await deleteObject(pdfRef);
  } catch (e: unknown) {
    if (e instanceof FirebaseError) {
      if (e.code === "storage/object-not-found") return;
      throw new Error(e.message);
    }
    throw new Error("Errore sconosciuto durante l'eliminazione del file");
  }
}

export async function getAvatar(uid: string): Promise<string> {
  const DEFAULT_AVATAR = "https://jurio-it.web.app/image.png";
  try {
    const storage = await getStorageClient();
    const { ref, getDownloadURL } = await import("firebase/storage");
    const avatarRef = ref(storage, `users/${uid}/image_1080x1080.jpeg`);
    
    return await getDownloadURL(avatarRef);
  } catch (error) {
    console.error(`Errore nel recupero dell'avatar per l'utente ${uid}:`, error);
    // 3. Fallback finale: Immagine di default
    return DEFAULT_AVATAR;
  }
}