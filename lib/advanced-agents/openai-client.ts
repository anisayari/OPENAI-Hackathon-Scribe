import OpenAI from 'openai';

let client: OpenAI | undefined;

export function provider() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('The model service is not configured.');
  return client ??= new OpenAI({ apiKey });
}
