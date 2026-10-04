// Client-safe API key types and constants. This module must stay free of
// database and Node-only imports because client components import it.

export type ApiKeyScope =
  | "posts:read"
  | "posts:write"
  | "analytics:read"
  | "federation:sync"
  | "ai:use"
  | "webhooks:trigger"
  | "admin:full";

export const AVAILABLE_SCOPES: Array<{ scope: ApiKeyScope; label: string; description: string }> = [
  { scope: "posts:read", label: "Read Posts", description: "Access published posts and content via API" },
  { scope: "posts:write", label: "Write Posts", description: "Create and edit posts & drafts" },
  { scope: "analytics:read", label: "Read Analytics", description: "Access analytics, visits, and reader insights" },
  { scope: "federation:sync", label: "Federation Sync", description: "Publish and sync posts with federation network" },
  { scope: "ai:use", label: "AI Assistant", description: "Access AI writer, translator, and summarizer tools" },
  { scope: "webhooks:trigger", label: "Webhooks", description: "Trigger outbound webhooks and event listeners" },
  { scope: "admin:full", label: "Full Admin", description: "Unrestricted administrative access to all APIs" },
];

export type ApiKeyRecord = {
  id: string;
  name: string;
  key: string; // Plaintext for env keys (server-side only); always masked for managed keys
  displayKey: string; // e.g. devlogia_sk_...a3f1
  scopes: ApiKeyScope[];
  source: "env" | "managed";
  status: "active" | "revoked";
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};

export function maskKey(key: string): string {
  if (key.length <= 8) {
    return "••••••••";
  }
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}
