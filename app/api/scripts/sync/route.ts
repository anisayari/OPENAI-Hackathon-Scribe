import { FieldValue } from 'firebase-admin/firestore';
import { database } from '../../../../lib/firebase-admin';
import { failure, json, operations, parseBatch, readJson } from '../../../../lib/project-api';

export async function POST(request: Request) {
  try {
    const body = operations.parse(await readJson(request, 4_000_000));
    const updatedAt = FieldValue.serverTimestamp();
    if (body.operation === 'sync_session') {
      const { sessionId, agentData, progress } = body;
      if (Buffer.byteLength(JSON.stringify(agentData)) > 850000) return json({ error: 'Session too large.' }, 413);
      await database().collection('sessions').doc(sessionId).set({ agentData, progress, updatedAt }, { merge: true });
      return json({ success: true });
    }
    const updates = parseBatch(body.scripts);
    const db = database();
    const batch = db.batch();
    for (const { id, patch } of updates) {
      batch.update(db.collection('scripts').doc(id), { ...patch, updatedAt });
    }
    await batch.commit();
    return json({ success: true, updated: updates.length });
  } catch (error) {
    return failure(error);
  }
}
