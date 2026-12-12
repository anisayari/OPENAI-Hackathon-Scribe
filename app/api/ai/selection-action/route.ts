import { provider } from '../../../../lib/advanced-agents/openai-client';
import { failure, json, readJson } from '../../../../lib/project-api';
import { isProject } from '../../../../lib/project-stream';

function getSystemPrompt(action: string): string {
  switch (action) {
    case 'rewrite':
      return 'You are an expert writer. Rewrite the following text to improve its clarity, style, and flow. Return only the rewritten text, without any preamble.';
    case 'expand':
      return 'You are a creative writer. Expand upon the following text, adding more detail, examples, and depth. Return only the expanded text, without any preamble.';
    case 'summarize':
      return 'You are a concise writer. Summarize the following text, capturing the main points succinctly. Return only the summarized text, without any preamble.';
    case 'explain':
        return 'You are a knowledgeable teacher. Explain the following concept or text in simple terms. Return only the explanation, without any preamble.';
    case 'translate':
        return 'You are a multilingual translator. Translate the following text. The user might specify a language. If not, assume a common target language or ask for clarification (though for this API, just translate to English if unsure). Return only the translated text, without any preamble.';
    default:
      return 'You are a helpful writing assistant. Process the following text as requested.';
  }
}

export async function POST(request: Request) {
  let value: unknown;
  try {
    value = await readJson(request, 100000);
  } catch (error) {
    return failure(error);
  }
  if (!isProject(value)) return json({ error: 'Invalid selection.' }, 400);
  const { text, action } = value;
  if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
      typeof action !== 'string' || !['expand', 'rewrite', 'summarize', 'explain', 'translate'].includes(action)) {
    return json({ error: 'Choose an action and select up to 16,000 characters.' }, 400);
  }
  if (request.signal.aborted) return new Response(null, { status: 499 });
  if (!process.env.OPENAI_API_KEY) return json({ error: 'The writing assistant is unavailable.' }, 503);
  try {
    const response = await provider().chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: getSystemPrompt(action) },
        { role: 'user', content: text },
      ],
      temperature: 0.7,
      max_tokens: 1024,
    }, { signal: request.signal, timeout: 45000, maxRetries: 0 });
    const answer = response.choices[0];
    const newText = answer?.message.content?.trim();
    if (answer?.finish_reason === 'length') {
      return json({ error: 'The response was incomplete. Select a shorter passage and retry.' }, 502);
    }
    if (!newText) return json({ error: 'The writing assistant returned no text.' }, 502);
    return json({ newText });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return json({ error: 'The writing assistant could not complete the request.' }, 502);
  }
}
