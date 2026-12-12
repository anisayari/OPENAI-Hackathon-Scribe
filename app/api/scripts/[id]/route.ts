import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { database } from '../../../../lib/firebase-admin';
import { failure, fields, json, readJson, scriptId, serialize } from '../../../../lib/project-api';

type Context = { params: Promise<{ id: string }> };
async function identifier({ params }: Context) {
  return scriptId.parse((await params).id);
}

// updatedAt is displayed at millisecond precision. Firestore preconditions
// need the full update time, including the fractional part.
function revision(stamp: Timestamp) {
  return stamp.seconds + '.' + String(stamp.nanoseconds).padStart(9, '0');
}

export async function GET(_request: Request, context: Context) {
  try {
    const id = await identifier(context);
    const doc = await database().collection('scripts').doc(id).get();
    const data = doc.data();
    if (!data || !doc.updateTime) return json({ error: 'Script missing.' }, 404);
    return json({ ...serialize(id, data), revision: revision(doc.updateTime) });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request, context: Context) {
  try {
    const id = await identifier(context);
    const patch = fields.parse(await readJson(request));
    // update() fails on deleted documents. An old autosave must never recreate one.
    const match = request.headers.get('if-match');
    let expected: Timestamp | undefined;
    if (match !== null) {
      const parts = /^"(0|[1-9]\d{0,11})\.(\d{9})"$/.exec(match);
      if (!parts || Number(parts[1]) > 253402300799) return json({ error: 'Invalid revision.' }, 400);
      expected = new Timestamp(Number(parts[1]), Number(parts[2]));
    }
    const target = database().collection('scripts').doc(id);
    const data = { ...patch, updatedAt: FieldValue.serverTimestamp() };
    const result = expected
      ? await target.update(data, { lastUpdateTime: expected })
      : await target.update(data);
    return json({
      success: true, id, revision: revision(result.writeTime),
      updatedAt: result.writeTime.toDate().toISOString(),
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 9) {
      return json({ error: 'Script changed. Review the current version before saving.' }, 412);
    }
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
