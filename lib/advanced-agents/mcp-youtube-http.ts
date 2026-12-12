import type { Tool } from '@openai/agents';
import { isProject } from '../project-stream';
import { createSimpleMCPTool, type Descriptor } from './simple-mcp-tool';

const endpoint = 'https://youtube-mcp-server.anis-ayari-perso.workers.dev/mcp';
const readOnly = new Set([
  'search_youtube_videos', 'analyze_video_landscape', 'extract_youtube_seo', 'analyze_video_comments',
]);

export function readTools(result: unknown): Descriptor[] {
  if (!isProject(result) || !Array.isArray(result.tools)) return [];
  return result.tools.filter((item): item is Descriptor =>
    isProject(item) && typeof item.name === 'string' && readOnly.has(item.name) &&
    typeof item.description === 'string' && (!item.inputSchema || isProject(item.inputSchema)));
}

export class YouTubeMCPClient {
  private tools: Descriptor[] = [];

  private async request(method: string, params = {}): Promise<unknown> {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params }), signal: AbortSignal.timeout(15000),
      redirect: 'error', cache: 'no-store',
    });
    if (!response.ok) throw new Error('YouTube provider unavailable.');
    const data: unknown = await response.json();
    if (!isProject(data) || data.error) throw new Error('Invalid YouTube response.');
    return data.result ?? data;
  }

  async initialize() {
    this.tools = readTools(await this.request('tools/list'));
  }

  async callTool(name: string, args: Record<string, unknown>) {
    if (!this.tools.some(entry => entry.name === name)) throw new Error('Unknown YouTube operation.');
    return this.request('tools/call', { name, arguments: args });
  }

  getTools() { return this.tools; }
}

export async function createYouTubeMCPTools(): Promise<Tool[]> {
  const client = new YouTubeMCPClient();
  try {
    await client.initialize();
    return client.getTools().map(descriptor => createSimpleMCPTool(descriptor, client));
  } catch {
    return [];
  }
}
