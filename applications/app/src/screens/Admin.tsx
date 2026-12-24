import { useCallback, useEffect, useState } from "react";
import {
  type EndedAccount,
  type FreeLicence,
  type Plan,
  type Promo,
  type Subscriber,
  adminEnded,
  adminFree,
  adminPlans,
  adminPromos,
  adminSubscribers,
  createPromo,
  dollars,
  eraseAccount,
  giveFree,
  removeFree,
  saveAdminPlans,
  setPromoActive,
} from "../live/api.ts";
import { daysTo } from "../exportgate.ts";
import { MODULES, type ModuleId, moduleName } from "../modules.ts";
import type { Session } from "../live/auth.ts";
import { remoteFor } from "../live/cloud.ts";

const day = (unix: number | null) => (unix ? new Date(unix * 1000).toISOString().slice(0, 10) : "");
const toCents = (text: string) => {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const fromCents = (cents: number | undefined) => (cents ? (cents / 100).toFixed(2) : "");

/** A code that is easy to read out and type: no 0/O or 1/I. */
function suggestCode(months: number) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return `FREE${months}-${Array.from(bytes, (b) => abc[b % abc.length]).join("")}`;
}

/** The admin's own panel: what the plans cost, promo codes for free months, and who has subscribed. */
export function Admin({ session }: { session: Session }) {
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Prices, free licences, promo codes and subscribers</h1>
        </div>
      </section>
      <Prices session={session} />
      <FreeLicences session={session} />
      <Promos session={session} />
      <Subscribers session={session} />
      <EndedAccounts session={session} />
    </>
  );
}

function Prices({ session }: { session: Session }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [source, setSource] = useState<"admin" | "config" | "default">("default");
  const [monthly, setMonthly] = useState("");
  const [annual, setAnnual] = useState("");
  const [payzone, setPayzone] = useState("");
  const [corestake, setCorestake] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = useCallback((p: Plan[]) => {
    setPlans(p);
    setMonthly(fromCents(p.find((x) => x.id === "monthly")?.price_cents));
    setAnnual(fromCents(p.find((x) => x.id === "annual")?.price_cents));
    setPayzone(fromCents(p.find((x) => x.id === "payzone_monthly")?.price_cents));
    setCorestake(fromCents(p.find((x) => x.id === "corestake_monthly")?.price_cents));
  }, []);
  useEffect(() => {
    adminPlans(session).then(
      (r) => {
        show(r.plans);
        setSource(r.source);
      },
      (e: Error) => setError(e.message),
    );
  }, [session, show]);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await saveAdminPlans(session, [
        { id: "monthly", priceCents: toCents(monthly), seats: "per_user" },
        { id: "annual", priceCents: toCents(annual), seats: "per_user" },
        { id: "payzone_monthly", priceCents: toCents(payzone), seats: "per_user" },
        { id: "corestake_monthly", priceCents: toCents(corestake), seats: "per_user" },
      ]);
      show(r.plans);
      setSource("admin");
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const m = toCents(monthly);
  const a = toCents(annual);
  const z = toCents(payzone);
  const k = toCents(corestake);
  const changed =
    plans !== null &&
    (m !== (plans.find((x) => x.id === "monthly")?.price_cents ?? 0) ||
      a !== (plans.find((x) => x.id === "annual")?.price_cents ?? 0) ||
      z !== (plans.find((x) => x.id === "payzone_monthly")?.price_cents ?? 0) ||
      k !== (plans.find((x) => x.id === "corestake_monthly")?.price_cents ?? 0));
  return (
    <section className="panel">
      <h2>Prices</h2>
      <p className="muted small">
        What each module costs per user, in US dollars. People add modules to their one account and pay for each. Leave a box empty to take that plan off sale. A change applies to new
        checkouts; people already subscribed keep the price they signed up at.
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field inline">
          <span>Forecast, monthly</span>
          <input inputMode="decimal" value={monthly} placeholder="not on sale" onChange={(e) => setMonthly(e.target.value)} />
        </label>
        <label className="field inline">
          <span>Forecast, annual</span>
          <input inputMode="decimal" value={annual} placeholder="not on sale" onChange={(e) => setAnnual(e.target.value)} />
        </label>
        <label className="field inline" title="PayZone without Forecast, which includes it. Each evaluation is charged on top, from AI credit.">
          <span>PayZone, monthly</span>
          <input inputMode="decimal" value={payzone} placeholder="not on sale" onChange={(e) => setPayzone(e.target.value)} />
        </label>
        <label className="field inline">
          <span>Corestake, monthly</span>
          <input inputMode="decimal" value={corestake} placeholder="not on sale" onChange={(e) => setCorestake(e.target.value)} />
        </label>
        <button type="submit" className="primary" disabled={busy || !changed}>
          Save prices
        </button>
      </form>
      {m > 0 && a > 0 && (
        <p className="muted small">
          Annual is {dollars(a)} against {dollars(m * 12)} for twelve months
          {a < m * 12 ? `: a ${Math.round((1 - a / (m * 12)) * 100)}% saving.` : "."}
        </p>
      )}
      {plans && source === "config" && (
        <p className="muted small">No prices saved here yet{plans.length ? "; the deploy configuration's are in use" : ""}.</p>
      )}
      {plans && source === "default" && <p className="muted small">These are the standard prices; save to change them.</p>}
      {saved && <p className="notes">Saved. New checkouts use these prices now.</p>}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function FreeLicences({ session }: { session: Session }) {
  const [free, setFree] = useState<FreeLicence[] | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [email, setEmail] = useState("");
  const [project, setProject] = useState("");
  const [modules, setModules] = useState<ModuleId[]>(["reserves"]);
  // Forecast includes PayZone, and a project opens in Forecast.
  const ticked = (m: ModuleId) => modules.includes(m) || (m === "payzone" && modules.includes("reserves"));
  const projectId = modules.includes("reserves") ? project : "";
  const [until, setUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [given, setGiven] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    adminFree(session).then(setFree, (e: Error) => setError(e.message));
    remoteFor(session)
      .list()
      .then(
        (all) => setProjects(all.filter((p) => !p.deleted).sort((a, b) => a.name.localeCompare(b.name))),
        (e: Error) => setError(e.message),
      );
  }, [session]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setGiven(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }
  const give = () =>
    run(async () => {
      const f = await giveFree(session, { email, modules, ...(until ? { until } : {}), ...(projectId ? { projectId } : {}) });
      setFree((all) => [f, ...(all ?? [])]);
      setGiven(f.email);
      setEmail("");
    });
  const takeBack = (who: string) =>
    run(async () => {
      await removeFree(session, who);
      setFree((all) => (all ?? []).filter((f) => f.email !== who));
    });

  return (
    <section className="panel">
      <h2>Free licences</h2>
      <p className="muted small">
        Give someone the modules you tick at no charge, by email. They need no account yet: it is theirs the first time they sign in
        with that email. Choose a project and they also get their own copy of it, as it stands that day; what they change
        does not touch yours. AI credit is not included.
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void give();
        }}
      >
        <label className="field inline grow">
          <span>Email</span>
          <input type="email" required value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <fieldset className="modticks">
          <legend>Modules</legend>
          {MODULES.map((m) => (
            <label key={m.id}>
              <input
                type="checkbox"
                checked={ticked(m.id)}
                disabled={m.id === "payzone" && modules.includes("reserves")}
                onChange={(e) => setModules((all) => (e.target.checked ? [...all, m.id] : all.filter((x) => x !== m.id)))}
              />{" "}
              {m.name}
            </label>
          ))}
        </fieldset>
        <label className="field inline">
          <span>Copy of a project</span>
          <select value={projectId} disabled={!modules.includes("reserves")} onChange={(e) => setProject(e.target.value)}>
            <option value="">none</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>Last day (blank: no end)</span>
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <button type="submit" className="primary" disabled={busy || !email.trim() || !modules.length}>
          Give free licence
        </button>
      </form>
      {given && <p className="notes">Done. {given} gets it the next time they sign in.</p>}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {free === null && !error && <p className="muted">Loading…</p>}
      {free && free.length === 0 && <p className="muted">None given yet.</p>}
      {free && free.length > 0 && (
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Email</th>
                <th>Modules</th>
                <th>Project</th>
                <th>Ends</th>
                <th>Given</th>
                <th>Taken up</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {free.map((f) => (
                <tr key={f.email}>
                  <td>{f.email}</td>
                  <td>{f.modules.map(moduleName).join(", ")}</td>
                  <td>
                    {f.project?.name ?? ""}
                    {f.project && f.takenAt && !f.projectGiven ? " (was deleted, not copied)" : ""}
                  </td>
                  <td>{f.until ?? "never"}</td>
                  <td>{day(f.madeAt)}</td>
                  <td>{day(f.takenAt) || "waiting for sign-in"}</td>
                  <td>
                    {removing === f.email ? (
                      <>
                        <button type="button" disabled={busy} onClick={() => void takeBack(f.email)}>
                          End their free licences
                        </button>{" "}
                        <button type="button" onClick={() => setRemoving(null)}>
                          Keep
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={() => setRemoving(f.email)}>
                        Take back
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Licences that have ended: how long each has left to renew, and erasing those whose time is up. */
function EndedAccounts({ session }: { session: Session }) {
  const [list, setList] = useState<EndedAccount[] | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    adminEnded(session).then(setList, (e: Error) => setError(e.message));
  }, [session]);
  async function erase(a: EndedAccount) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await eraseAccount(session, a.tenantId);
      setList((all) => (all ?? []).map((x) => (x.tenantId === a.tenantId ? { ...x, erasedAt: r.erasedAt } : x)));
      setDone(
        `Deleted ${a.email ?? a.tenantId}: ${r.projects} project${r.projects === 1 ? "" : "s"} and ${r.evaluations} evaluation${r.evaluations === 1 ? "" : "s"}.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }
  return (
    <section className="panel">
      <h2>Ended licences</h2>
      <p className="muted small">
        An ended licence leaves 30 days to renew, then the account locks. Nothing is deleted until you delete it here.
        Deleting erases the person's projects, evaluations and AI results for good. Their sign-in stays, so they can still
        come back and buy, but they get no new free trial.
      </p>
      {done && <p className="notes">{done}</p>}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {list === null && !error && <p className="muted">Loading…</p>}
      {list?.length === 0 && <p className="muted">None.</p>}
      {!!list?.length && (
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Email</th>
                <th>Plan</th>
                <th>Ended</th>
                <th>Standing</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.tenantId}>
                  <td>{a.email ?? (a.company ? `Company ${a.tenantId.slice(3)}` : a.tenantId)}</td>
                  <td>{a.plan}</td>
                  <td>{a.ended ?? ""}</td>
                  <td>
                    {a.erasedAt
                      ? `Deleted ${day(a.erasedAt)}`
                      : a.locked
                        ? "Locked"
                        : a.until
                          ? `${daysTo(a.until)} days left to renew`
                          : "Ended, no end date on record"}
                  </td>
                  <td>
                    {a.locked &&
                      !a.company &&
                      !a.erasedAt &&
                      (asking === a.tenantId ? (
                        <>
                          <button type="button" disabled={busy} onClick={() => void erase(a)}>
                            Delete for good
                          </button>{" "}
                          <button type="button" disabled={busy} onClick={() => setAsking(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <button type="button" disabled={busy} onClick={() => setAsking(a.tenantId)}>
                          Delete…
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Promos({ session }: { session: Session }) {
  const [promos, setPromos] = useState<Promo[] | null>(null);
  const [months, setMonths] = useState(1);
  const [code, setCode] = useState(() => suggestCode(1));
  const [codeTouched, setCodeTouched] = useState(false);
  const [uses, setUses] = useState("");
  const [until, setUntil] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Promo | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(() => {
    adminPromos(session).then(setPromos, (e: Error) => setError(e.message));
  }, [session]);
  useEffect(load, [load]);

  async function make() {
    setBusy(true);
    setError(null);
    setMade(null);
    try {
      const p = await createPromo(session, {
        code,
        months,
        ...(uses.trim() ? { maxRedemptions: Number(uses) } : {}),
        ...(until ? { expiresOn: until } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setMade(p);
      setPromos((all) => [p, ...(all ?? [])]);
      setCode(suggestCode(months));
      setCodeTouched(false);
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle(p: Promo) {
    setError(null);
    try {
      const next = await setPromoActive(session, p.id, !p.active);
      setPromos((all) => (all ?? []).map((x) => (x.id === next.id ? next : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      setCopied(null);
    }
  }

  return (
    <section className="panel">
      <h2>Promo codes</h2>
      <p className="muted small">
        Each code gives free months of the Forecast monthly plan. Tell people the code; they choose Monthly on their Account page
        and type it on the checkout page under "Add promotion code". With nothing to pay, no card is asked for. When the
        free months end Stripe asks them for a card; without one the licence ends.
      </p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void make();
        }}
      >
        <label className="field inline">
          <span>Free months</span>
          <select
            value={months}
            onChange={(e) => {
              const n = Number(e.target.value);
              setMonths(n);
              if (!codeTouched) setCode(suggestCode(n));
            }}
          >
            {[1, 2, 3, 4, 5, 6, 9, 12, 18, 24].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="field inline grow">
          <span>Code</span>
          <input
            value={code}
            maxLength={40}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              setCodeTouched(true);
            }}
          />
        </label>
        <label className="field inline">
          <span>Uses (blank: no limit)</span>
          <input inputMode="numeric" value={uses} onChange={(e) => setUses(e.target.value.replace(/\D/g, ""))} />
        </label>
        <label className="field inline">
          <span>Last day (optional)</span>
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <label className="field inline grow">
          <span>Note to yourself</span>
          <input value={note} maxLength={200} placeholder="e.g. Permian beta testers" onChange={(e) => setNote(e.target.value)} />
        </label>
        <button type="submit" className="primary" disabled={busy || code.trim().length < 3}>
          Make code
        </button>
      </form>
      {made && (
        <p className="notes">
          Made <strong>{made.code}</strong> for {made.months} free month{made.months === 1 ? "" : "s"}.{" "}
          <button type="button" className="link" onClick={() => void copy(made.code)}>
            {copied === made.code ? "Copied" : "Copy code"}
          </button>
        </p>
      )}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {promos === null && !error && <p className="muted">Loading…</p>}
      {promos && promos.length === 0 && <p className="muted">No codes yet.</p>}
      {promos && promos.length > 0 && (
        <div className="scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Code</th>
                <th>Free months</th>
                <th className="num">Used</th>
                <th>Ends</th>
                <th>Note</th>
                <th>Made</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {promos.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button type="button" className="link" title="Copy" onClick={() => void copy(p.code)}>
                      {p.code}
                    </button>
                    {copied === p.code && <span className="muted small"> copied</span>}
                  </td>
                  <td>{p.months ?? ""}</td>
                  <td className="num">
                    {p.times_redeemed}
                    {p.max_redemptions ? ` of ${p.max_redemptions}` : ""}
                  </td>
                  <td>{day(p.expires_at) || "never"}</td>
                  <td>{p.note}</td>
                  <td>{day(p.created)}</td>
                  <td>
                    <button type="button" onClick={() => void toggle(p)}>
                      {p.active ? "On: switch off" : "Off: switch on"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Subscribers({ session }: { session: Session }) {
  const [subs, setSubs] = useState<Subscriber[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminSubscribers(session).then(setSubs, (e: Error) => setError(e.message));
  }, [session]);
  const active = subs?.filter((s) => s.status === "active" || s.status === "trialing").length ?? 0;
  return (
    <section className="panel">
      <h2>Subscribers</h2>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {subs === null && !error && <p className="muted">Loading…</p>}
      {subs && subs.length === 0 && <p className="muted">No one has subscribed yet.</p>}
      {subs && subs.length > 0 && (
        <>
          <p className="muted small">
            {active} active of {subs.length}; {subs.filter((s) => s.discounted).length} on a promo code.
          </p>
          <div className="scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Plan</th>
                  <th>State</th>
                  <th>Promo</th>
                  <th>Since</th>
                  <th>Paid to</th>
                </tr>
              </thead>
              <tbody>
                {subs.map((s) => (
                  <tr key={s.id}>
                    <td>{s.email ?? "(no email)"}</td>
                    <td>{s.plan || "licence"}</td>
                    <td>
                      {s.status.replace("_", " ")}
                      {s.cancel_at_period_end ? ", ends at period end" : ""}
                    </td>
                    <td>{s.discounted ? "yes" : ""}</td>
                    <td>{day(s.created)}</td>
                    <td>{day(s.current_period_end)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
