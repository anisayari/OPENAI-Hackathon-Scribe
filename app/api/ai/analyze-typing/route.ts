import { NextResponse } from 'next/server';
import { provider } from '@/lib/advanced-agents/openai-client';


export async function POST(request: Request) {
  try {
    const { text } = await request.json();

    if (typeof text !== 'string' || text.length < 10 || text.length > 200) {
      return NextResponse.json({ suggestions: [] });
    }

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
    });

    const suggestions = JSON.parse(response.choices[0].message.content || '{"suggestions": []}');
    
    return NextResponse.json(suggestions);
  } catch {
    return NextResponse.json({ suggestions: [] });
  }
}