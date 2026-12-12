import { createSimpleMCPTool, type Descriptor } from './simple-mcp-tool';

type Call = (name: string, args: Record<string, unknown>) => Promise<unknown>;

// Both older names now return an SDK function tool with a real invoke method.
export function createFunctionTool(descriptor: Descriptor, callTool: Call) {
  return createSimpleMCPTool(descriptor, { callTool });
}

export const createHostedTool = createFunctionTool;
