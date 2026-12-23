// Banks and loans: every lender, the borrowing base, what is owed and what can still be drawn, covenants, and bank accounts.

import { useState } from "react";
import { addDays } from "../../corestake/dates.ts";
import { accrued, available, balance, headroom, kept, limit, LOAN, MOVE, moveFault, newLoan } from "../../corestake/debt.ts";
import { type BankAccount, type Covenant, type Loan, type LoanKind, newId } from "../../corestake/model.ts";
import { type Ctx, Dialog, Empty, Kpi, N, Num, Pick, Tag, Text, Tick, usd, Why } from "./ui.tsx";

export function Banks({ c }: { c: Ctx }) {
  const { book, on } = c;
  const loans = [...(book.loans ?? [])].sort((a, b) => a.rank - b.rank);
  const accounts = book.accounts ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<Loan | null>(null);
  const [acct, setAcct] = useState<BankAccount | null>(null);
  const save = (l: Loan) => {
    const old = loans.some((x) => x.id === l.id);
    c.change((b) => ({ ...b, loans: old ? b.loans!.map((x) => (x.id === l.id ? l : x)) : [...(b.loans ?? []), l] }), l.lender, old ? "Changed the loan's terms" : "Added the lender");
    setEdit(null);
    setOpen(l.id);
  };
  const l = loans.find((x) => x.id === open);
  if (l)
    return (
      <>
        <LoanView c={c} l={l} onBack={() => setOpen(null)} onEdit={() => setEdit(structuredClone(l))} />
        {edit && <LoanDialog c={c} l={edit} save={save} onClose={() => setEdit(null)} />}
      </>
    );
  const owe = loans.reduce((a, x) => a + balance(x, on) + accrued(x, on), 0);
  return (
    <section>
      <div className="lrhead">
        <h1>Banks and loans</h1>
        <div className="lracts">
          <button type="button" className="primary" onClick={() => setEdit(newLoan({ start: on, rank: loans.length + 1 }))}>
            Add a lender
          </button>
          <button type="button" onClick={() => setAcct({ id: newId("a"), bank: "", name: "", last4: "", balance: 0, on })}>
            Add a bank account
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "stack" })}>
            Capital stack
          </button>
        </div>
      </div>
      <div className="kpis">
        <Kpi label="Owed, with interest" value={usd(owe, 0)} />
        <Kpi label="Left to draw" value={usd(loans.filter((x) => limit(x)).reduce((a, x) => a + Math.max(0, available(x, on)), 0), 0)} />
        <Kpi label="In the bank" value={usd(accounts.reduce((a, x) => a + x.balance, 0), 0)} sub="as last entered" />
        <Kpi label="Net debt" value={usd(owe - accounts.reduce((a, x) => a + x.balance, 0), 0)} />
      </div>
      <div className="panel lrcard">
        <h2>Lenders, in the order they are paid</h2>
        {loans.length > 0 && (
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>Lender</th>
                  <th>Kind</th>
                  <th className="n">Can borrow up to</th>
                  <th className="n">Principal</th>
                  <th className="n">Interest to date</th>
                  <th className="n">Left to draw</th>
                  <th>Rate</th>
                  <th>Matures</th>
                  <th>Covenants</th>
                </tr>
              </thead>
              <tbody>
                {loans.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                        {x.lender}
                      </button>
                    </td>
                    <td>{LOAN[x.kind]}</td>
                    <td className="n">{limit(x) ? usd(limit(x), 0) : ""}</td>
                    <td className="n">{usd(balance(x, on), 0)}</td>
                    <td className="n">{usd(accrued(x, on), 0)}</td>
                    <td className="n">{limit(x) ? usd(available(x, on), 0) : ""}</td>
                    <td>{x.rateText ? `${x.rateText}, now ${x.rate}%` : `${x.rate}%`}</td>
                    <td>{x.matures && x.matures <= addDays(on, 365) ? <Tag kind={x.matures <= on ? "bad" : "warn"}>{x.matures}</Tag> : x.matures}</td>
                    <td>{x.covenants.some((k) => kept(k) === false) ? <Tag kind="bad">Broken</Tag> : x.covenants.length ? <Tag kind="good">Kept</Tag> : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loans.length && <Empty>No loans yet.</Empty>}
      </div>
      <div className="panel lrcard">
        <h2>Bank accounts</h2>
        {accounts.map((a) => (
          <div key={a.id} className="lrrow">
            <b>{a.bank}</b>
            <span>
              {a.name}
              {a.last4 && `, ends ${a.last4}`}. {usd(a.balance)} on {a.on}
            </span>
            <button type="button" onClick={() => setAcct({ ...a })}>
              Change
            </button>
          </div>
        ))}
        {!accounts.length && <Empty>None yet. Balances are entered by hand; no bank is connected.</Empty>}
      </div>
      {edit && <LoanDialog c={c} l={edit} save={save} onClose={() => setEdit(null)} />}
      {acct && (
        <Dialog title="Bank account" onClose={() => setAcct(null)}>
          <div className="lrgrid">
            <Text label="Bank" value={acct.bank} set={(bank) => setAcct({ ...acct, bank })} />
            <Text label="What it is for" value={acct.name} set={(name) => setAcct({ ...acct, name })} />
            <Text label="Last four digits only" value={acct.last4} set={(x) => setAcct({ ...acct, last4: x.replace(/\D/g, "").slice(-4) })} />
            <Num label="Balance, $" value={acct.balance} set={(x) => setAcct({ ...acct, balance: x })} blank="0" />
            <Text label="As of" type="date" value={acct.on} set={(x) => setAcct({ ...acct, on: x })} />
          </div>
          <footer>
            <button
              type="button"
              className="primary"
              disabled={!acct.bank.trim()}
              onClick={() => {
                c.change((b) => ({ ...b, accounts: accounts.some((x) => x.id === acct.id) ? b.accounts!.map((x) => (x.id === acct.id ? acct : x)) : [...(b.accounts ?? []), acct] }), acct.bank, `${acct.name || "Account"}: ${usd(acct.balance)} on ${acct.on}`);
                setAcct(null);
              }}
            >
              Save
            </button>
            {accounts.some((x) => x.id === acct.id) && (
              <button type="button" className="danger" onClick={() => (c.change((b) => ({ ...b, accounts: b.accounts!.filter((x) => x.id !== acct.id) }), acct.bank, "Took the account off the list"), setAcct(null))}>
                Remove
              </button>
            )}
          </footer>
        </Dialog>
      )}
    </section>
  );
}

function LoanDialog({ c, l, save, onClose }: { c: Ctx; l: Loan; save: (l: Loan) => void; onClose: () => void }) {
  const [x, setX] = useState(l);
  const set = (y: Partial<Loan>) => setX({ ...x, ...y });
  return (
    <Dialog title={l.lender || "Add a lender"} onClose={onClose} wide>
      <div className="lrgrid">
        <Text label="Lender" wide value={x.lender} set={(lender) => set({ lender })} />
        <Pick label="Kind" value={x.kind} set={(kind) => set({ kind })} options={Object.entries(LOAN) as [LoanKind, string][]} />
        <Num label="Paid in order" value={x.rank} set={(rank) => set({ rank })} hint="1 is paid first" />
        <Num label="Commitment, $" value={x.commitment} set={(commitment) => set({ commitment })} blank="0" />
        {(x.kind === "rbl" || x.base != null) && (
          <>
            <Num label="Borrowing base, $" value={x.base ?? 0} set={(b) => set({ base: b || null })} blank="None" />
            <Text label="Base set on" type="date" value={x.baseOn} set={(baseOn) => set({ baseOn })} />
            <Text label="Next redetermination" type="date" value={x.nextBase} set={(nextBase) => set({ nextBase })} />
          </>
        )}
        <Num label="Interest now, % a year" value={x.rate} set={(rate) => set({ rate })} blank="0" />
        <Text label="How it is set" value={x.rateText} set={(rateText) => set({ rateText })} placeholder="SOFR + 3.50%" />
        <Pick label="Days in a year for interest" value={String(x.dayCount)} set={(d) => set({ dayCount: d === "365" ? 365 : 360 })} options={[["360", "360"], ["365", "365"]]} />
        <Text label="Closed" type="date" value={x.start} set={(start) => set({ start })} />
        <Text label="Matures" type="date" value={x.matures} set={(matures) => set({ matures })} />
        <Text label="Secured by" wide value={x.collateral} set={(collateral) => set({ collateral })} />
        <Text label="Contact" value={x.contact} set={(contact) => set({ contact })} />
        <Text label="Email" type="email" value={x.email} set={(email) => set({ email })} />
        <Text label="Phone" value={x.phone} set={(phone) => set({ phone })} />
        <Pick label="Also an owner here" value={x.holderId} set={(holderId) => set({ holderId })} options={[["", "No"], ...c.book.holders.map((h) => [h.id, h.name] as const)]} hint="For warrants or an override it was given" />
        <Text label="Notes" wide value={x.notes} set={(notes) => set({ notes })} />
      </div>
      <footer>
        <button type="button" className="primary" disabled={!x.lender.trim()} onClick={() => save({ ...x, lender: x.lender.trim() })}>
          Save
        </button>
      </footer>
    </Dialog>
  );
}

function LoanView({ c, l, onBack, onEdit }: { c: Ctx; l: Loan; onBack: () => void; onEdit: () => void }) {
  const { on } = c;
  const [move, setMove] = useState<{ kind: keyof typeof MOVE; amount: number; date: string; note: string }>({ kind: "draw", amount: 0, date: on, note: "" });
  const [cov, setCov] = useState<Covenant | null>(null);
  const [why, setWhy] = useState("");
  const [sure, setSure] = useState(false);
  const change = (x: Partial<Loan>, what: string) => c.change((b) => ({ ...b, loans: b.loans!.map((q) => (q.id === l.id ? { ...q, ...x } : q)) }), l.lender, what);
  const past = limit(l) > 0 && available(l, on) < 0;
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Back to banks
      </button>
      <div className="lrhead">
        <h1>{l.lender}</h1>
        <div className="lracts">
          <button type="button" onClick={onEdit}>
            Change the terms
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "loanmoves" })}>
            Activity report
          </button>
        </div>
      </div>
      <p className="lrdim">{[LOAN[l.kind], l.rateText || `${l.rate}%`, l.matures && `matures ${l.matures}`, l.collateral && `secured by ${l.collateral}`, l.contact, l.phone, l.email].filter(Boolean).join("; ")}</p>
      <div className="kpis">
        <Kpi label="Principal" value={usd(balance(l, on), 0)} />
        <Kpi label="Interest to date" value={usd(accrued(l, on))} sub={`at ${l.rate}%, less what was paid`} />
        {limit(l) > 0 && <Kpi label={l.base != null ? "Borrowing base" : "Commitment"} value={usd(limit(l), 0)} sub={l.nextBase ? `next set ${l.nextBase}` : undefined} />}
        {limit(l) > 0 && <Kpi label="Left to draw" value={usd(available(l, on), 0)} />}
      </div>
      {past && <Why>More is drawn than the borrowing base allows. {usd(-available(l, on), 0)} has to be repaid or cured.</Why>}
      <div className="lrtwo">
        <div className="panel lrcard">
          <h2>Activity</h2>
          <div className="lrgrid">
            <Pick label="What" value={move.kind} set={(kind) => setMove({ ...move, kind })} options={Object.entries(MOVE) as [keyof typeof MOVE, string][]} />
            <Num label="Amount, $" value={move.amount} set={(amount) => setMove({ ...move, amount })} blank="0" />
            <Text label="Date" type="date" value={move.date} set={(date) => setMove({ ...move, date })} />
            <Text label="Note" value={move.note} set={(note) => setMove({ ...move, note })} />
          </div>
          <Why>{why}</Why>
          <button
            type="button"
            className="primary"
            onClick={() => {
              const no = moveFault(l, move.kind, move.amount, move.date);
              if (no) return setWhy(no);
              setWhy("");
              change({ moves: [...l.moves, { ...move, id: newId("u") }] }, `${MOVE[move.kind]} ${usd(move.amount)} on ${move.date}`);
              setMove({ ...move, amount: 0, note: "" });
            }}
          >
            Record it
          </button>
          {l.moves.length > 0 && (
            <div className="lrscroll">
              <table className="grid">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>What</th>
                    <th className="n">Amount</th>
                    <th className="n">Principal after</th>
                    <th>Note</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {[...l.moves].sort((a, b) => b.date.localeCompare(a.date)).map((m) => (
                    <tr key={m.id}>
                      <td>{m.date}</td>
                      <td>{MOVE[m.kind]}</td>
                      <td className="n">{usd(m.amount)}</td>
                      <td className="n">{usd(balance(l, m.date), 0)}</td>
                      <td>{m.note}</td>
                      <td>
                        <button type="button" className="lrlink" onClick={() => change({ moves: l.moves.filter((x) => x.id !== m.id) }, `Took out: ${MOVE[m.kind].toLowerCase()} ${usd(m.amount)} on ${m.date}`)}>
                          Take out
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="panel lrcard">
          <h2>Covenants</h2>
          {l.covenants.map((k) => {
            const ok = kept(k);
            const room = headroom(k);
            return (
              <div key={k.id} className="lrrow">
                <b>{k.name}</b>
                <span>
                  {k.test === "min" ? "At least" : "At most"} {N(k.limit)}. {k.actual == null ? "Not tested yet" : `Was ${N(k.actual)} on ${k.on}${room == null ? "" : `, ${Math.abs(Math.round(room))}% ${room < 0 ? "past the limit" : "to spare"}`}`}
                </span>
                {ok != null && <Tag kind={!ok ? "bad" : room != null && room < 10 ? "warn" : "good"}>{ok ? (room != null && room < 10 ? "Close" : "Kept") : "Broken"}</Tag>}
                <button type="button" onClick={() => setCov({ ...k })}>
                  Update
                </button>
              </div>
            );
          })}
          {!l.covenants.length && <Empty>None yet.</Empty>}
          <button type="button" onClick={() => setCov({ id: newId("v"), name: "", test: "max", limit: 0, actual: null, on })}>
            Add a covenant
          </button>
          <h3>Close this loan's page</h3>
          <Tick label={`Take ${l.lender} off the record`} on={sure} set={setSure} />
          <button type="button" className="danger" disabled={!sure} onClick={() => (c.change((b) => ({ ...b, loans: b.loans!.filter((x) => x.id !== l.id) }), l.lender, `Took the loan off the record: ${usd(balance(l, on))} principal`), onBack())}>
            Remove
          </button>
        </div>
      </div>
      {cov && (
        <Dialog title={cov.name || "Covenant"} onClose={() => setCov(null)}>
          <div className="lrgrid">
            <Text label="What is measured" wide value={cov.name} set={(name) => setCov({ ...cov, name })} placeholder="Debt to EBITDAX" />
            <Pick label="Has to be" value={cov.test} set={(test) => setCov({ ...cov, test })} options={[["max", "At most"], ["min", "At least"]]} />
            <Num label="Limit" value={cov.limit} set={(x) => setCov({ ...cov, limit: x })} />
            <Num label="Latest reading" value={cov.actual ?? 0} set={(actual) => setCov({ ...cov, actual })} blank="Not tested" />
            <Text label="Taken on" type="date" value={cov.on} set={(x) => setCov({ ...cov, on: x })} />
          </div>
          <footer>
            <button type="button" className="primary" disabled={!cov.name.trim()} onClick={() => (change({ covenants: l.covenants.some((k) => k.id === cov.id) ? l.covenants.map((k) => (k.id === cov.id ? cov : k)) : [...l.covenants, cov] }, `${cov.name}: ${cov.actual == null ? "not tested" : cov.actual} against ${cov.limit}`), setCov(null))}>
              Save
            </button>
            {l.covenants.some((k) => k.id === cov.id) && (
              <button type="button" className="danger" onClick={() => (change({ covenants: l.covenants.filter((k) => k.id !== cov.id) }, `Took out the covenant ${cov.name}`), setCov(null))}>
                Remove
              </button>
            )}
          </footer>
        </Dialog>
      )}
    </section>
  );
}
