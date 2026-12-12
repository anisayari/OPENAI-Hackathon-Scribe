import { NextResponse } from 'next/server';
import { authorize } from './lib/workspace';

export function middleware(request: Request) {
  const denied = authorize(request, {
    development: process.env.NODE_ENV === 'development',
    origin: process.env.SCRIBE_ORIGIN,
    password: process.env.SCRIBE_PASSWORD,
  });
  if (denied) return denied;
  const path = new URL(request.url).pathname;
  if (['/api/test-firebase', '/api/create-test-script', '/test-firebase-connection'].includes(path) &&
      process.env.NODE_ENV !== 'development') return new Response(null, { status: 404 });
  const result = NextResponse.next();
  result.headers.set('Referrer-Policy', 'no-referrer');
  result.headers.set('X-Frame-Options', 'DENY');
  result.headers.set('Cache-Control', 'private, no-store');
  return result;
}

export const config = {
  runtime: 'nodejs',
  matcher: ['/((?!_next/static/|_next/image|favicon.ico).*)'],
};
