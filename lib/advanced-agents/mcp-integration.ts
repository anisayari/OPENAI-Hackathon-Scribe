import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Tool } from '@openai/agents';
import { createSimpleMCPTool } from './simple-mcp-tool';
import { readTools } from './mcp-youtube-http';
import { isProject } from '../project-stream';

interface Request {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

// Use only an explicitly configured local server. Never download or execute
// a package from a registry automatically when opening a workspace.
class MCPServerStdio {
  private requests = new Map<number, Request>();
  private sequence = 0;

  constructor(private child: ChildProcessWithoutNullStreams) {
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      let result: unknown;
      try { result = JSON.parse(line); } catch { return; }
      if (!isProject(result) || typeof result.id !== 'number') return;
      const waiting = this.requests.get(result.id);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      this.requests.delete(result.id);
      if (result.error) waiting.reject(new Error('Tool request failed.'));
      else waiting.resolve(result.result);
    });
    child.stderr.resume();
    child.stdin.on('error', () => this.stop());
    child.once('error', () => this.stop());
    child.once('exit', () => this.stop());
  }

  async request(method: string, params: object) {
    if (!this.child.stdin.writable) throw new Error('Tool server closed.');
    const id = ++this.sequence;
    const message = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error('Tool request timed out.'));
      }, 15000);
      this.requests.set(id, { resolve, reject, timer });
      this.child.stdin.write(message);
    });
  }

  initialized() {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }

  callTool(name: string, args: Record<string, unknown>) {
    return this.request('tools/call', { name, arguments: args });
  }

  stop() {
    for (const waiting of this.requests.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error('Tool server closed.'));
    }
    this.requests.clear();
    if (!this.child.killed && this.child.exitCode === null) this.child.kill();
  }
}

export async function createYouTubeMCPTools(): Promise<Tool[]> {
  const command = process.env.YOUTUBE_MCP_COMMAND;
  if (!command) return [];
  const args = process.env.YOUTUBE_MCP_ARGS?.trim().split(/\s+/).filter(Boolean) || [];
  const child = spawn(command, args, {
    env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY },
  });
  const server = new MCPServerStdio(child);
  try {
    await server.request('initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'Scribe', version: '1' },
    });
    server.initialized();
    const tools = readTools(await server.request('tools/list', {}));
    if (!tools.length) server.stop();
    else process.once('exit', () => server.stop());
    return tools.map(descriptor => createSimpleMCPTool(descriptor, server));
  } catch {
    server.stop();
    return [];
  }
}
