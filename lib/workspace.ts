import { createHash, timingSafeEqual } from 'node:crypto';

interface Workspace {
  origin?: string;
  password?: string;
  development: boolean;
}

// One shared Scribe workspace. Validate the public origin before any privileged
// read or write, independently of forwarded host headers.
export function authorize(request: Request, config: Workspace): Response | null {
  const localUrl = new URL(request.url);
  const host = request.headers.get('host') ?? localUrl.host;
  const localDev = config.development && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host);
  const origin = config.origin || (localDev ? localUrl.protocol + '//' + host : '');
  function block(status: number) {
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    if (status === 401) headers.set('WWW-Authenticate', 'Basic realm="Scribe workspace"');
    return Response.json({ error: status === 503 ? 'Workspace configuration required.' : 'Access denied.' },
      { status, headers });
  }
  let canonical: URL;
  try {
    canonical = new URL(origin);
  } catch {
    return block(503);
  }
  if (canonical.origin !== origin || (!localDev && canonical.protocol !== 'https:')) return block(503);
  if (canonical.host !== host) return block(403);
  const supplied = request.headers.get('origin');
  if (supplied !== origin && (supplied || !['HEAD', 'GET'].includes(request.method))) return block(403);
  if (localDev && !config.password) return null;
  if (!config.password || !/^[\x21-\x7e]{32,160}$/.test(config.password)) return block(503);
  const expected = 'Basic ' + Buffer.from('scribe:' + config.password).toString('base64');
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(expected), hash(request.headers.get('authorization') || '')) ? null : block(401);
}
