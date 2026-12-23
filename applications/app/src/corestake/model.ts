// Corestake: what a company's ownership record is made of.
//
// The ledger is a list of entries that is only ever added to. Nobody's balance is stored: every position, certificate
// and total is worked out by replaying the entries (ledger.ts), as of any date. A mistake is put right by voiding the
// entry with a reason, so both the mistake and the correction stay on the record. Each entry is sealed with the hash of
// the one before it, so a change made to an old entry shows.
//
// Holders, transfer requests, distributions, votes and messages sit beside the ledger. Full tax identification numbers
// are never kept here: only the form on file, its date and the last four digits.

export type HolderKind = "individual" | "joint" | "entity" | "trust" | "retirement";
export type Relationship = "founder" | "director" | "officer" | "employee" | "advisor" | "investor" | "partner" | "other";
export type TaxForm = "none" | "w9" | "w8";

export interface Address {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}
export interface Holder {
  id: string;
  /** The registration, exactly as it reads on the certificate. */
  name: string;
  kind: HolderKind;
  relationship: Relationship;
  email: string;
  phone: string;
  address: Address;
  /** null: not known. */
  accredited: boolean | null;
  accreditedOn: string;
  /** Controls, is controlled by, or is under common control with the company (Rule 144's volume limits). */
  affiliate: boolean;
  tax: { form: TaxForm; on: string; last4: string };
  /** Said yes to notices by email. Everyone else gets letters. */
  eConsent: boolean;
  /** The last sign of life: a reply, a vote, a cashed payment, a page opened. */
  lastContact: string;
  /** Mail or email came back. */
  undeliverable: boolean;
  deceased: boolean;
  tags: string[];
  notes: string;
  added: string;
}

export type ClassKind = "common" | "preferred" | "units" | "profits";
export interface ShareClass {
  id: string;
  name: string;
  /** Certificate prefix: CS, PA, UA. */
  prefix: string;
  kind: ClassKind;
  /** null: no limit (many LLC agreements set none). */
  authorized: number | null;
  par: number;
  votes: number;
  /** Preferred: what each share cost, how many times it comes back first, and in what order (higher is paid first). */
  issuePrice: number;
  liqMultiple: number;
  seniority: number;
  participating: boolean;
  /** Total a participating share can take, as a multiple of its issue price; 0: no cap. */
  capMultiple: number;
  convertsTo: string;
  ratio: number;
  /** Profits interests share only in value above this much a unit. */
  threshold: number;
}
export interface Plan {
  id: string;
  name: string;
  classId: string;
  reserved: number;
}
export interface Legend {
  id: string;
  name: string;
  text: string;
}
export interface Vesting {
  start: string;
  months: number;
  cliff: number;
  /** Months between vesting dates after the cliff. */
  every: number;
}

/** Fields every entry carries; the ledger fills in all but the date. */
export interface EntryBase {
  id: string;
  seq: number;
  /** The date it takes effect, and the moment it was written down. */
  date: string;
  at: string;
  by: string;
  memo?: string;
  prev: string;
  hash: string;
}
export type Form = "book" | "cert";
/** A new piece of paper (or book entry) coming out of an entry. */
export interface NewSec {
  secId: string;
  no: string;
}
export type Action =
  | {
      type: "issue";
      sec: NewSec;
      holderId: string;
      classId: string;
      qty: number;
      price: number;
      form: Form;
      legends: string[];
      /** Reg D 506(b), Rule 701, and so on. */
      exemption: string;
      approved: string;
      planId?: string;
      vesting?: Vesting;
      /** When the holding period began, when that is earlier than the issue date. */
      acquired?: string;
    }
  | {
      type: "grant";
      sec: NewSec;
      holderId: string;
      kind: "iso" | "nso" | "warrant" | "rsu";
      classId: string;
      qty: number;
      strike: number;
      expires: string;
      approved: string;
      planId?: string;
      vesting?: Vesting;
      /** Fair value of one option on the grant date, for the stock compensation expense. */
      fairValue?: number;
    }
  | {
      type: "note";
      sec: NewSec;
      holderId: string;
      kind: "safe" | "note";
      amount: number;
      /** 0: no cap. */
      cap: number;
      discount: number;
      rate: number;
      matures: string;
      approved: string;
    }
  | { type: "transfer"; secId: string; qty: number; to: string; sec: NewSec; balance?: NewSec; form: Form; reason: string; price: number; legends: string[]; tacks: boolean; requestId?: string }
  | { type: "cancel"; secId: string; qty: number; balance?: NewSec; reason: string }
  | { type: "repurchase"; secId: string; qty: number; price: number; balance?: NewSec }
  | { type: "convert"; secId: string; qty: number; classId: string; newQty: number; sec: NewSec; balance?: NewSec; form: Form; legends: string[] }
  | { type: "exercise"; secId: string; qty: number; sec: NewSec; form: Form; legends: string[]; paid: number }
  | { type: "replace"; secId: string; sec: NewSec; form: Form; reason: string }
  | { type: "split"; classId: string; num: number; den: number }
  | { type: "authorize"; classId: string; authorized: number | null; approved: string }
  | { type: "pool"; planId: string; reserved: number; approved: string }
  | { type: "legend"; secId: string; legends: string[]; basis: string; instructedBy: string }
  | { type: "stop"; secId: string; reason: string }
  | { type: "unstop"; secId: string; reason: string }
  | { type: "leave"; secId: string }
  | { type: "void"; entryId: string; reason: string };
export type Entry = EntryBase & Action;

export type RequestStatus = "received" | "review" | "approved" | "rejected" | "done";
export interface TransferRequest {
  id: string;
  no: number;
  received: string;
  secId: string;
  qty: number;
  toId: string;
  reason: string;
  price: number;
  status: RequestStatus;
  /** What has to be true before a transfer is registered (requests.ts), ticked off with who and when. */
  checks: Record<string, { by: string; at: string } | undefined>;
  rejectWhy: string;
  rejectCure: string;
  closed: string;
  entryId?: string;
  notes: string;
}

export type PayStatus = "due" | "sent" | "cleared" | "returned";
export interface Payment {
  holderId: string;
  qty: number;
  gross: number;
  withheld: number;
  why: string;
  net: number;
  status: PayStatus;
  ref: string;
  on: string;
}
export interface Distribution {
  id: string;
  name: string;
  classIds: string[];
  /** dividend: 1099-DIV. return: return of capital. partner: a partnership or LLC distribution (Schedule K-1). */
  kind: "dividend" | "return" | "partner";
  record: string;
  pay: string;
  approved: string;
  perUnit: number;
  payments: Payment[];
  /** Fixed: the holders and amounts no longer change. */
  declared: boolean;
}

export type Choice = "for" | "against" | "abstain";
export interface Proposal {
  id: string;
  title: string;
  text: string;
  /** Of the votes cast, or of everything entitled to vote. */
  basis: "cast" | "outstanding";
  /** Share needed, 50 = more than half. */
  need: number;
}
export interface Ballot {
  at: string;
  by: "holder" | "company";
  choices: Record<string, Choice>;
}
export interface Meeting {
  id: string;
  title: string;
  kind: "meeting" | "consent";
  record: string;
  date: string;
  place: string;
  quorum: number;
  proposals: Proposal[];
  ballots: Record<string, Ballot>;
  closed: boolean;
}

export type Channel = "email" | "letter";
export type MessageState = "queued" | "sent" | "failed" | "opened" | "answered" | "printed";
export interface Delivery {
  holderId: string;
  channel: Channel;
  state: MessageState;
  at: string;
  /** Why it failed. */
  error?: string;
  opened?: string;
  /** The holder said they received and read it. */
  acknowledged?: string;
}
export interface Message {
  id: string;
  created: string;
  subject: string;
  body: string;
  template: string;
  audience: string;
  /** Ask the holder to confirm they read it. */
  ack: boolean;
  /** Attach the holder's statement on their page. */
  statement: boolean;
  meetingId?: string;
  distributionId?: string;
  deliveries: Delivery[];
}

export interface Inquiry {
  id: string;
  holderId: string;
  received: string;
  /** What was asked, which sets how many business days there are to answer (compliance.ts). */
  kind: string;
  text: string;
  source: "page" | "email" | "phone" | "letter";
  replies: { at: string; by: string; text: string }[];
  closed: string;
}

/** Changes to anything that is not a ledger entry: who changed what, from and to. */
export interface Activity {
  at: string;
  by: string;
  what: string;
  about: string;
}

export interface Company {
  name: string;
  /** corporation: dividends and 1099s. partnership: an LLC or LP taxed as one, distributions and K-1s. */
  tax: "corporation" | "partnership";
  type: string;
  state: string;
  formed: string;
  address: Address;
  contact: string;
  contactEmail: string;
  contactPhone: string;
  /** Files reports with the SEC (sets Rule 144's holding period). */
  reporting: boolean;
  totalAssets: number;
  /** People allowed to direct legend changes and transfers. */
  authorized: string[];
}
/** What the company is worth, for value per share: AIsopach Forecast projects, plus everything else. */
export interface Worth {
  projectIds: string[];
  /** Use proved, or proved plus probable. */
  set: "1P" | "2P";
  /** Share of the PV10 counted, percent. */
  weight: number;
  otherAssets: number;
  debt: number;
}

export interface Ledgerbook {
  v: 1;
  id: string;
  company: Company;
  classes: ShareClass[];
  plans: Plan[];
  legends: Legend[];
  holders: Holder[];
  entries: Entry[];
  requests: TransferRequest[];
  distributions: Distribution[];
  meetings: Meeting[];
  messages: Message[];
  inquiries: Inquiry[];
  activity: Activity[];
  worth: Worth;
  updated: string;
  /** Things holders sent from their pages that are already in here, so none is taken in twice. */
  taken?: string[];
}

export const RESTRICTED: Legend = {
  id: "restricted",
  name: "Restricted securities",
  text: "THE SECURITIES REPRESENTED HEREBY HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933, AS AMENDED, OR ANY STATE SECURITIES LAWS, AND MAY NOT BE SOLD OR TRANSFERRED UNLESS REGISTERED OR AN EXEMPTION FROM REGISTRATION IS AVAILABLE.",
};
export const AGREEMENT: Legend = {
  id: "agreement",
  name: "Transfer restrictions in an agreement",
  text: "THE SECURITIES REPRESENTED HEREBY ARE SUBJECT TO RESTRICTIONS ON TRANSFER, INCLUDING A RIGHT OF FIRST REFUSAL, SET OUT IN AN AGREEMENT WITH THE COMPANY. A COPY IS AVAILABLE FROM THE COMPANY ON REQUEST AND WITHOUT CHARGE.",
};
export const AFFILIATE: Legend = {
  id: "affiliate",
  name: "Held by an affiliate",
  text: "THE SECURITIES REPRESENTED HEREBY ARE HELD BY A PERSON WHO MAY BE AN AFFILIATE OF THE COMPANY AND MAY BE SOLD ONLY IN COMPLIANCE WITH RULE 144 OR UNDER AN EFFECTIVE REGISTRATION STATEMENT.",
};

export const NO_ADDRESS: Address = { street: "", city: "", state: "", zip: "", country: "US" };
let count = 0;
/** A short id that is new in this book: letters, digits and dashes, so the server accepts it in a path. */
export function newId(prefix: string): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 12) : `${Date.now().toString(36)}${(count++).toString(36)}`;
  return `${prefix}-${r}`;
}

export function newHolder(name: string, more: Partial<Holder> = {}): Holder {
  return {
    id: newId("h"),
    name,
    kind: "individual",
    relationship: "investor",
    email: "",
    phone: "",
    address: { ...NO_ADDRESS },
    accredited: null,
    accreditedOn: "",
    affiliate: false,
    tax: { form: "none", on: "", last4: "" },
    eConsent: false,
    lastContact: "",
    undeliverable: false,
    deceased: false,
    tags: [],
    notes: "",
    added: "",
    ...more,
  };
}
export function newClass(name: string, prefix: string, kind: ClassKind, more: Partial<ShareClass> = {}): ShareClass {
  return {
    id: newId("c"),
    name,
    prefix,
    kind,
    authorized: null,
    par: 0,
    votes: kind === "profits" ? 0 : 1,
    issuePrice: 0,
    liqMultiple: 1,
    seniority: kind === "preferred" ? 1 : 0,
    participating: false,
    capMultiple: 0,
    convertsTo: "",
    ratio: 1,
    threshold: 0,
    ...more,
  };
}
export function newBook(name: string, tax: Company["tax"], at: string): Ledgerbook {
  return {
    v: 1,
    id: newId("lr"),
    company: {
      name,
      tax,
      type: tax === "corporation" ? "Corporation" : "Limited liability company",
      state: "",
      formed: "",
      address: { ...NO_ADDRESS },
      contact: "",
      contactEmail: "",
      contactPhone: "",
      reporting: false,
      totalAssets: 0,
      authorized: [],
    },
    classes: [],
    plans: [],
    legends: [RESTRICTED, AGREEMENT, AFFILIATE],
    holders: [],
    entries: [],
    requests: [],
    distributions: [],
    meetings: [],
    messages: [],
    inquiries: [],
    activity: [],
    worth: { projectIds: [], set: "1P", weight: 100, otherAssets: 0, debt: 0 },
    updated: at,
  };
}
