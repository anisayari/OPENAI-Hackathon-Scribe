import { z } from 'zod';
import { failure, json, readJson } from '../../../../lib/project-api';

const message = <T extends string>(role: T) => z.object({
  role: z.literal(role), content: z.string().trim().min(1).max(24000),
});
const payload = z.object({
  model: z.literal('gpt-4o-mini-2024-07-18').default('gpt-4o-mini-2024-07-18'),
  training_data: z.array(z.object({
    messages: z.tuple([message('system'), message('user'), message('assistant')]),
  })).min(10).max(2000),
});

export async function POST(request: Request) {
  let data;
  try {
    data = payload.safeParse(await readJson(request, 3_000_000));
  } catch (error) {
    return failure(error);
  }
  if (!data.success) return json({ error: 'Use 10–2,000 complete examples of up to 24,000 characters per message.' }, 400);
  const { training_data, model } = data.data;
  const unique = new Set(training_data.map(({ messages }) => JSON.stringify(messages.slice(1))));
  if (unique.size !== training_data.length) return json({ error: 'Remove repeated training examples.' }, 400);
  if (!process.env.OPENAI_API_KEY) return json({ error: 'Training is unavailable.' }, 503);
  const headers = { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY };
  const upload = new FormData();
  const lines = training_data.map(sample => JSON.stringify(sample)).join('\n');
  upload.set('purpose', 'fine-tune');
  upload.set('file', new File([lines], 'scribe.jsonl', { type: 'application/jsonl' }));
  try {
    const uploaded = await fetch('https://api.openai.com/v1/files', {
      method: 'POST', headers, body: upload, signal: AbortSignal.timeout(60000),
    });
    if (!uploaded.ok) return json({ error: 'The service rejected this file.' }, 502);
    const training_file = (await uploaded.json()).id;
    if (typeof training_file !== 'string' || !training_file) throw new Error();
    const result = await fetch('https://api.openai.com/v1/fine_tuning/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ model, training_file, suffix: 'scribe-style' }),
    });
    if (!result.ok) throw new Error();
    const job = await result.json();
    if (!job.id) throw new Error();
    return json({ id: job.id, model: job.model, status: job.status, created_at: job.created_at });
  } catch {
    return json({ error: 'Submission could not be confirmed. Check provider jobs and uploaded files before retrying.' }, 502);
  }
}
