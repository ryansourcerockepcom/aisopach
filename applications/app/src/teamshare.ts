// Release 8: the parts of teams that need no server, so they can be tested on their own.
import type { Book, SharedLink } from "./workbench.ts";

export type Role = "viewer" | "editor" | "owner";
export interface Team {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
}
export interface Member {
  userId: string;
  email?: string | null;
  role: Role;
  joinedAt: number;
}
export interface SharedProject {
  id: string;
  name: string;
  version: number;
  key: string;
  bytes: number;
  wells: number;
  savedAt: number;
  savedBy: string;
  savedByEmail?: string | null;
}
export interface TeamView {
  team: Team;
  role: Role;
  members: Member[];
  projects: SharedProject[];
}
export interface Invite {
  code: string;
  teamId: string;
  teamName: string;
  role: Role;
  expiresAt: number;
}

export const ROLE_LABEL: Record<Role, string> = {
  viewer: "Can open",
  editor: "Can open and save",
  owner: "Owner (also invites and removes)",
};

/** A project id for the team: letters, digits and dashes only. */
export const sharedId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** The book as the team keeps it: without its link to the team (that is per copy). */
export function bookBytes(book: Book): Blob {
  const { shared: _drop, ...rest } = book;
  return new Blob([JSON.stringify(rest)], { type: "application/json" });
}

export class Conflict extends Error {
  readonly project: SharedProject | null;
  constructor(project: SharedProject | null) {
    super(
      project
        ? `${project.savedByEmail ?? "Someone"} saved version ${project.version} since you opened it. Open their version, then make your changes again.`
        : "Someone changed this project since you opened it.",
    );
    this.project = project;
  }
}

export const linkOf = (team: { id: string; name: string }, p: SharedProject): SharedLink => ({
  teamId: team.id,
  teamName: team.name,
  projectId: p.id,
  version: p.version,
  savedAt: p.savedAt,
  savedBy: p.savedByEmail ?? p.savedBy,
});

