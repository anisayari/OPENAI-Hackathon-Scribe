import { FieldValue } from 'firebase-admin/firestore';
import { database } from '../../../../lib/firebase-admin';
import { failure, fields, json, readJson, scriptId, serialize } from '../../../../lib/project-api';

type Context = { params: Promise<{ id: string }> };
async function identifier({ params }: Context) {
  return scriptId.parse((await params).id);
}

export async function GET(_request: Request, context: Context) {
  try {
    const id = await identifier(context);
    const doc = await database().collection('scripts').doc(id).get();
    const data = doc.data();
    return data ? json(serialize(id, data)) : json({ error: 'Script missing.' }, 404);
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request, context: Context) {
  try {
    const id = await identifier(context);
    const patch = fields.parse(await readJson(request));
    // update() fails on deleted documents. An old autosave must never recreate one.
    await database().collection('scripts').doc(id).update({ ...patch, updatedAt: FieldValue.serverTimestamp() });
    return json({ success: true, id });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(_request: Request, context: Context) {
  try {
    const id = await identifier(context);
    await database().collection('scripts').doc(id).delete();
    return json({ success: true });
  } catch (error) {
    return failure(error);
  }
}
