import { type FormEvent, useState } from "react";
import {
  AuthenticationError,
  type Challenge,
  type Session,
} from "../live/auth.ts";

type Step =
  | { at: "email" }
  | { at: "code"; challenge: Challenge }
  | { at: "signup"; email: string }
  | { at: "signup-code"; email: string; signupId: string };

const message = (e: unknown) =>
  e instanceof AuthenticationError || e instanceof Error
    ? e.message
    : "Something went wrong. Try again.";

/** Sign in with a passkey or an e-mailed code, or create an account (the module's self sign-up). */
// "Remember my e-mail": the address only, in this browser, never a code or token.
const REMEMBER_KEY = "aisopach-forecast/remember-email";
function savedEmail(): string {
  try {
    return localStorage.getItem(REMEMBER_KEY) ?? "";
  } catch {
    return "";
  }
}
function keepEmail(address: string) {
  try {
    if (address) localStorage.setItem(REMEMBER_KEY, address);
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // Storage blocked: nothing is remembered.
  }
}

export function SignIn({
  session,
  onSignedIn,
}: {
  session: Session;
  onSignedIn: () => void;
}) {
  const [step, setStep] = useState<Step>({ at: "email" });
  const [email, setEmail] = useState(() => savedEmail());
  const [remember, setRemember] = useState(() => savedEmail() !== "");
  const [code, setCode] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(f: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function after(next: Challenge | null) {
    if (next === null) {
      await session.choose();
      onSignedIn();
      return;
    }
    if (next.kind === "passkey") {
      try {
        await after(await session.client.answerPasskey());
      } catch {
        // No passkey on this device, or cancelled: fall back to an e-mailed code.
        await after(await session.client.useEmailCode());
      }
      return;
    }
    setCode("");
    setStep({ at: "code", challenge: next });
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step.at === "email")
      void run(async () => {
        const next = await session.client.signIn(email.trim());
        // As Fifth Meridian: kept only once the server has started the sign-in, so a mistyped address is not.
        keepEmail(remember ? email.trim() : "");
        await after(next);
      });
    else if (step.at === "code")
      void run(async () => after(await session.client.answerCode(code.trim())));
    else if (step.at === "signup")
      void run(async () => {
        const signupId = await session.signUpStart(step.email, terms);
        setCode("");
        setStep({ at: "signup-code", email: step.email, signupId });
      });
    else
      void run(async () => {
        await session.signUpVerify(
          step.signupId,
          step.email,
          code.trim(),
          first.trim(),
          last.trim(),
        );
        if (remember) keepEmail(step.email.trim());
        onSignedIn();
      });
  };

  return (
    <main className="signin">
      <form className="panel" onSubmit={submit}>
        <div className="brand">
          <img src="/mark.svg" alt="" width={28} height={28} />
          <span className="word">
            <b>AI</b>sopach
          </span>
          <span className="product">Forecast</span>
        </div>
        {step.at === "email" && (
          <>
            <h1>Sign in</h1>
            <label className="field">
              <span>E-mail</span>
              <input
                type="email"
                autoComplete="username webauthn"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => {
                  setRemember(e.target.checked);
                  if (!e.target.checked) keepEmail("");
                }}
              />
              Remember my e-mail on this device
            </label>
            {remember && savedEmail() !== "" && email.trim() === savedEmail() && (
              <p className="muted small">
                Not you?{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    keepEmail("");
                    setRemember(false);
                    setEmail("");
                  }}
                >
                  Use another e-mail
                </button>
              </p>
            )}
            <div className="row">
              <button type="submit" className="primary" disabled={busy}>
                Continue
              </button>
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() =>
                  void run(async () =>
                    after(await session.client.discoverSignIn()),
                  )
                }
              >
                Use a passkey
              </button>
            </div>
            <p className="muted small">
              New here?{" "}
              <button
                type="button"
                className="link"
                onClick={() => setStep({ at: "signup", email: email.trim() })}
              >
                Create an account
              </button>
            </p>
          </>
        )}
        {step.at === "code" && (
          <>
            <h1>Check your e-mail</h1>
            <p className="muted">
              We sent a six-digit code
              {step.challenge.email ? ` to ${step.challenge.email}` : ""}.
            </p>
            <label className="field">
              <span>Code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <div className="row">
              <button type="submit" className="primary" disabled={busy}>
                Sign in
              </button>
              <button
                type="button"
                className="link"
                onClick={() => setStep({ at: "email" })}
              >
                Start again
              </button>
            </div>
            <p className="muted small">
              No code after a minute? Check your spam folder. New here? Codes only go to existing accounts, so{" "}
              <button
                type="button"
                className="link"
                onClick={() => setStep({ at: "signup", email: step.challenge.email ?? email.trim() })}
              >
                create an account
              </button>{" "}
              first.
            </p>
          </>
        )}
        {step.at === "signup" && (
          <>
            <h1>Create an account</h1>
            <p className="muted">Free for 14 days, no card needed. After that you need a licence to keep using your account.</p>
            <label className="field">
              <span>E-mail</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={step.email}
                onChange={(e) =>
                  setStep({ at: "signup", email: e.target.value })
                }
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={terms}
                onChange={(e) => setTerms(e.target.checked)}
                required
              />
              <span>
                I accept the{" "}
                <a href="/terms.html" target="_blank" rel="noopener">terms of use</a> and have read the{" "}
                <a href="/privacy.html" target="_blank" rel="noopener">privacy policy</a>, and I understand that
                everything AIsopach generates, including reports and evaluations, is for information and analysis only,
                must be verified by qualified third parties, and that AIsopach takes no responsibility for any valuation
                or bid
              </span>
            </label>
            <div className="row">
              <button
                type="submit"
                className="primary"
                disabled={busy || !terms}
              >
                Send a code
              </button>
              <button
                type="button"
                className="link"
                onClick={() => setStep({ at: "email" })}
              >
                I have an account
              </button>
            </div>
          </>
        )}
        {step.at === "signup-code" && (
          <>
            <h1>Check your e-mail</h1>
            <p className="muted">We sent a six-digit code to {step.email}.</p>
            <label className="field">
              <span>Code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <label className="field">
              <span>First name</span>
              <input
                autoComplete="given-name"
                required
                value={first}
                onChange={(e) => setFirst(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Last name</span>
              <input
                autoComplete="family-name"
                required
                value={last}
                onChange={(e) => setLast(e.target.value)}
              />
            </label>
            <button type="submit" className="primary" disabled={busy}>
              Create account
            </button>
          </>
        )}
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}
