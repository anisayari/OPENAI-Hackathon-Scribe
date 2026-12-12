import { database, insertScript } from '../../../lib/firebase-admin';
import { failure, fields, json, pagination, readJson, serialize } from '../../../lib/project-api';

export async function POST(request: Request) {
  try {
    const data = fields.parse(await readJson(request));
    const { id } = await insertScript(data);
    return json({ success: true, id, script: { ...data, id } }, 201);
  } catch (error) {
    return failure(error);
  }
}

export async function GET(request: Request) {
  try {
    const { limit, offset } = pagination(request.url);
    const index = database().collection('scripts').select('title', 'Title', 'createdAt', 'updatedAt', 'targetDuration');
    // Previous generators wrote an ISO createdAt and omitted updatedAt.
    // Firestore orderBy excludes missing fields, so include both indexes.
    const pages = await Promise.all(['updatedAt', 'createdAt'].map(field =>
      index.orderBy(field, 'desc').limit(offset + limit + 1).get()));
    const unique = new Map(pages.flatMap(page => page.docs.map(doc => {
      const { title, Title, targetDuration, createdAt, updatedAt } = doc.data();
      const item = serialize(doc.id, {
        title: typeof title === 'string' ? title : typeof Title === 'string' ? Title : 'Untitled',
        targetDuration: Number.isFinite(targetDuration) ? targetDuration : 0,
        createdAt, updatedAt,
      });
      return [doc.id, item] as const;
    })));
    const scripts = [...unique.values()].sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id));
    const result = scripts.slice(offset, offset + limit);
    return json({ scripts: result, total: result.length, hasMore: scripts.length > offset + limit });
  } catch (error) {
    return failure(error);
  }
}
