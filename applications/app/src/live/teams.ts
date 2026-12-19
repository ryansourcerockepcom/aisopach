// Release 8: teams and shared projects (api/src/teams.rs). A shared project is the whole book, saved as a new
// version each time; a save names the version it started from and is refused when someone saved since.
import { bookBytes, Conflict, type Invite, linkOf, type Member, type Role, type SharedProject, type Team, type TeamView } from "../teamshare.ts";
import type { Book, SharedLink } from "../workbench.ts";

export * from "../teamshare.ts";
import { ApiError, call } from "./api.ts";
import type { Session } from "./auth.ts";

export const myTeams = (s: Session) => call<{ teams: TeamView[] }>(s, "GET", "/v1/teams").then((r) => r.teams);
export const createTeam = (s: Session, name: string) => call<{ team: Team; role: Role }>(s, "POST", "/v1/teams", { name });
export const invite = (s: Session, team: string, role: Role) =>
  call<{ invite: Invite }>(s, "POST", `/v1/teams/${team}/invites`, { role }).then((r) => r.invite);
export const join = (s: Session, code: string) => call<{ team: Team; role: Role }>(s, "POST", "/v1/teams/join", { code });
export const setRole = (s: Session, team: string, user: string, role: Role) =>
  call<{ member: Member }>(s, "POST", `/v1/teams/${team}/members/${user}`, { role });
export const removeMember = (s: Session, team: string, user: string) => call(s, "DELETE", `/v1/teams/${team}/members/${user}`);
export const unshare = (s: Session, team: string, project: string) => call(s, "DELETE", `/v1/teams/${team}/projects/${project}`);

/** Saves the book as the team's next version, from `baseVersion` (0 for a project new to the team). */
export async function saveShared(
  s: Session,
  team: { id: string; name: string },
  projectId: string,
  name: string,
  book: Book,
  baseVersion: number,
): Promise<SharedLink> {
  const blob = bookBytes(book);
  const conflicted = async (e: unknown) => {
    if (e instanceof ApiError && e.status === 409) {
      const list = await call<{ projects: SharedProject[] }>(s, "GET", `/v1/teams/${team.id}/projects`).catch(() => ({ projects: [] }));
      throw new Conflict(list.projects.find((p) => p.id === projectId) ?? null);
    }
    throw e;
  };
  const up = await call<{ url: string; key: string }>(s, "POST", `/v1/teams/${team.id}/projects/${projectId}/upload`, {
    bytes: blob.size,
    baseVersion,
  }).catch(conflicted);
  let put: Response;
  try {
    put = await fetch(up.url, { method: "PUT", body: blob });
  } catch {
    throw new ApiError(0, "network", "The save did not finish. Try again.");
  }
  if (!put.ok) throw new ApiError(put.status, "upload_failed", "The save was refused. Try again.");
  const done = await call<{ project: SharedProject }>(s, "POST", `/v1/teams/${team.id}/projects/${projectId}/commit`, {
    name,
    key: up.key,
    bytes: blob.size,
    baseVersion,
    wells: book.cases.length,
  }).catch(conflicted);
  return linkOf(team, done.project);
}

/** The team's latest version of a project, as a book linked to it. */
export async function openShared(s: Session, team: { id: string; name: string }, projectId: string): Promise<{ book: Book; name: string }> {
  const r = await call<{ project: SharedProject; url: string }>(s, "GET", `/v1/teams/${team.id}/projects/${projectId}`);
  let got: Response;
  try {
    got = await fetch(r.url, { cache: "no-store" });
  } catch {
    throw new ApiError(0, "network", "Could not download the project. Try again.");
  }
  if (!got.ok) throw new ApiError(got.status, "download_failed", "The project could not be downloaded.");
  const book = (await got.json()) as Book;
  return { book: { ...book, shared: linkOf(team, r.project) }, name: r.project.name };
}
