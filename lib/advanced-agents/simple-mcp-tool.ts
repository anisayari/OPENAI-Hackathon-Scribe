import { tool } from '@openai/agents';

export interface Descriptor {
  name: string;
  description: string;
  inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
}

interface Client {
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
}

export function createSimpleMCPTool(descriptor: Descriptor, client: Client) {
  const { name, description, inputSchema } = descriptor;
  return tool({
    name,
    description: description || name,
    strict: false,
    parameters: {
      type: 'object' as const,
      properties: inputSchema?.properties ?? {},
      required: inputSchema?.required ?? [],
      additionalProperties: true as const,
    },
    execute: (input: unknown) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected an object.');
      return client.callTool(name, { ...input });
    },
  });
}
