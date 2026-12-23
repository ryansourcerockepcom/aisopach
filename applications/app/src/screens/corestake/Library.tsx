// The document library, and Keystone: data rooms built from it for people outside the company.

import { useState } from "react";
import { currentOwners } from "../../corestake/compliance.ts";
import { addDays, today } from "../../corestake/dates.ts";
import { fileSize, folders, interest, newDoc, newGuest, newRoom, ROOM_FOLDERS, roomFor } from "../../corestake/library.ts";
import { outstanding, replay } from "../../corestake/ledger.ts";
import type { Doc, Guest, Room } from "../../corestake/model.ts";
import { nameOf } from "../../corestake/reports.ts";
import { FILE_MAX } from "../../corestake/server.ts";
import { RoomPage } from "./HolderPage.tsx";
import { type Ctx, Dialog, Empty, Field, FileButton, HolderPick, KEYSTONE, N, Pick, Tag, Text, Tick, Why } from "./ui.tsx";

const stem = (f: string) => f.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || f;
const setDoc = (c: Ctx, d: Doc, x: Partial<Doc>, what: string) => c.change((b) => ({ ...b, docs: b.docs!.map((q) => (q.id === d.id ? { ...q, ...x } : q)) }), d.name, what);

export function Documents({ c }: { c: Ctx }) {
  const { book } = c;
  const all = book.docs ?? [];
  const names = folders(book);
  const [folder, setFolder] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [sharing, setSharing] = useState<string[] | null>(null);
  const [busy, setBusy] = useState("");
  const [why, setWhy] = useState("");
  const [over, setOver] = useState(false);
  const w = q.trim().toLowerCase();
  const list = all.filter((d) => (!folder || d.folder === folder) && (!w || `${d.name} ${d.note} ${d.folder} ${d.versions[0]?.file}`.toLowerCase().includes(w))).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  const d = all.find((x) => x.id === open);
  const add = async (files: File[]) => {
    setWhy("");
    let n = 0;
    for (const f of files) {
      if (!f.size) continue;
      if (f.size > FILE_MAX) {
        setWhy(`${f.name} is over 100 MB.`);
        continue;
      }
      setBusy(`Storing ${f.name}…`);
      try {
        const doc = newDoc(stem(f.name), folder || names[0]!, await c.files.put(f));
        c.change((b) => ({ ...b, docs: [...(b.docs ?? []), doc] }), doc.name, `Stored in ${doc.folder}`);
        n++;
      } catch (e) {
        setWhy(e instanceof Error ? e.message : `${f.name} could not be stored.`);
        break;
      }
    }
    setBusy("");
    if (n) c.say(`${n} document${n === 1 ? "" : "s"} stored. Nobody else sees ${n === 1 ? "it" : "them"} until you share.`);
  };
  return (
    <section
      className={over ? "lrdrop" : ""}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void add([...e.dataTransfer.files]);
      }}
    >
      <div className="lrhead">
        <h1>Documents</h1>
        <div className="lracts">
          <FileButton many primary disabled={!!busy} onFiles={(f) => void add(f)}>
            {busy || "Add documents"}
          </FileButton>
          <button type="button" onClick={() => c.go("reports", { report: "documents" })}>
            Who opened what
          </button>
        </div>
      </div>
      <Why>{why}</Why>
      <div className="lrsplit">
        <nav className="panel lrfolders" aria-label="Folders">
          <h2>Folders</h2>
          {["", ...names].map((f) => {
            const n = f ? all.filter((x) => x.folder === f).length : all.length;
            return (
              <button key={f} type="button" className={`lrlink${folder === f ? " on" : ""}`} aria-pressed={folder === f} onClick={() => setFolder(f)}>
                {f || "All documents"} <span className="lrdim">{n || ""}</span>
              </button>
            );
          })}
        </nav>
        <div>
          <div className="lrtools">
            <input type="search" className="lrfind" placeholder="Name, folder or note" aria-label="Find a document" value={q} onChange={(e) => setQ(e.target.value)} />
            {sel.size > 0 && (
              <>
                <b>{sel.size} picked</b>
                <button type="button" className="primary" onClick={() => setSharing([...sel])}>
                  Send to holders
                </button>
                <button type="button" onClick={() => setSel(new Set())}>
                  Clear
                </button>
              </>
            )}
          </div>
          <div className="lrscroll">
            <table className="grid">
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" aria-label="Pick every document listed" checked={list.length > 0 && list.every((x) => sel.has(x.id))} onChange={(e) => setSel(e.target.checked ? new Set(list.map((x) => x.id)) : new Set())} />
                  </th>
                  <th>Document</th>
                  <th>Folder</th>
                  <th>Dated</th>
                  <th>Shared with</th>
                  <th className="n">Opened by</th>
                  <th className="n">Size</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 500).map((x) => (
                  <tr key={x.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Pick ${x.name}`}
                        checked={sel.has(x.id)}
                        onChange={(e) => {
                          const n = new Set(sel);
                          if (e.target.checked) n.add(x.id);
                          else n.delete(x.id);
                          setSel(n);
                        }}
                      />
                    </td>
                    <td>
                      <button type="button" className="lrlink" onClick={() => setOpen(x.id)}>
                        {x.name}
                      </button>
                    </td>
                    <td>{x.folder}</td>
                    <td>{x.date}</td>
                    <td>{x.share === "all" ? <Tag kind="good">Every holder</Tag> : x.share === "some" && x.to.length ? <Tag>{x.to.length === 1 ? nameOf(book, x.to[0]!) : `${x.to.length} holders`}</Tag> : <Tag kind="soft">Nobody</Tag>}</td>
                    <td className="n">{Object.keys(x.opened).length || ""}</td>
                    <td className="n">{x.versions[0] ? fileSize(x.versions[0].size) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!list.length && <Empty>{all.length ? "Nothing here." : "No documents yet. Add them, or drop files anywhere on this page: bylaws, minutes, financial statements, agreements, leases, reserves reports."}</Empty>}
        </div>
      </div>
      {d && <DocDialog c={c} d={d} names={names} onShare={() => (setOpen(null), setSharing([d.id]))} onClose={() => setOpen(null)} />}
      {sharing && <Share c={c} ids={sharing} onClose={() => (setSharing(null), setSel(new Set()))} />}
    </section>
  );
}

function DocDialog({ c, d, names, onShare, onClose }: { c: Ctx; d: Doc; names: string[]; onShare: () => void; onClose: () => void }) {
  const [x, setX] = useState({ name: d.name, folder: d.folder, date: d.date, note: d.note });
  const [fresh, setFresh] = useState("");
  const [why, setWhy] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const v = d.versions[0];
  const rooms = (c.book.rooms ?? []).filter((r) => r.items.some((i) => i.docId === d.id));
  return (
    <Dialog title={d.name} onClose={onClose}>
      <div className="lracts">
        {v && (
          <button type="button" className="primary" onClick={() => void c.files.open(v.id, v.file)}>
            Open
          </button>
        )}
        <button type="button" onClick={onShare}>
          Send to holders
        </button>
        <FileButton
          disabled={busy}
          onFiles={([f]) =>
            void (async () => {
              setBusy(true);
              try {
                const nv = await c.files.put(f!);
                setDoc(c, d, { versions: [nv, ...d.versions], date: nv.at.slice(0, 10), opened: {} }, `Put in a new version: ${nv.file}`);
              } catch (e) {
                setWhy(e instanceof Error ? e.message : "That file could not be stored.");
              }
              setBusy(false);
            })()
          }
        >
          {busy ? "Storing…" : "New version"}
        </FileButton>
      </div>
      <div className="lrgrid">
        <Text label="Name" wide value={x.name} set={(name) => setX({ ...x, name })} />
        <Pick label="Folder" value={x.folder} set={(folder) => setX({ ...x, folder })} options={[...names.map((n) => [n, n] as const), ["+", "New folder…"]]} />
        {x.folder === "+" && <Text label="New folder" value={fresh} set={setFresh} />}
        <Text label="Dated" type="date" value={x.date} set={(date) => setX({ ...x, date })} />
        <Text label="Note (inside only)" wide value={x.note} set={(note) => setX({ ...x, note })} />
      </div>
      <button
        type="button"
        disabled={!x.name.trim() || (x.folder === "+" && !fresh.trim())}
        onClick={() => {
          const folder = x.folder === "+" ? fresh.trim() : x.folder;
          setDoc(c, d, { ...x, name: x.name.trim(), folder }, "Changed its name, folder, date or note");
          onClose();
        }}
      >
        Save
      </button>
      <h3>Who has opened it</h3>
      {d.share === "none" && !Object.keys(d.opened).length && <Empty>It is not shared with any holder.</Empty>}
      <ol className="lrtimeline">
        {Object.entries(d.opened).map(([h, at]) => (
          <li key={h}>
            <time>{at.slice(0, 10)}</time>
            {nameOf(c.book, h)}
          </li>
        ))}
      </ol>
      {rooms.length > 0 && <p className="lrdim">Also in the data room{rooms.length === 1 ? "" : "s"} {rooms.map((r) => r.name).join(", ")}.</p>}
      <h3>Versions</h3>
      {d.versions.map((f, i) => (
        <div key={f.id} className="lrrow">
          <b>{f.file}</b>
          <span>
            {f.at.slice(0, 10)}, {f.by}, {fileSize(f.size)}
            {i ? "" : ", the current one"}
          </span>
          <button type="button" onClick={() => void c.files.open(f.id, f.file)}>
            Open
          </button>
        </div>
      ))}
      <Tick label="Delete this document and every version" on={sure} set={setSure} />
      <Why>{why}</Why>
      <button
        type="button"
        className="danger"
        disabled={!sure}
        onClick={() => {
          // A paper a request rests on stays with the request.
          const needed = new Set((c.book.service ?? []).flatMap((r) => r.files.map((f) => f.id)));
          c.change((b) => ({ ...b, docs: b.docs!.filter((q) => q.id !== d.id), rooms: b.rooms?.map((r) => ({ ...r, items: r.items.filter((i) => i.docId !== d.id) })) }), d.name, "Deleted the document");
          for (const f of d.versions) if (!needed.has(f.id)) void c.files.drop(f.id).catch(() => {});
          onClose();
        }}
      >
        Delete
      </button>
    </Dialog>
  );
}

function Share({ c, ids, onClose }: { c: Ctx; ids: string[]; onClose: () => void }) {
  const { book } = c;
  const docs = (book.docs ?? []).filter((d) => ids.includes(d.id));
  const [to, setTo] = useState<Doc["share"]>(docs.length === 1 ? docs[0]!.share : "all");
  const [who, setWho] = useState<string[]>(docs.length === 1 ? docs[0]!.to : []);
  const [klass, setKlass] = useState("");
  const st = replay(book, c.on);
  const holders = [...currentOwners(st)];
  const people = to === "all" ? holders : to === "some" ? who : [];
  const logins = new Set(book.logins ?? []);
  const reach = book.holders.filter((h) => people.includes(h.id) && logins.has(h.id) && h.email);
  const [tell, setTell] = useState(c.live);
  return (
    <Dialog title={docs.length === 1 ? `Share ${docs[0]!.name}` : `Share ${docs.length} documents`} onClose={onClose}>
      <Pick label="Who sees it on their page" wide value={to} set={setTo} options={[["none", "Nobody"], ["all", "Every holder and interest owner"], ["some", "Only these"]]} />
      {to === "some" && (
        <>
          <div className="lrgrid">
            <HolderPick label="Add a holder" book={book} value="" set={(id) => id && setWho([...new Set([...who, id])])} />
            <Pick
              label="Or everyone in a class"
              value={klass}
              set={(k) => {
                setKlass("");
                setWho([...new Set([...who, ...outstanding(st).filter((s) => s.classId === k).map((s) => s.holderId)])]);
              }}
              options={[["", "Pick a class"], ...book.classes.map((k) => [k.id, k.name] as const)]}
            />
          </div>
          <div className="lrchips">
            {who.map((id) => (
              <button key={id} type="button" title="Take off" onClick={() => setWho(who.filter((x) => x !== id))}>
                {nameOf(book, id)} ×
              </button>
            ))}
          </div>
        </>
      )}
      {to !== "none" && (
        <>
          <p className="lrdim">
            {N(people.length)} {people.length === 1 ? "person" : "people"}, {N(reach.length)} with a login. Anyone else sees it once they have a login or a link to their page.
          </p>
          {c.live && <Tick label={`Email the ${N(reach.length)} with a login that it is there`} on={tell && reach.length > 0} set={setTell} />}
        </>
      )}
      <footer>
        <button
          type="button"
          className="primary"
          disabled={to === "some" && !who.length}
          onClick={() => {
            c.change((b) => ({ ...b, docs: b.docs!.map((d) => (ids.includes(d.id) ? { ...d, share: to, to: to === "some" ? who : [] } : d)) }), docs.map((d) => d.name).join(", ").slice(0, 200), to === "none" ? "No longer shared" : `Shared with ${to === "all" ? "every holder" : who.map((i) => nameOf(book, i)).join("; ").slice(0, 300)}`);
            if (tell && to !== "none" && reach.length)
              void (async () => {
                for (let i = 0; i < reach.length; i += 20) {
                  const no = await c.note(reach.slice(i, i + 20).map((h) => ({ to: h.email, subject: `${book.company.name} shared ${docs.length === 1 ? docs[0]!.name : `${docs.length} documents`}`, text: `${h.name},\n\n${book.company.name} has put ${docs.length === 1 ? "a document" : "documents"} on your page:\n${docs.map((d) => `- ${d.name}`).join("\n")}` })));
                  if (no) return c.say(no);
                }
                c.say(`Shared, and ${reach.length} emailed.`);
              })();
            else c.say(to === "none" ? "Taken off their pages." : "Shared. It is on their pages now.");
            onClose();
          }}
        >
          {to === "none" ? "Stop sharing" : "Share"}
        </button>
      </footer>
    </Dialog>
  );
}

// ---------- Keystone ----------

export function Keystone({ c }: { c: Ctx }) {
  const rooms = c.book.rooms ?? [];
  const [open, setOpen] = useState<string | null>(c.aim.room ?? (rooms.length === 1 ? rooms[0]!.id : null));
  const [name, setName] = useState("");
  const r = rooms.find((x) => x.id === open);
  if (r) return <RoomView c={c} r={r} onBack={() => setOpen(null)} />;
  return (
    <section>
      <div className="lrhead">
        <h1>{KEYSTONE} data room</h1>
      </div>
      <p className="lrdim">A room holds the documents you pick, for the people you invite. They sign in with their email and a code, accept your terms, and you see what they open.</p>
      <div className="lrcards">
        {rooms.map((x) => (
          <button key={x.id} type="button" className="lritem" onClick={() => setOpen(x.id)}>
            <b>{x.name}</b>
            <span>
              {x.open ? "Open" : "Closed"}. {x.items.length} documents, {x.guests.length} guests, {x.questions.filter((q) => !q.answer).length} questions to answer
            </span>
          </button>
        ))}
      </div>
      <div className="panel lrcard">
        <h2>Build a data room</h2>
        <Text label="Name" value={name} set={setName} placeholder="Tilden package" />
        <div className="lracts">
          <button
            type="button"
            className="primary"
            disabled={!name.trim()}
            onClick={() => {
              const x = newRoom(name.trim());
              c.change((b) => ({ ...b, rooms: [...(b.rooms ?? []), x] }), x.name, "Built a data room");
              setOpen(x.id);
            }}
          >
            Build it
          </button>
        </div>
      </div>
    </section>
  );
}

type Part = "documents" | "guests" | "questions" | "activity" | "settings";
function RoomView({ c, r, onBack }: { c: Ctx; r: Room; onBack: () => void }) {
  const { book, on } = c;
  const [part, setPart] = useState<Part>("documents");
  const [adding, setAdding] = useState<string | null>(null);
  const [guest, setGuest] = useState<Guest | null>(null);
  const [peek, setPeek] = useState(false);
  const [sure, setSure] = useState(false);
  const change = (x: Partial<Room>, what: string) => c.change((b) => ({ ...b, rooms: b.rooms!.map((q) => (q.id === r.id ? { ...q, ...x } : q)) }), r.name, what);
  const parts = [...new Set([...ROOM_FOLDERS, ...r.items.map((i) => i.folder)])];
  const docs = new Map((book.docs ?? []).map((d) => [d.id, d]));
  const who = (id: string) => {
    const g = r.guests.find((x) => x.id === id);
    return g ? g.name || g.email : "A guest since removed";
  };
  const waiting = r.questions.filter((q) => !q.answer).length;
  const seen = roomFor(book, r);
  const DID = { enter: "Came in", agree: "Accepted the terms", doc: "Opened", ask: "Asked" } as const;
  return (
    <section>
      <button type="button" className="lrback" onClick={onBack}>
        Every data room
      </button>
      <div className="lrhead">
        <h1>
          {KEYSTONE}: {r.name} <Tag kind={r.open ? "good" : "soft"}>{r.open ? "Open" : "Closed"}</Tag>
        </h1>
        <div className="lracts">
          <button type="button" className={r.open ? "" : "primary"} onClick={() => change({ open: !r.open }, r.open ? "Closed the room to every guest" : "Opened the room")}>
            {r.open ? "Close the room" : "Open the room"}
          </button>
          <button type="button" onClick={() => setPeek(true)}>
            See it as a guest
          </button>
          <button type="button" onClick={() => c.go("reports", { report: "rooms" })}>
            Report
          </button>
        </div>
      </div>
      <div className="lrchips" role="group" aria-label="Part of the room">
        {([["documents", `Documents (${r.items.length})`], ["guests", `Guests (${r.guests.length})`], ["questions", waiting ? `Questions (${waiting} to answer)` : "Questions"], ["activity", "Activity"], ["settings", "Welcome and terms"]] as [Part, string][]).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={part === k} className={part === k ? "on" : ""} onClick={() => setPart(k)}>
            {l}
          </button>
        ))}
      </div>
      {part === "documents" &&
        parts.map((f) => (
          <div key={f} className="panel lrcard">
            <h2>{f}</h2>
            {r.items.filter((i) => i.folder === f).map((i) => {
              const d = docs.get(i.docId);
              return d ? (
                <div key={i.docId} className="lrrow">
                  <b>{d.name}</b>
                  <span>
                    {d.date}, {d.versions[0] ? fileSize(d.versions[0].size) : ""}
                  </span>
                  <button type="button" onClick={() => d.versions[0] && void c.files.open(d.versions[0].id, d.versions[0].file)}>
                    Open
                  </button>
                  <select aria-label={`Move ${d.name}`} value={f} onChange={(e) => change({ items: r.items.map((x) => (x.docId === i.docId ? { ...x, folder: e.target.value } : x)) }, `Moved ${d.name} to ${e.target.value}`)}>
                    {parts.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                  <button type="button" onClick={() => change({ items: r.items.filter((x) => x.docId !== i.docId) }, `Took ${d.name} out of the room`)}>
                    Take out
                  </button>
                </div>
              ) : null;
            })}
            <button type="button" onClick={() => setAdding(f)}>
              Put documents here
            </button>
          </div>
        ))}
      {part === "guests" && (
        <div className="panel lrcard">
          <h2>Guests</h2>
          {!r.guests.length && <Empty>Nobody is invited yet.</Empty>}
          {r.guests.length > 0 && (
            <div className="lrscroll">
              <table className="grid">
                <thead>
                  <tr>
                    <th>Guest</th>
                    <th>Company</th>
                    <th>Sees</th>
                    <th>Until</th>
                    <th>Accepted terms</th>
                    <th className="n">Visits</th>
                    <th className="n">Files opened</th>
                    <th>Last in</th>
                  </tr>
                </thead>
                <tbody>
                  {interest(r).map((x) => (
                    <tr key={x.guest.id}>
                      <td>
                        <button type="button" className="lrlink" onClick={() => setGuest({ ...x.guest })}>
                          {x.guest.name || x.guest.email}
                        </button>
                      </td>
                      <td>{x.guest.company}</td>
                      <td>
                        {x.guest.folders.length ? `${x.guest.folders.length} folders` : "Everything"}
                        {x.guest.download ? ", may download" : ""}
                      </td>
                      <td>{x.guest.until && x.guest.until < on ? <Tag kind="soft">Ended {x.guest.until}</Tag> : x.guest.until || "It closes"}</td>
                      <td>{x.guest.agreed}</td>
                      <td className="n">{x.visits || ""}</td>
                      <td className="n">{x.files || ""}</td>
                      <td>{x.last.slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button type="button" className="primary" onClick={() => setGuest(newGuest({ until: addDays(on, 60) }))}>
            Invite someone
          </button>
        </div>
      )}
      {part === "questions" && (
        <div className="panel lrcard">
          <h2>Questions</h2>
          {!r.questions.length && <Empty>None yet.</Empty>}
          {[...r.questions].reverse().map((q) => (
            <Answer key={q.id} q={q} who={who(q.guestId)} save={(answer, everyone) => change({ questions: r.questions.map((x) => (x.id === q.id ? { ...x, answer, everyone } : x)) }, `Answered ${who(q.guestId)}: ${answer.slice(0, 100)}`)} />
          ))}
        </div>
      )}
      {part === "activity" && (
        <div className="panel lrcard">
          <h2>Activity</h2>
          {!r.log.length && <Empty>Nobody has been in yet.</Empty>}
          <ol className="lrtimeline">
            {[...r.log].reverse().slice(0, 300).map((e, i) => (
              <li key={i}>
                <time>{e.at.slice(0, 16).replace("T", " ")}</time>
                <b>{who(e.guestId)}</b> {DID[e.do].toLowerCase()} {e.do === "enter" ? "" : e.what}
              </li>
            ))}
          </ol>
        </div>
      )}
      {part === "settings" && (
        <Settings
          r={r}
          save={(x) => (change(x, "Changed the welcome or the terms"), c.say("Saved."))}
          extra={
            <>
              <Tick label="Delete this data room. The documents stay in the library." on={sure} set={setSure} />
              <button type="button" className="danger" disabled={!sure} onClick={() => (c.change((b) => ({ ...b, rooms: b.rooms!.filter((x) => x.id !== r.id) }), r.name, "Deleted the data room"), onBack())}>
                Delete the room
              </button>
            </>
          }
        />
      )}
      {adding && <PutIn c={c} r={r} folder={adding} save={(ids) => (change({ items: [...r.items.filter((i) => !ids.includes(i.docId)), ...ids.map((docId) => ({ docId, folder: adding }))] }, `Put ${ids.map((i) => (c.book.docs ?? []).find((d) => d.id === i)?.name ?? "a document").join(", ")} in ${adding}`), setAdding(null))} onClose={() => setAdding(null)} />}
      {guest && <GuestDialog c={c} r={r} g={guest} parts={parts} change={change} onClose={() => setGuest(null)} />}
      {peek && (
        <Dialog title="What a guest sees" onClose={() => setPeek(false)} wide>
          <RoomPage view={{ name: seen.name, company: seen.company, terms: seen.terms, agreed: true, download: true, until: "", welcome: seen.welcome, documents: seen.documents, questions: seen.questions.filter((q) => q.everyone).map((q) => ({ ...q, mine: false })) }} />
        </Dialog>
      )}
    </section>
  );
}
function Answer({ q, who, save }: { q: Room["questions"][number]; who: string; save: (a: string, everyone: boolean) => void }) {
  const [text, setText] = useState(q.answer);
  const [all, setAll] = useState(q.everyone);
  return (
    <div className="lrset">
      <p>
        <time>{q.at.slice(0, 10)}</time>
        <b>{who}</b>
      </p>
      <p className="lrbody">{q.text}</p>
      <Field label="Answer" wide>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Tick label="Show the question and answer to every guest, without saying who asked" on={all} set={setAll} />
      <button type="button" className={q.answer ? "" : "primary"} disabled={!text.trim() || (text.trim() === q.answer && all === q.everyone)} onClick={() => save(text.trim(), all)}>
        {q.answer ? "Change the answer" : "Answer"}
      </button>
    </div>
  );
}
function Settings({ r, save, extra }: { r: Room; save: (x: Partial<Room>) => void; extra: React.ReactNode }) {
  const [x, setX] = useState({ name: r.name, welcome: r.welcome, terms: r.terms });
  return (
    <div className="panel lrcard">
      <h2>Welcome and terms</h2>
      <Text label="Name" wide value={x.name} set={(name) => setX({ ...x, name })} />
      <Field label="Welcome, at the top of the room" wide>
        <textarea rows={3} value={x.welcome} onChange={(e) => setX({ ...x, welcome: e.target.value })} />
      </Field>
      <Field label="Terms each guest accepts before anything shows. Leave empty for none." wide hint="A starting point. Have counsel read it, or point to the confidentiality agreement you signed.">
        <textarea rows={6} value={x.terms} onChange={(e) => setX({ ...x, terms: e.target.value })} />
      </Field>
      <div className="lracts">
        <button type="button" className="primary" disabled={!x.name.trim()} onClick={() => save({ ...x, name: x.name.trim() })}>
          Save
        </button>
      </div>
      {extra}
    </div>
  );
}
function PutIn({ c, r, folder, save, onClose }: { c: Ctx; r: Room; folder: string; save: (ids: string[]) => void; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const inside = new Set(r.items.filter((i) => i.folder === folder).map((i) => i.docId));
  const list = (c.book.docs ?? []).filter((d) => !inside.has(d.id)).sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  return (
    <Dialog title={folder} onClose={onClose}>
      <FileButton
        many
        disabled={busy}
        onFiles={(fs) =>
          void (async () => {
            setBusy(true);
            try {
              for (const f of fs) {
                const d = newDoc(stem(f.name), "Other", await c.files.put(f));
                c.change((b) => ({ ...b, docs: [...(b.docs ?? []), d] }), d.name, "Stored for a data room");
                setSel((s) => [...s, d.id]);
              }
            } catch (e) {
              setWhy(e instanceof Error ? e.message : "That file could not be stored.");
            }
            setBusy(false);
          })()
        }
      >
        {busy ? "Storing…" : "Add new files"}
      </FileButton>
      <Why>{why}</Why>
      <h3>Or from the library</h3>
      {!list.length && <Empty>Every document is already here.</Empty>}
      {list.map((d) => (
        <Tick
          key={d.id}
          label={
            <>
              {d.name} <span className="lrdim">{d.folder}</span>
            </>
          }
          on={sel.includes(d.id)}
          set={(x) => setSel(x ? [...sel, d.id] : sel.filter((i) => i !== d.id))}
        />
      ))}
      <footer>
        <button type="button" className="primary" disabled={!sel.length} onClick={() => save(sel)}>
          Put {sel.length || ""} in
        </button>
      </footer>
    </Dialog>
  );
}
function GuestDialog({ c, r, g, parts, change, onClose }: { c: Ctx; r: Room; g: Guest; parts: string[]; change: (x: Partial<Room>, what: string) => void; onClose: () => void }) {
  const old = r.guests.some((x) => x.id === g.id);
  const [x, setX] = useState(g);
  const [some, setSome] = useState(g.folders.length > 0);
  const [tell, setTell] = useState(c.live && !old);
  const [why, setWhy] = useState("");
  const set = (y: Partial<Guest>) => setX({ ...x, ...y });
  return (
    <Dialog title={old ? g.name || g.email : "Invite someone"} onClose={onClose}>
      <div className="lrgrid">
        <Text label="Email" type="email" value={x.email} set={(email) => set({ email })} hint="They sign in with this" />
        <Text label="Name" value={x.name} set={(name) => set({ name })} />
        <Text label="Company" value={x.company} set={(company) => set({ company })} />
        <Text label="Until" type="date" value={x.until} set={(until) => set({ until })} hint="Empty: until the room closes" />
      </div>
      <Tick label="Files may be downloaded. Otherwise they only open on screen, which slows copying but cannot prevent it." on={x.download} set={(download) => set({ download })} />
      <Tick label="Only some folders" on={some} set={setSome} />
      {some && (
        <fieldset className="lrset">
          <legend>Folders they see</legend>
          {parts.map((p) => (
            <Tick key={p} label={p} on={x.folders.includes(p)} set={(on) => set({ folders: on ? [...x.folders, p] : x.folders.filter((f) => f !== p) })} />
          ))}
        </fieldset>
      )}
      {c.live && <Tick label="Email them how to sign in" on={tell} set={setTell} />}
      {!r.open && <p className="lrdim">The room is closed, so they see nothing until you open it.</p>}
      <Why>{why}</Why>
      <footer>
        <button
          type="button"
          className="primary"
          onClick={() => {
            const email = x.email.trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setWhy("Give a working email address.");
            if (r.guests.some((q) => q.id !== x.id && q.email.toLowerCase() === email.toLowerCase())) return setWhy("That address is already invited.");
            if (some && !x.folders.length) return setWhy("Pick at least one folder.");
            const n = { ...x, email, folders: some ? x.folders : [], invited: x.invited || today() };
            change({ guests: old ? r.guests.map((q) => (q.id === n.id ? n : q)) : [...r.guests, n] }, old ? `Changed ${n.name || n.email}'s access` : `Invited ${n.name || n.email}`);
            if (tell) void c.note([{ to: email, subject: `${c.book.company.name}: ${r.name} data room`, text: `${n.name ? `${n.name},\n\n` : ""}${c.book.company.name} has invited you to the data room "${r.name}". Sign in with this email address and the code we send you.` }]).then((no) => c.say(no ?? "Invited, and emailed."));
            onClose();
          }}
        >
          {old ? "Save" : "Invite"}
        </button>
        {old && (
          <button type="button" className="danger" onClick={() => (change({ guests: r.guests.filter((q) => q.id !== x.id) }, `Removed ${x.name || x.email}`), onClose())}>
            Remove
          </button>
        )}
      </footer>
    </Dialog>
  );
}
