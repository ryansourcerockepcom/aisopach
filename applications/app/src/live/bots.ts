// Connecting a person's own bot (services/lambdas/mcp). A bot sends the person here to approve it: the shared sign-in
// module adds `oauthRequest` to the app's address, and the page keeps it through sign-in (and sign-up) in this tab.
import type { OAuthConnection } from "../../../../services/lambdas/shared-auth/ui/src/client.ts";

/** The approval a bot is asking for, from the page's address. */
export function askedIn(search: string): string | null {
  const id = new URLSearchParams(search).get("oauthRequest");
  return id && /^[A-Za-z0-9_-]{43}$/.test(id) ? id : null;
}

/** The address a bot connects to, given the API's. */
export const botAddress = (apiBase: string) => `${apiBase || "https://api.aisopach.com"}/mcp`;

export interface BotKind {
  /** Its client id, as registered with the sign-in (deploy/shared-auth/oauth.json). */
  id: string;
  name: string;
  steps: string[];
}
/** The bots registered so far, and how a person adds AIsopach in each. */
export const BOTS: BotKind[] = [
  {
    id: "grok-bot",
    name: "Grok Bot",
    steps: [
      "In the bot's chat, ask it to add a custom MCP server called AIsopach, and give it the address and client ID above.",
      "Press Connect on the card it shows, and approve it here.",
    ],
  },
  {
    id: "grok",
    name: "Grok (grok.com)",
    steps: [
      "Open grok.com/connectors, choose New Connector, then Custom.",
      "Paste the address above. If it asks for a client ID, use the one above and leave the secret empty.",
      "Approve it here.",
    ],
  },
  {
    id: "claude",
    name: "Claude",
    steps: [
      "In Claude, open Settings, Connectors, and add a custom connector with the address above.",
      "Under the advanced settings, enter the client ID above and leave the secret empty.",
      "Press Connect, and approve it here.",
    ],
  },
];

export const live = (c: OAuthConnection, now = Date.now()) => c.active && c.expiresAt * 1000 > now;

/** Every connection the person made, newest first; the server sends them 50 at a time. */
export async function allConnections(
  page: (cursor: string | null) => Promise<{ connections: OAuthConnection[]; nextCursor: string | null }>,
): Promise<OAuthConnection[]> {
  const all: OAuthConnection[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i++) {
    const p = await page(cursor);
    all.push(...p.connections);
    cursor = p.nextCursor;
    if (cursor === null) break;
  }
  return all.sort((a, b) => b.createdAt - a.createdAt);
}
