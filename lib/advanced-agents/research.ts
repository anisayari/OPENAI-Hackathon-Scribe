/* lib/advanced-agents/research.ts
   ---------------------------------------------------------------
   Consolidated research helper:
   – (optional) uploads user files & builds a vector store
   – runs a ResearchAgent with web_search + file_search
   – returns { summary, citations[] } in JSON
----------------------------------------------------------------*/

import {
  Agent, type Tool,
  run,
  webSearchTool,
  fileSearchTool,
} from '@openai/agents';
import { provider } from './openai-client';
import { sendAgentEvent } from '../agent-events';

/* ---------- vector-store helper -------------------------------------- */

export async function prepareVectorStoreForFiles(files: File[]): Promise<string> {
  if (!files.length) throw new Error('No upload files given');

  const openai = provider();
  const uploaded = await Promise.all(
    files.map((f) => openai.files.create({ file: f, purpose: 'assistants' }))
  );
  const fileIds = uploaded.map((f) => f.id);

  // 2️⃣  Create & index into a new vector store

  const store = await openai.vectorStores.create({
    name: `Hackathon-VS ${Date.now()}`,
    file_ids: fileIds,
  });

  /* 🟡 NEW — poll until ready (max 30 s) */
  for (let i = 0; i < 30; i++) {

    const status = (await openai.vectorStores.retrieve(store.id)).status;
    if (status === 'completed') return store.id;
    if (status === 'expired') throw new Error('Vector-store indexing failed');
    await new Promise((r) => setTimeout(r, 1_000));  // wait 1 s
  }
  throw new Error('Vector store still indexing after 30 s');
}

/* ----------  B.  CONSOLIDATED RESEARCH AGENT  ---------------- */

export interface ResearchResult {
  webSummary: string | null;
  fileSummary: string | null;
  citations: { title: string; url: string }[];
}

export async function performResearch(
  topic: string,
  angle: string,
  vectorStoreId: string | null = null,
  sessionId?: string,
  mcpServer?: string,
): Promise<ResearchResult> {
  const tools: Tool[] = [];

  /* Use env flags to isolate problems */
  const useWebTool = process.env.USE_WEB_TOOL !== 'false';
  if (useWebTool) {
    tools.push(webSearchTool());
  }
  
  const useFileTool = vectorStoreId && process.env.USE_FILE_TOOL !== 'false';
  if (useFileTool) {
    tools.push(fileSearchTool([vectorStoreId], { maxNumResults: 5 }));
  }
  
  if (mcpServer === 'youtube' && sessionId) {
    // This path previously returned canned claims and citations for a different topic.
    // Avoid starting an additional paid web search when YouTube is unavailable.
    sendAgentEvent(sessionId, 'thought', {
      agentName: 'Advanced Research Agent', timestamp: Date.now(), type: 'observation',
      thought: 'No verified sources available for this search. Check facts before publishing.',
    });
    return { webSummary: null, fileSummary: null, citations: [] };
  }

  const agent = new Agent({
    name: 'ResearchAgent',
    instructions: `
      You are a research assistant that MUST use tools to gather information. 
      
      CRITICAL: You are REQUIRED to use the web_search tool multiple times. This is MANDATORY.
      
      YOUR TASK:
      1. Use web_search tool at least 3-5 times with different queries
      2. If YouTube tools are available:
         - Use search_youtube_videos to find existing videos on the topic
         - Use analyze_video_landscape to see how others approach this topic
         - Use extract_youtube_seo to find successful keywords
      3. Collect ALL URLs and titles from search results
      4. Synthesize findings into a comprehensive summary
      5. Return JSON with all citations
      
      STRICT REQUIREMENTS:
      - NEVER generate content without using tools first
      - ALWAYS include citations from your searches
      - MUST perform multiple searches, not just one
      
      After using tools, return ONLY this JSON format:
      {
        "webSummary": "Comprehensive summary from ALL searches",
        "fileSummary": null,
        "citations": [{"title": "...", "url": "..."}, ...]
      }`,
    tools,
  });

  const prompt = `MANDATORY TASK: Research the topic: ${topic}

You MUST follow these steps IN ORDER:

WEB SEARCHES (REQUIRED):
1. Use web_search with query: "${topic}"
2. Use web_search with query: "${topic} latest news 2024 2025"  
3. Use web_search with query: "${topic} technology applications"
4. Use web_search with query: "${topic} benefits challenges problems"
5. Use web_search with query: "${topic} future trends innovations"

YOUTUBE SEARCHES (if tools available):
6. Use search_youtube_videos to find existing videos about "${topic}"
7. Use analyze_video_landscape to understand how others cover "${topic}"
8. Use extract_youtube_seo for keywords related to "${topic}"

DO NOT skip any searches. DO NOT generate content without searching first.

After completing ALL searches, compile findings and return the JSON with:
- webSummary: Comprehensive synthesis of ALL search results (web + YouTube insights)
- citations: ALL sources found (URLs and titles from both web and YouTube)`;
  const result = await run(agent, prompt);
  if (!result.finalOutput) throw new Error('Research returned no result.');
  const report: ResearchResult = JSON.parse(result.finalOutput);
  if (!report || !Array.isArray(report.citations)) throw new Error('Invalid research response.');
  return {
    webSummary: typeof report.webSummary === 'string' ? report.webSummary : null,
    fileSummary: typeof report.fileSummary === 'string' ? report.fileSummary : null,
    citations: report.citations.filter(source => typeof source?.title === 'string' &&
      typeof source.url === 'string' && /^https?:\/\//i.test(source.url)),
  };
}
