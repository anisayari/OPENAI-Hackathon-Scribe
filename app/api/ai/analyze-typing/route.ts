import { NextResponse } from 'next/server';
import { provider } from '../../../../lib/advanced-agents/openai-client';

export async function POST(request: Request) {
  const input = await request.json().catch(() => null);
  const text = input?.text;
  if (typeof text !== 'string' || text.length < 10 || text.length > 200 || request.signal.aborted) {
    return NextResponse.json({ suggestions: [] });
  }

  try {
    const response = await provider().chat.completions.create({
      model: 'gpt-4-turbo-preview',
      messages: [
        {
          role: 'system',
          content: `You are a helpful writing assistant. Analyze the given text and provide up to 3 suggestions. Focus on:
1. Grammar and spelling corrections
2. Style improvements
3. Content ideas or continuations
4. Clarity enhancements

Return suggestions in JSON format:
{
  "suggestions": [
    {
      "type": "grammar" | "style" | "idea" | "continuation",
      "text": "The suggestion text",
      "reason": "Brief explanation (optional)"
    }
  ]
}`
        },
        {
          role: 'user',
          content: `Analyze this text and provide suggestions: "${text}"`
        }
      ],
      temperature: 0.7,
      max_tokens: 500,
      response_format: { type: 'json_object' }
    }, { signal: request.signal });

    const content = response.choices[0]?.message.content;
    const suggestions = content && JSON.parse(content)?.suggestions;
    if (!Array.isArray(suggestions)) throw new Error();
    return NextResponse.json({ suggestions });
  } catch {
    return NextResponse.json({ error: 'Writing suggestions are unavailable.' }, { status: 503 });
  }
}
