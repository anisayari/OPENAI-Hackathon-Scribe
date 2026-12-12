import { database } from '@/lib/firebase-admin';

export async function GET() {
  if (process.env.NODE_ENV !== 'development') return new Response(null, { status: 404 });
  try {
    await database().collection('test').doc('test-doc').get();
    return Response.json({ success: true });
  } catch {
    return Response.json({ error: 'Connection failed.' }, { status: 503 });
  }
}
