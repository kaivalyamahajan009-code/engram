declare module "@cortex/adapters/scripts/setup-clients.mjs" {
  export interface HarnessSnippet {
    title: string;
    notes: string[];
    mcpConfigPath: string;
    mcpConfig: string;
    hooksConfigPath?: string;
    hooksConfig?: string;
  }
  export function generateSnippets(options: { url: string; token: string; hookScript: string }): Record<string, HarnessSnippet>;
  export const UNIVERSAL_AGENT_RULES: string;
}
