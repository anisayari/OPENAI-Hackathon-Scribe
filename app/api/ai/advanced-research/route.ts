import { NextRequest } from 'next/server';
import { performReasoningAndScaffolding } from '@/lib/advanced-agents/reasoning';
import type { AgentStreamEvent } from '@/lib/advanced-agents/types';
import { performResearch, prepareVectorStoreForFiles } from '@/lib/advanced-agents/research';

async function* runAgentProcess(requestBody: FormData): AsyncGenerator<string, void, unknown> {
  const topic = requestBody.get('topic') as string;
  const angle = requestBody.get('angle') as string;
  const exampleScriptText = requestBody.get('exampleScriptsText') as string | undefined;
  const files = requestBody.getAll('files') as File[];
  

  try {
    yield `data: ${JSON.stringify({ type: 'status', message: 'Starting research phase...' })}\n\n`;

    let vectorStoreId: string | null = null;
    if (files.length > 0 && files[0].size > 0) {
        yield `data: ${JSON.stringify({ type: 'status', message: 'File processing agent initiated. Uploading to vector store...' })}\n\n`;
        vectorStoreId = await prepareVectorStoreForFiles(files);
        yield `data: ${JSON.stringify({ type: 'status', message: `Vector store ${vectorStoreId} created. Starting consolidated research.` })}\n\n`;
    }

    const researchResult = await performResearch(topic, angle, vectorStoreId);
    
    // Stream intermediate research results back to the client
    if (researchResult.webSummary) {
        yield `data: ${JSON.stringify({ type: 'status', message: `## Web Research\n${researchResult.webSummary}` })}\n\n`;
    }
    if (researchResult.fileSummary) {
        yield `data: ${JSON.stringify({ type: 'status', message: `## File Research\n${researchResult.fileSummary}` })}\n\n`;
    }
     if (researchResult.citations && researchResult.citations.length > 0) {
        const citationText = researchResult.citations.map(c => `- [${c.title}](${c.url})`).join('\n');
        yield `data: ${JSON.stringify({ type: 'status', message: `### Citations\n${citationText}` })}\n\n`;
    }

    yield `data: ${JSON.stringify({ type: 'status', message: 'All research agents completed. Starting reasoning phase...' })}\n\n`;
    
    // --- Reasoning Phase ---
    const reasoningResult = await performReasoningAndScaffolding(
      topic, angle, researchResult, exampleScriptText
    );

    try {
      // The SDK now validates the output against the Zod schema internally.
      const validatedPlan = reasoningResult.finalOutput;

      if (!validatedPlan) {
        throw new Error("Reasoning agent returned an empty output.");
      }
      
      const finalOutput: AgentStreamEvent = {
        type: 'final_output',
        output: validatedPlan,
      };
      yield `data: ${JSON.stringify(finalOutput)}\n\n`;
    } catch {
      const errorEvent: AgentStreamEvent = { type: 'error', error: "The reasoning agent failed to produce valid JSON matching the schema." };
      yield `data: ${JSON.stringify(errorEvent)}\n\n`;
    }
     
    yield `data: ${JSON.stringify({ type: 'status', message: 'Process complete.' })}\n\n`;

  } catch {
    const errorEvent: AgentStreamEvent = { type: 'error', error: 'The research service is unavailable.' };
    yield `data: ${JSON.stringify(errorEvent)}\n\n`;
  }
}

export async function POST(req: NextRequest) {
  const requestBody = await req.formData();
  
  const iterator = runAgentProcess(requestBody);
  const stream = new ReadableStream({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(new TextEncoder().encode(value));
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}