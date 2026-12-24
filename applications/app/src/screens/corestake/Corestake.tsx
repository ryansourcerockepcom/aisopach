// Corestake: a private company's ownership record and everything done with it. The same frame as Forecast (top bar, side
// menu, status bar), in violet. This file is that frame: which company is open, keeping it saved, taking in what holders
// send back, and bringing together the work of two people in one company at once.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { boxDrop, boxGet, boxPut } from "../../corestake/filebox.ts";
import { today } from "../../corestake/dates.ts";
import { demoBook, isDemo } from "../../corestake/demo.ts";
import { type ImportPlan, planImport, readCsv, templateCsv } from "../../corestake/files.ts";
import { failed, post } from "../../corestake/ledger.ts";
import { roomFor } from "../../corestake/library.ts";
import { mergeBooks } from "../../corestake/merge.ts";
import type { ProjectValue } from "../../corestake/modeling.ts";
import { type Company, type Ledgerbook, newBook, newId } from "../../corestake/model.ts";
import { packetFor, pageHolders, takeIn } from "../../corestake/portal.ts";
import { clearInbox, deleteBook, deskDo, dropFile, fetchBook, fileLink, getFile, inbox, inviteAll, myDesk, onServer, pushPages, pushRooms, putFile, saveBook } from "../../corestake/server.ts";
import { openTodos } from "../../corestake/resolutions.ts";
import { isOpenService, queueRows } from "../../corestake/services.ts";
import { forget, keep, type Kept, kept, readBook } from "../../corestake/store.ts";
import { download, mayExport, showIn } from "../../exportgate.ts";
import { ApiError, LIVE, me } from "../../live/api.ts";
import type { Session } from "../../live/auth.ts";
import { type Look, LOOKS, pickLook, readLook } from "../../look.ts";
import { loadIndex } from "../../projects.ts";
import { isZip, readXlsx } from "../../xlsxread.ts";
import { Disclaimer, PrintDisclaimer } from "../Disclaimer.tsx";
import { HelpPanel } from "../HelpPanel.tsx";
import { Palette, type PaletteItem } from "../Palette.tsx";
import { AccountButton, Brand, HelpButton, useHelp } from "../TopBar.tsx";
import { Banks } from "./Banks.tsx";
import { CapTables } from "./CapTables.tsx";
import { BackOffice, Everywhere, Team } from "./Desk.tsx";
import { Interests } from "./Interests.tsx";
import { Documents, Keystone } from "./Library.tsx";
import { Messages } from "./Messages.tsx";
import { Distributions, Votes } from "./Money.tsx";
import { People } from "./People.tsx";
import { FileSigned, Resolutions } from "./Resolutions.tsx";
import { LedgerTab, Securities, Transfers } from "./Securities.tsx";
import { Modeling, Overview, Reports, Setup } from "./Tools.tsx";
import { type Aim, type Ctx, Dialog, Empty, KEYSTONE, N, Pick, PRODUCT, type Tab, Text, Why } from "./ui.tsx";

type Item<T> = [T, string, string];
const NAV: { group: string; items: Item<Tab>[] }[] = [
  { group: "Company", items: [["overview", "Overview", "What needs you, and who owns it"], ["holders", "Holders", "Everyone with a stake, their details and their login"], ["messages", "Messages", "Write to holders and answer them"], ["votes", "Votes", "Meetings and written consents"], ["resolutions", "Resolutions and filings", "Decide it, sign it, file it, and what to do next"]] },
  { group: "Ownership", items: [["cap", "Cap tables", "By holder, class, series or property, on any date"], ["securities", "Securities", "Stock, preferred, options, warrants, SAFEs, notes"], ["interests", "Oil and gas interests", "Working, royalty, override, net profits, reversionary"], ["banks", "Banks and loans", "Lenders, borrowing base, covenants, accounts"]] },
  { group: "Back office", items: [["desk", "Requests", "Everything holders ask for, assigned to agents"], ["transfers", "Transfers", "The checks before a transfer is registered"], ["distributions", "Distributions", "Dividends and payments to owners"]] },
  { group: "Documents", items: [["docs", "Documents", "Corporate records, shared with holders"], ["rooms", `${KEYSTONE} data room`, "Rooms for buyers, lenders and investors"]] },
  { group: "Answers", items: [["reports", "Reports", "Every report, for any date"], ["modeling", "Modeling", "Value, rounds and exits"], ["ledger", "Ledger", "Every entry, sealed in order"]] },
];
const FOOT: Item<Tab>[] = [["setup", "Setup", "Company details, classes, plans and legends"]];
type Place = "companies" | "queue" | "team";
const PLACES: Item<Place>[] = [["companies", "Companies", "Every company you keep, and new ones"], ["queue", "All requests", "One queue across every company"], ["team", "Agents", "Who works your requests"]];
const TITLE = Object.fromEntries([...NAV.flatMap((g) => g.items), ...FOOT].map(([k, l]) => [k, l])) as Record<Tab, string>;

type Sync = "" | "saving" | "saved" | "offline" | "conflict" | "full";
const SAYS: Record<Sync, string> = { "": "", saving: "Saving…", saved: "Saved", offline: "Not saved to the server yet", conflict: "Not saved", full: "This browser has no room left: download the record from Reports" };
const SAVE_AFTER = 1500;
const INBOX_EVERY = 60_000;
const WHO = "aisopach-forecast/who";
/** File types a browser shows safely; anything else is saved instead. */
const SHOWS = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/plain)$/;

/** Projects in Forecast that have been valued on this computer. */
function valued(): ProjectValue[] {
  return loadIndex(localStorage).list.flatMap((p) => {
    const s = p.summary;
    return s && Number.isFinite(s.pv1p) ? [{ id: p.id, name: p.name, pv1p: s.pv1p, pv2p: s.pv2p ?? s.pv1p, at: String(s.at ?? "") }] : [];
  });
}
/** "jane.doe@x.com" reads as Jane Doe until they set a name. */
const nameFrom = (email: string) => email.split("@")[0]!.split(/[._-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

export function CorestakeScreen({ session, onBack, onAccount, onModules }: { session: Session | null; /** Back to Forecast; left out where the account does not have it. */ onBack?: () => void; onAccount?: () => void; onModules?: () => void }) {
  const server = LIVE && !!session;
  // Records are filed by person, so nothing shows until it is known who this is.
  const [who, setWho] = useState<{ id: string; email?: string | null } | null>(server ? null : { id: "" });
  const [why, setWhy] = useState("");
  const [list, setList] = useState<Kept[]>([]);
  const [book, setBook] = useState<Ledgerbook | null>(null);
  const [place, setPlace] = useState<Place>("companies");
  const [tab, setTab] = useState<Tab>("overview");
  const [aim, setAim] = useState<Aim>({});
  const [visit, setVisit] = useState(0);
  const [sync, setSync] = useState<Sync>("");
  const [toast, setToast] = useState("");
  const [look, setLook] = useState<Look>(readLook);
  const [finding, setFinding] = useState(false);
  const [on] = useState(() => today());
  const [projects] = useState(valued);
  const help = useHelp();

  const ref = useRef<Ledgerbook | null>(null);
  /** The company as the server last had it: what two people's changes are compared with. */
  const base = useRef<Ledgerbook | null>(null);
  const desk = useRef<{ owner?: string; edits: boolean }>({ edits: true });
  const ver = useRef(0);
  const dirty = useRef(false);
  const timer = useRef(0);
  const running = useRef<Promise<boolean> | null>(null);
  const stuck = useRef(false);
  /** Pages and rooms as last sent, so that only what changed goes up again. */
  const sent = useRef(new Map<string, string>());
  /** The server's name for the company that is open. */
  const sid = () => (desk.current.owner ? `${desk.current.owner}.${ref.current?.id}` : (ref.current?.id ?? ""));

  useEffect(() => {
    if (!server || !session) return;
    me(session).then(
      (m) => setWho({ id: m.userId, email: session?.who()?.email }),
      (e: Error) => setWhy(e.message),
    );
  }, [server, session]);
  const refresh = useCallback(async () => {
    if (!who) return;
    const here = kept(localStorage, who.id);
    setList(here);
    if (!server || !session) return;
    try {
      const there = await onServer(session);
      for (const s of there) if (s.deleted && !s.owner && here.some((k) => k.id === s.id)) forget(localStorage, who.id, s.id);
      const mine = kept(localStorage, who.id);
      setList(
        [
          ...mine,
          ...there
            .filter((s) => !s.deleted && (s.owner || !mine.some((k) => k.id === s.id)))
            .map((s): Kept => ({ id: s.id, name: s.name, updated: new Date(s.savedAt * 1000).toISOString(), version: 0, dirty: false, ...(s.owner ? { owner: s.owner, desk: s.desk, edits: s.edits } : {}) })),
        ].sort((a, b) => b.updated.localeCompare(a.updated)),
      );
    } catch {
      // Offline: what is here is still listed.
    }
  }, [who, server, session]);
  useEffect(() => void refresh(), [refresh]);
  // An invitation to someone's desk: app.aisopach.com/corestake?desk=CODE.
  useEffect(() => {
    const code = new URLSearchParams(location.search).get("desk");
    if (!code || !who || !session || !server) return;
    history.replaceState(null, "", location.pathname);
    deskDo(session, { do: "join", code }).then(
      () => {
        setPlace("queue");
        setToast("You are on the desk. Every company you work on is in your list.");
        void refresh();
      },
      (e: Error) => setWhy(e.message),
    );
  }, [who, session, server, refresh]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setFinding((f) => !f);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const online = (b: Ledgerbook | null): b is Ledgerbook => server && !!session && !!b && !isDemo(b);
  const stash = (b: Ledgerbook) => {
    // Another company's record is never left behind in this browser.
    if (desk.current.owner) return;
    if (!keep(localStorage, who?.id ?? "", b, { version: ver.current, dirty: dirty.current }) && !online(b)) setSync("full");
  };

  /** Holders' pages and data rooms follow the record. What cannot be sent now is tried again with the next save. */
  const publish = async (b: Ledgerbook, id: string) => {
    if (!session) return;
    const logins = new Set(b.logins ?? []);
    const pages = pageHolders(b).map((h) => ({ holder: h.id, packet: packetFor(b, h, today()), login: logins.has(h.id) ? h.email : "" }));
    const fresh = pages.filter((p) => sent.current.get(p.holder) !== JSON.stringify(p));
    for (let i = 0; i < fresh.length; i += 50) {
      const some = fresh.slice(i, i + 50);
      await pushPages(session, id, some).then(() => some.forEach((p) => sent.current.set(p.holder, JSON.stringify(p))), () => {});
    }
    if (b.rooms) {
      const rooms = b.rooms.map((r) => roomFor(b, r));
      const now = JSON.stringify(rooms);
      if (sent.current.get("rooms") !== now) await pushRooms(session, id, rooms).then(() => sent.current.set("rooms", now), (e: Error) => setToast(`The data rooms were not updated: ${e.message}`));
    }
  };
  /** Someone else saved first: their changes and these are put together. False when a person has to choose. */
  const together = async (id: string): Promise<boolean> => {
    const was = base.current;
    const mine = ref.current;
    if (!session || !was || !mine) return false;
    const got = await fetchBook(session, id);
    if (ref.current?.id !== got.book.id) return false;
    const both = mergeBooks(was, ref.current, got.book);
    if ("why" in both) return false;
    ref.current = both;
    base.current = got.book;
    ver.current = got.version;
    setBook(both);
    stash(both);
    return true;
  };

  /** One save at a time; when something changed while it ran, another follows. */
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    if (running.current) await running.current;
    const first = ref.current;
    if (!online(first) || !session) return false;
    if (stuck.current) return false;
    if (!dirty.current && ver.current > 0) return true;
    const id = sid();
    const go = (async () => {
      setSync("saving");
      try {
        for (let tries = 0; ; tries++) {
          const b = ref.current;
          if (!b || b.id !== first.id) return true;
          try {
            const s = await saveBook(session, id, b, ver.current, queueRows(b));
            if (ref.current?.id !== b.id) return true;
            ver.current = s.version;
            base.current = b;
            dirty.current = ref.current !== b;
            stash(ref.current);
            setSync(dirty.current ? "saving" : "saved");
            if (dirty.current) timer.current = window.setTimeout(() => void flush(), SAVE_AFTER);
            await publish(b, id);
            return true;
          } catch (e) {
            if (!(e instanceof ApiError && e.status === 409) || tries > 3 || !(await together(id))) throw e;
          }
        }
      } catch (e) {
        if (e instanceof ApiError && (e.status === 409 || e.status === 410)) {
          stuck.current = true;
          setSync("conflict");
        } else {
          setSync("offline");
          if (e instanceof ApiError && e.status === 403) setToast(e.message);
        }
        return false;
      }
    })();
    running.current = go;
    const ok = await go;
    running.current = null;
    return ok;
  }, [session, who]);

  const put = (b: Ledgerbook) => {
    if (b === ref.current) return;
    if (!desk.current.edits) {
      setToast("You can look at this company but not change it. Ask its owner to make you an agent.");
      return;
    }
    ref.current = b;
    dirty.current = true;
    setBook(b);
    stash(b);
    if (online(b) && !stuck.current) {
      setSync("saving");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_AFTER);
    }
  };
  const start = (b: Ledgerbook, version: number, isDirty: boolean, from: Ledgerbook | null = null, on: { owner?: string; edits: boolean } = { edits: true }) => {
    ref.current = b;
    base.current = from;
    desk.current = on;
    ver.current = version;
    dirty.current = isDirty;
    stuck.current = false;
    sent.current.clear();
    setSync("");
    setBook(b);
    setTab("overview");
    setAim({});
    stash(b);
    window.scrollTo(0, 0);
    if (isDirty && online(b)) void flush();
  };
  const open = async (id: string, owner?: string, to?: { tab: Tab; aim: Aim }) => {
    if (!who) return;
    if (ref.current) await close();
    setWhy("");
    const local = owner ? null : readBook(localStorage, who.id, id);
    const row = kept(localStorage, who.id).find((k) => k.id === id);
    if (!server || !session || (local && isDemo(local))) {
      if (local) start(local, 0, false);
    } else
      try {
        const got = await fetchBook(session, owner ? `${owner}.${id}` : id);
        if (local && row?.dirty && row.version === got.version) start(local, row.version, true, got.book);
        else if (local && row?.dirty) {
          // Changed here and on another computer since: the person says which one goes on.
          start(local, row.version, false);
          dirty.current = true;
          stuck.current = true;
          setSync("conflict");
        } else start(got.book, got.version, false, got.book, { ...(owner ? { owner } : {}), edits: !owner || !!list.find((k) => k.id === id && k.owner === owner)?.edits });
      } catch (e) {
        if (local) start(local, row?.version ?? 0, !!row?.dirty || !row?.version);
        else return setWhy(e instanceof Error ? e.message : "It could not be opened.");
      }
    if (to && ref.current) {
      setTab(to.tab);
      setAim(to.aim);
    }
  };
  const close = async () => {
    // The save finishes first, so that the copy here is marked with the version the server gave it.
    if (dirty.current) await flush();
    window.clearTimeout(timer.current);
    ref.current = null;
    dirty.current = false;
    setSync("");
    setBook(null);
    void refresh();
  };
  // Leaving the screen saves what is waiting.
  useEffect(
    () => () => {
      if (dirty.current) void flush();
      window.clearTimeout(timer.current);
    },
    [flush],
  );

  // What holders did on their pages, and what other agents changed, comes in when the company opens and every minute after.
  const bookId = book?.id;
  useEffect(() => {
    if (!bookId || !session || !online(ref.current)) return;
    let live = true;
    const pull = async () => {
      if (stuck.current || document.hidden) return;
      // Anything a lost connection left unsaved goes up now.
      if (dirty.current && !timer.current) await flush();
      try {
        const id = sid();
        const got = await inbox(session, id);
        if (!live || ref.current?.id !== bookId) return;
        if (got.version > ver.current && !dirty.current) {
          const theirs = await fetchBook(session, id);
          if (!live || ref.current?.id !== bookId || dirty.current) return;
          ref.current = theirs.book;
          base.current = theirs.book;
          ver.current = theirs.version;
          setBook(theirs.book);
          stash(theirs.book);
        }
        if (!got.events.length || !desk.current.edits) return;
        const next = takeIn(ref.current, got.events);
        const fresh = next !== ref.current;
        put(next);
        // Cleared only once they are safely in the saved record.
        if (await flush()) await clearInbox(session, id, got.events.map((e) => e.id));
        if (fresh && got.events.some((e) => e.do !== "open" && e.do !== "enter" && e.do !== "doc" && e.do !== "read")) setToast(got.events.some((e) => "paper" in e && e.do === "sign") ? "Someone signed. It is in the record." : "Holders have been in touch. What they sent is in the record.");
      } catch {
        // Tried again in a minute.
      }
    };
    void pull();
    const t = window.setInterval(() => void pull(), INBOX_EVERY);
    const back = () => void pull();
    window.addEventListener("online", back);
    return () => {
      live = false;
      window.clearInterval(t);
      window.removeEventListener("online", back);
    };
  }, [bookId, session]);

  const typed = localStorage.getItem(WHO);
  const mineToo = !desk.current.owner;
  const by = typed || book?.desk?.agents.find((a) => a.id === who?.id)?.name || who?.email || "You";
  // The people on the owner's desk are the agents requests can go to.
  useEffect(() => {
    if (!bookId || !session || !who || !online(ref.current) || desk.current.owner) return;
    myDesk(session).then(
      ({ agents }) => {
        const b = ref.current;
        if (!b || b.id !== bookId) return;
        const had = b.desk?.agents ?? [];
        const now = [{ id: who.id, name: typed || had.find((a) => a.id === who.id)?.name || b.company.contact.split(",")[0] || "Owner" }, ...agents.filter((a) => a.role === "agent").map((a) => ({ id: a.id, name: had.find((x) => x.id === a.id)?.name ?? nameFrom(a.email) }))];
        if (JSON.stringify(now) !== JSON.stringify(had)) put({ ...b, desk: { auto: b.desk?.auto ?? false, second: b.desk?.second ?? false, agents: now } });
      },
      () => {},
    );
  }, [bookId, session, who]);

  const ctx: Ctx | null = book && {
    book,
    on,
    by,
    session,
    live: online(book),
    sid,
    me: who?.id || (book.desk?.agents[0]?.id ?? ""),
    mine: mineToo,
    projects,
    change: (f, about, what) => {
      const b = ref.current;
      if (!b) return;
      const n = f(b);
      const at = new Date().toISOString();
      put({ ...n, updated: at, activity: about && what ? [...n.activity, { at, by, about, what }] : n.activity });
    },
    post: (acts) => {
      const b = ref.current;
      if (!b) return "No company is open.";
      if (!desk.current.edits) return "You can look at this company but not change it.";
      const r = post(b, acts, by);
      if (failed(r)) return r.why;
      put(r);
      return null;
    },
    replace: put,
    flush,
    go: (t, a = {}) => {
      setTab(t);
      setAim(a);
      setVisit((n) => n + 1);
      window.scrollTo(0, 0);
    },
    aim,
    say: setToast,
    files: {
      put: async (f) => {
        const id = newId("f");
        const b = ref.current;
        if (online(b) && session) {
          if (!ver.current && !(await flush())) throw new Error("The company has to be saved before files can go in. See the top of the page.");
          await putFile(session, sid(), id, f);
        } else await boxPut(id, f);
        return { id, file: f.name, type: f.type || "application/octet-stream", size: f.size, at: new Date().toISOString(), by };
      },
      open: async (id, name, save) => {
        if (!mayExport()) return;
        // The tab opens on the press itself: a browser blocks one that opens after a wait.
        const w = save ? null : window.open("about:blank");
        if (w) w.opener = null;
        try {
          if (online(ref.current) && session) {
            const url = await fileLink(session, sid(), id);
            if (w) w.location.href = url;
            else location.assign(url);
            return;
          }
          const b = await boxGet(id);
          if (!b) throw new Error(isDemo(ref.current!) ? "This company is made up, so there is no file behind that name." : "That file is not in this browser.");
          if (w && SHOWS.test(b.type)) showIn(w, b);
          else {
            w?.close();
            download(name, new Uint8Array(await b.arrayBuffer()), b.type || "application/octet-stream");
          }
        } catch (e) {
          w?.close();
          setToast(e instanceof Error ? e.message : "That file could not be opened.");
        }
      },
      get: async (id) => {
        if (online(ref.current) && session) return getFile(session, sid(), id);
        const b = await boxGet(id);
        if (!b) throw new Error("That file is not in this browser.");
        return new Uint8Array(await b.arrayBuffer());
      },
      drop: async (id) => {
        if (online(ref.current) && session) await dropFile(session, sid(), id);
        else await boxDrop(id);
      },
    },
    note: async (emails) => {
      const b = ref.current;
      if (!online(b) || !session) return "Nothing was emailed: this company is only in this browser.";
      if (!(await flush())) return "Nothing was emailed: the company has to be saved first.";
      try {
        const out = await inviteAll(session, sid(), b.company.contactEmail, emails);
        const no = out.filter((o) => !o.sent).map((o) => o.to);
        return no.length ? `The email did not go to ${no.join(", ")}.` : null;
      } catch (e) {
        return e instanceof Error ? e.message : "The email did not go.";
      }
    },
  };
  const keepMine = () => {
    const b = ref.current;
    if (!b) return;
    if (!desk.current.owner) forget(localStorage, who?.id ?? "", b.id);
    start({ ...b, id: newId("lr"), company: { ...b.company, name: `${b.company.name} (my copy)` } }, 0, true);
    setToast("Your version is saved as a separate company.");
  };
  const takeTheirs = async () => {
    const b = ref.current;
    if (!b || !session) return;
    try {
      const got = await fetchBook(session, sid());
      start(got.book, got.version, false, got.book, desk.current);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        if (!desk.current.owner) forget(localStorage, who?.id ?? "", b.id);
        dirty.current = false;
        void close();
        setWhy("That company was deleted on another computer.");
      } else setToast("The newest copy could not be reached. Try again.");
    }
  };
  const gone = async () => {
    const b = ref.current;
    if (!b) return;
    window.clearTimeout(timer.current);
    if (running.current) await running.current;
    try {
      if (online(b) && session && ver.current > 0) await deleteBook(session, b.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return setToast("It could not be deleted. Try again.");
    }
    dirty.current = false;
    forget(localStorage, who?.id ?? "", b.id);
    void close();
  };

  const count: Partial<Record<Tab, number>> = book
    ? {
        desk: (book.service ?? []).filter(isOpenService).length,
        transfers: book.requests.filter((r) => r.status !== "done" && r.status !== "rejected").length,
        resolutions: (book.resolutions ?? []).filter((r) => r.status === "signing").length + openTodos(book).filter(({ t }) => t.due && t.due <= on).length,
        messages: book.inquiries.filter((q) => !q.closed).length,
        rooms: (book.rooms ?? []).reduce((a, r) => a + r.questions.filter((q) => !q.answer).length, 0),
      }
    : {};
  const find = useMemo((): PaletteItem[] => {
    const out: PaletteItem[] = [];
    if (book) {
      for (const [k, label, hint] of [...NAV.flatMap((g) => g.items), ...FOOT]) out.push({ id: `tab:${k}`, group: "Screens", label, hint, run: () => ctx?.go(k) });
      for (const h of book.holders) out.push({ id: `h:${h.id}`, group: "Holders", label: h.name, hint: h.email, run: () => ctx?.go("holders", { holder: h.id }) });
      for (const p of book.properties ?? []) out.push({ id: `p:${p.id}`, group: "Properties", label: p.name, hint: p.place, run: () => ctx?.go("interests", { property: p.id }) });
      for (const r of book.resolutions ?? []) out.push({ id: `r:${r.id}`, group: "Resolutions", label: r.title, hint: r.no, run: () => ctx?.go("resolutions", { resolution: r.id }) });
      for (const d of book.docs ?? []) out.push({ id: `d:${d.id}`, group: "Documents", label: d.name, hint: d.folder, run: () => ctx?.go("docs") });
    }
    for (const k of list) out.push({ id: `c:${k.owner ?? ""}${k.id}`, group: "Companies", label: k.name, hint: k.desk ?? "", run: () => void open(k.id, k.owner) });
    return out;
  }, [book, list, who]);

  const item = <T extends string>([k, label, hint]: Item<T>, at: T | null, go: (k: T) => void, n = 0) => (
    <li key={k}>
      <button type="button" className={at === k ? "on" : ""} aria-current={at === k ? "page" : undefined} title={hint} onClick={() => go(k)}>
        <span>{label}</span>
        {n ? <span className="count">{n}</span> : null}
        <small>{hint}</small>
      </button>
    </li>
  );
  return (
    <div className="shell lrshell">
      <Palette open={finding} onClose={() => setFinding(false)} items={find} />
      <HelpPanel open={help.open} view={help.view} setView={help.setView} onClose={help.close} session={session} screen="corestake" screenLabel={`${PRODUCT}: ${book ? TITLE[tab] : place}`} />
      <a className="skip" href="#content">
        Skip to the page
      </a>
      <header className="top">
        <Brand product={PRODUCT} onClick={onModules} />
        <nav className="crumbs" aria-label="Where you are">
          {book ? (
            <>
              <button type="button" className="link" onClick={() => void close()} title="Every company you keep here">
                Companies
              </button>
              <span className="sep" aria-hidden="true">
                ›
              </span>
              <label className="projectpick" title="The company open now">
                <span className="sr">Company</span>
                <select
                  value={`${desk.current.owner ?? ""}.${book.id}`}
                  onChange={(e) => {
                    if (e.target.value === "+") return void close().then(() => setPlace("companies"));
                    const k = list.find((x) => `${x.owner ?? ""}.${x.id}` === e.target.value);
                    if (k) void open(k.id, k.owner);
                  }}
                >
                  {!list.some((k) => k.id === book.id) && <option value={`${desk.current.owner ?? ""}.${book.id}`}>{book.company.name}</option>}
                  {list.map((k) => (
                    <option key={`${k.owner ?? ""}.${k.id}`} value={`${k.owner ?? ""}.${k.id}`}>
                      {k.id === book.id ? book.company.name : k.name}
                    </option>
                  ))}
                  <option value="+">Add a company…</option>
                </select>
              </label>
              <span className="sep" aria-hidden="true">
                ›
              </span>
              <b className="where">{TITLE[tab]}</b>
            </>
          ) : (
            <b>{PLACES.find((p) => p[0] === place)![1]}</b>
          )}
        </nav>
        <button type="button" className="findbtn" onClick={() => setFinding(true)} title="Find a holder, a company or a screen (Ctrl+K)">
          <span aria-hidden="true">⌕</span>
          <span className="findtext">Find a holder, company or screen</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="topright">
          {sync && (
            <span className={`lrsync ${sync}`} role="status">
              {SAYS[sync]}
            </span>
          )}
          {onBack && (
            <button type="button" className="helpbtn" onClick={onBack} title="Back to your reserves projects">
              Forecast
            </button>
          )}
          <HelpButton onClick={() => help.show()} />
          {onAccount && <AccountButton onClick={onAccount} />}
          <details className="viewmenu">
            <summary title="How it looks">
              View <span aria-hidden="true">▾</span>
            </summary>
            <div className="viewlist" role="menu">
              {LOOKS.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="menuitemradio"
                  aria-checked={look === k}
                  onClick={() => {
                    pickLook(k);
                    setLook(k);
                  }}
                >
                  {look === k ? "✓ " : ""}
                  {label}
                </button>
              ))}
            </div>
          </details>
        </div>
      </header>
      <div className="body">
        <nav className="side" aria-label="Sections">
          {book ? (
            <>
              {NAV.map((g) => (
                <div key={g.group} className="navgroup">
                  <p className="navhead">{g.group}</p>
                  <ul>{g.items.map((i) => item(i, tab, (k) => ctx?.go(k), count[i[0]]))}</ul>
                </div>
              ))}
              <div className="navgroup foot-nav">
                <ul>{FOOT.map((i) => item(i, tab, (k) => ctx?.go(k)))}</ul>
              </div>
            </>
          ) : (
            <div className="navgroup">
              <p className="navhead">{PRODUCT}</p>
              <ul>{PLACES.map((i) => item(i, place, setPlace))}</ul>
            </div>
          )}
        </nav>
        <div className="main">
          <main className="page lr" id="content" tabIndex={-1}>
            {sync === "conflict" && (
              <div className="lralert" role="alert">
                <p>
                  <b>Someone else changed the same thing in this company.</b> Open the newest copy, or keep what you have here as a separate company. Nothing is overwritten.
                </p>
                <button type="button" className="primary" onClick={() => void takeTheirs()}>
                  Open the newest copy
                </button>
                <button type="button" onClick={keepMine}>
                  Keep mine as a copy
                </button>
              </div>
            )}
            {toast && (
              <div className="lrtoast" role="status">
                {toast}
              </div>
            )}
            <Why>{why}</Why>
            {!ctx ? (
              who ? (
                place === "queue" ? (
                  <Everywhere session={server ? session : null} list={list} who={who.id} on={on} open={(id, owner, request) => void open(id, owner, { tab: "desk", aim: request ? { request } : {} })} />
                ) : place === "team" ? (
                  <Team session={server ? session : null} say={setToast} onChange={() => void refresh()} />
                ) : (
                  <Home list={list} open={(id, owner) => void open(id, owner)} make={(b) => start(b, 0, !isDemo(b))} by={typed || "You"} on={on} />
                )
              ) : (
                !why && <Empty>Opening…</Empty>
              )
            ) : (
              <>
                {isDemo(ctx.book) && <p className="lrnote">This is a made-up company to look around in. It stays in this browser, and none of its messages are sent.</p>}
                {!desk.current.edits && <p className="lrnote">You can look at this company but not change it.</p>}
                {!ctx.book.classes.length && !["setup", "interests", "banks", "docs", "rooms", "resolutions"].includes(tab) && (
                  <div className="lrnote lrfirst">
                    <p>
                      <b>First, add a class of {ctx.book.company.tax === "partnership" ? "units" : "stock"}.</b> Shares, transfers and votes all need one.
                    </p>
                    <button type="button" className="primary" onClick={() => ctx.go("setup")}>
                      Go to Setup
                    </button>
                  </div>
                )}
                <FileSigned c={ctx} get={() => ref.current ?? ctx.book} edits={desk.current.edits} />
                <div className="lrbodywrap" key={`${tab}${visit}`}>
                  {tab === "overview" && <Overview c={ctx} />}
                  {tab === "cap" && <CapTables c={ctx} />}
                  {tab === "holders" && <People c={ctx} />}
                  {tab === "securities" && <Securities c={ctx} />}
                  {tab === "interests" && <Interests c={ctx} />}
                  {tab === "banks" && <Banks c={ctx} />}
                  {tab === "desk" && <BackOffice c={ctx} />}
                  {tab === "transfers" && <Transfers c={ctx} />}
                  {tab === "distributions" && <Distributions c={ctx} />}
                  {tab === "votes" && <Votes c={ctx} />}
                  {tab === "messages" && <Messages c={ctx} get={() => ref.current ?? ctx.book} />}
                  {tab === "resolutions" && <Resolutions c={ctx} get={() => ref.current ?? ctx.book} />}
                  {tab === "docs" && <Documents c={ctx} />}
                  {tab === "rooms" && <Keystone c={ctx} />}
                  {tab === "reports" && <Reports c={ctx} />}
                  {tab === "modeling" && <Modeling c={ctx} />}
                  {tab === "ledger" && <LedgerTab c={ctx} />}
                  {tab === "setup" && <Setup c={ctx} onDelete={mineToo ? () => void gone() : undefined} />}
                </div>
              </>
            )}
            <Disclaimer />
            <PrintDisclaimer />
          </main>
          <footer className="foot">
            {book && (
              <>
                <span className="cell">{N(book.holders.length)} holders</span>
                <span className="cell">{N(book.entries.length)} ledger entries</span>
                <span className="cell">As of {on}</span>
                {count.desk ? (
                  <button type="button" className="cell link" onClick={() => ctx?.go("desk")}>
                    {count.desk} request{count.desk === 1 ? "" : "s"} open
                  </button>
                ) : null}
              </>
            )}
            <span className="cell grow">{PRODUCT} is software for a company keeping its own ownership record. It is not a registered transfer agent, broker or law firm.</span>
          </footer>
        </div>
      </div>
    </div>
  );
}

function Home({ list, open, make, by, on }: { list: Kept[]; open: (id: string, owner?: string) => void; make: (b: Ledgerbook) => void; by: string; on: string }) {
  const [name, setName] = useState("");
  const [tax, setTax] = useState<Company["tax"]>("corporation");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [why, setWhy] = useState("");
  const named = name.trim();
  const blank = () => newBook(named, tax, new Date().toISOString());
  const read = async (f: File) => {
    setWhy("");
    if (f.size > 20 * 1024 * 1024) return setWhy("That file is over 20 MB. Save just the cap table sheet and try again.");
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const tables = isZip(bytes) ? (await readXlsx(bytes)).map((s) => s.rows.map((r) => [...r])) : [readCsv(new TextDecoder().decode(bytes))];
      const base = named ? blank() : newBook(f.name.replace(/\.[^.]+$/, ""), tax, new Date().toISOString());
      // The first sheet that reads as a list of positions is the one.
      const tries = tables.map((t) => planImport(base, t, by, on));
      setPlan(tries.find((t) => t.book) ?? tries.find((t) => t.rows.length) ?? tries[0] ?? null);
    } catch {
      setWhy("That file could not be read. Send an Excel workbook (.xlsx) or a CSV file.");
    }
  };
  return (
    <div className="lrhome">
      <div className="lrhead">
        <h1>Companies</h1>
      </div>
      {list.length > 0 && (
        <section className="panel">
          <h2>Open a company</h2>
          <div className="lrcards">
            {list.map((k) => (
              <button key={`${k.owner ?? ""}${k.id}`} type="button" className="lritem" onClick={() => open(k.id, k.owner)}>
                <b>{k.name}</b>
                <span>
                  {k.owner ? `For ${k.desk}${k.edits ? "" : ", to look at only"}. ` : ""}Changed {k.updated.slice(0, 10)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="panel lrcard">
        <h2>Add a company</h2>
        <div className="lrgrid">
          <Text label="Legal name" wide value={name} set={setName} placeholder="Red Mesa Energy, Inc." />
          <Pick label="Taxed as" value={tax} set={setTax} options={[["corporation", "Corporation"], ["partnership", "Partnership (most LLCs and LPs)"]]} />
        </div>
        <div className="lracts">
          <button type="button" className="primary" disabled={!named} onClick={() => make(blank())}>
            Start empty
          </button>
          <label className="lrfile button">
            Bring in a spreadsheet
            <input
              type="file"
              accept=".xlsx,.csv,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f && mayExport()) void read(f);
              }}
            />
          </label>
          <button type="button" onClick={() => download("cap-table-template.csv", templateCsv(), "text/csv")}>
            Template
          </button>
          <button type="button" onClick={() => make(demoBook(on))}>
            Look around a demo
          </button>
        </div>
        <Why>{why}</Why>
        <p className="lrdim">A spreadsheet needs a holder and a quantity on each row. Class, certificate number, price, dates, vesting and contact details are read when they are there, under most of the headings other software exports.</p>
      </section>
      {plan && (
        <Dialog title={plan.book ? `Bring in ${N(plan.rows.length)} positions` : "This file needs a fix first"} onClose={() => setPlan(null)} wide>
          {plan.problems.length > 0 && (
            <>
              <p>Nothing has been brought in. Fix these in the file and pick it again:</p>
              <ul className="lrnotes">
                {plan.problems.slice(0, 30).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              {plan.problems.length > 30 && <p>And {plan.problems.length - 30} more.</p>}
            </>
          )}
          {plan.book && (
            <>
              <p>
                {N(plan.newHolders.length)} holders and {plan.newClasses.length === 1 ? "one class" : `${plan.newClasses.length} classes`} ({plan.newClasses.join(", ")}). Check the first rows:
              </p>
              <div className="lrscroll">
                <table className="grid">
                  <thead>
                    <tr>
                      <th>Holder</th>
                      <th>Security</th>
                      <th>Number</th>
                      <th className="n">Quantity</th>
                      <th className="n">Price</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.slice(0, 15).map((r) => (
                      <tr key={r.line}>
                        <td>{r.holder}</td>
                        <td>{r.security}</td>
                        <td>{r.no || "Next number"}</td>
                        <td className="n">{N(r.qty)}</td>
                        <td className="n">{r.price}</td>
                        <td>{r.date}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="lrdim">Preferred classes start with a one times preference and no conversion. Set their terms in Setup.</p>
              <footer>
                <button type="button" className="primary" onClick={() => make(plan.book!)}>
                  Bring them in
                </button>
              </footer>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}
