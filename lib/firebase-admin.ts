import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

// No network connections or private key parsing during module evaluation.
export function database() {
  const app = getApps().find(app => app.name === 'scribe') ?? initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    }),
  }, 'scribe');
  return getFirestore(app);
}

export async function insertScript(fields: Record<string, unknown>) {
  const now = FieldValue.serverTimestamp();
  return database().collection('scripts').add({ ...fields, createdAt: now, updatedAt: now });
}
