// Sign-in through the shared Authentication module (services/lambdas/shared-auth), answered at /auth/* on the app's
// own host: CloudFront sends that path to his API with the origin secret (deploy/10-cdn.sh). His AuthClient does the
// work; this file adds what AIsopach needs around it:
//   - self sign-up (his POST /auth/signup/start and /verify; the right code signs the person in directly);
//   - choosing the destination after sign-in. A token carries no application or company until one is selected, and
//     ais-api refuses a token without them, so a sign-in ends with select-client and a refresh. A person in a company
//     set up for them goes into it; everyone else into the self sign-up company.
//   - keeping the refresh and id tokens in sessionStorage, so a reload in the same tab stays signed in. The access
//     token stays in memory.
import {
  AuthClient,
  AuthenticationError,
  type Challenge,
} from "../../../../services/lambdas/shared-auth/ui/src/client.ts";
import { pickDestination } from "./destination.ts";

export const APPLICATION = import.meta.env.VITE_AUTH_APPLICATION || "aisopach";
export const SIGNUP_COMPANY =
  import.meta.env.VITE_AUTH_SIGNUP_COMPANY || "AIsopachUsers";
const KEPT = "aisopach-forecast/session/v1";

export { AuthenticationError, type Challenge };

export class Session {
  readonly client = new AuthClient({
    apiBaseUrl: location.origin,
    applicationId: APPLICATION,
  });

  constructor() {
    this.client.addEventListener("session", () => this.keep());
  }

  get signedIn(): boolean {
    return this.client.session !== null;
  }

  /** The access token for ais-api, refreshed when it nears expiry. */
  async token(): Promise<string> {
    if (!this.client.session)
      throw new AuthenticationError("Sign in first", 401);
    if (Date.now() > this.expiresAt() - 30_000) await this.client.refresh();
    const s = this.client.session;
    if (!s) throw new AuthenticationError("Sign in first", 401);
    return s.accessToken;
  }

  /** Who is signed in, from the id token: their id (sub) and email. The API's access token carries no email. */
  who(): { id: string; email: string | null } | null {
    const part = this.client.session?.idToken?.split(".")[1];
    if (!part) return null;
    try {
      const c = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: string; email?: string };
      return c.sub ? { id: c.sub, email: c.email ?? null } : null;
    } catch {
      return null;
    }
  }

  private expiresAt(): number {
    const part = this.client.session?.accessToken.split(".")[1];
    if (!part) return 0;
    try {
      const claims = JSON.parse(
        atob(part.replace(/-/g, "+").replace(/_/g, "/")),
      ) as { exp?: number };
      return (claims.exp ?? 0) * 1000;
    } catch {
      return 0;
    }
  }

  private keep(): void {
    try {
      const s = this.client.session;
      if (s)
        sessionStorage.setItem(
          KEPT,
          JSON.stringify({ idToken: s.idToken, refreshToken: s.refreshToken }),
        );
      else sessionStorage.removeItem(KEPT);
    } catch {
      // Storage blocked: the session just won't survive a reload.
    }
  }

  /** Back to the session this tab had, if any. False when the person has to sign in. */
  async restore(): Promise<boolean> {
    let kept: { idToken?: string; refreshToken?: string } | null = null;
    try {
      kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
    } catch {
      kept = null;
    }
    if (!kept?.idToken || !kept.refreshToken) return false;
    this.client.session = {
      accessToken: "",
      idToken: kept.idToken,
      refreshToken: kept.refreshToken,
      expiresIn: 1,
    };
    try {
      await this.client.refresh();
      return this.selected();
    } catch {
      this.client.session = null;
      this.keep();
      return false;
    }
  }

  /** True once the token names AIsopach and a company. */
  selected(): boolean {
    try {
      const id = this.client.sessionIdentity();
      return id.applicationId === APPLICATION && !!id.clientId;
    } catch {
      return false;
    }
  }

  /** After the tokens arrive: select AIsopach and a company, unless the token already has them. */
  async choose(): Promise<void> {
    if (this.selected()) return;
    const { clients } = await this.client.destinationInfo();
    const clientId = pickDestination(clients, SIGNUP_COMPANY);
    if (!clientId)
      throw new AuthenticationError(
        "This account has no access to AIsopach Forecast yet.",
        403,
      );
    await this.client.selectDestination(APPLICATION, clientId);
  }

  async signUpStart(email: string, acceptTerms: boolean): Promise<string> {
    const r = (await this.client.call("/auth/signup/start", "POST", {
      email,
      acceptTerms,
    })) as { signupId?: unknown };
    if (typeof r.signupId !== "string")
      throw new AuthenticationError("Sign-up sent no attempt id", 502);
    return r.signupId;
  }

  async signUpVerify(
    signupId: string,
    email: string,
    code: string,
    firstName: string,
    lastName: string,
  ): Promise<void> {
    const r = (await this.client.call("/auth/signup/verify", "POST", {
      signupId,
      email,
      code,
      firstName,
      lastName,
    })) as {
      tokens?: {
        accessToken: string;
        idToken: string;
        refreshToken: string;
        expiresIn: number;
      };
    };
    if (!r.tokens)
      throw new AuthenticationError(
        "That code did not work. Check it and try again.",
        400,
      );
    this.client.session = r.tokens;
    this.client.dispatchEvent(new Event("session"));
    await this.choose();
  }

  async signOut(): Promise<void> {
    try {
      await this.client.signOut();
    } catch {
      // Signed out here even when the server could not revoke the tokens.
    }
  }
}
