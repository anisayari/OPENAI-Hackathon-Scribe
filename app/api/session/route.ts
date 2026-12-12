import { NextResponse } from 'next/server';

export async function POST() {
  if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: 'Session unavailable.' }, { status: 503 });
  try {
    const response = await fetch('https://api.openai.com/v1/realtime/sessions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-realtime-preview-2025-06-03',
        voice: 'verse',
      }),
    });

    const data = await response.json();
    if (!response.ok || !data.client_secret?.value) throw new Error();
    return NextResponse.json({ client_secret: data.client_secret }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Failed to create session:', error);
    return NextResponse.json(
      { error: 'Failed to create session' },
      { status: 500 }
    );
  }
}