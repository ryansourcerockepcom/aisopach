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
  /** Searches made for a holder who could not be reached: when, where, and what came of it. */
  searches?: { on: string; where: string; found: boolean }[];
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
  /** Who owns what in an oil and gas property from this date on: the whole division of interest, replacing the last. */
  | { type: "division"; propertyId: string; interests: Interest[]; reason: string }
  /** The property reached payout on this date, so the after-payout interests take over. */
  | { type: "payout"; propertyId: string; basis: string }
  | { type: "void"; entryId: string; reason: string };
export type Entry = EntryBase & Action;

// ---------- oil and gas interests ----------

/**
 * wi: working interest, pays its share of the costs. royalty: the lease royalty. orri: overriding royalty, carved out of
 * the working interest's revenue and free of cost. npi: a share of the working interest's profit. reversion: a working
 * interest that begins at payout (a back-in).
 */
export type InterestKind = "wi" | "royalty" | "orri" | "npi" | "reversion";
export interface Interest {
  id: string;
  holderId: string;
  kind: InterestKind;
  /** Percent before payout: of costs (wi), of revenue (royalty, orri) or of profit (npi). A reversion has 0. */
  before: number;
  /** Percent after payout. null: the same, except that a working interest gives up its part of any reversion. */
  after: number | null;
  /** wi: its net revenue percent when the documents fix it. null: worked out from the burdens. */
  nri: number | null;
  nriAfter: number | null;
  /** The working interest it comes out of. Empty: all of them, in proportion. */
  from: string;
  /** The assignment or recording it rests on. */
  doc: string;
}
export type PropertyKind = "well" | "unit" | "lease" | "field" | "project";
/** One month of a property's revenue and costs, shared out to its owners when it was posted. */
export interface JointStatement {
  id: string;
  month: string;
  revenue: number;
  costs: number;
  afterPayout: boolean;
  lines: { holderId: string; kind: InterestKind; revenue: number; costs: number; profit: number; net: number }[];
}
/** A well, unit, lease or project with its own table of owners. The owners themselves are on the ledger. */
export interface Property {
  id: string;
  name: string;
  kind: PropertyKind;
  place: string;
  operator: string;
  /** Its project in AIsopach Forecast, when it has one. */
  projectId: string;
  /** What the working interest has to get back before payout; 0: no payout applies. */
  payout: number;
  /** Already recovered when the record began here. */
  recovered: number;
  statements: JointStatement[];
  notes: string;
}
/** A named cap table over some of the classes: one series, one fund, one business line. */
export interface TableDef {
  id: string;
  name: string;
  classIds: string[];
}

// ---------- banks and lenders ----------

export type LoanKind = "rbl" | "revolver" | "term" | "mezz" | "equipment" | "other";
export interface LoanMove {
  id: string;
  date: string;
  kind: "draw" | "repay" | "interest" | "fee";
  amount: number;
  note: string;
}
export interface Covenant {
  id: string;
  name: string;
  test: "min" | "max";
  limit: number;
  /** The latest reading, and when it was taken. null: not tested yet. */
  actual: number | null;
  on: string;
}
export interface Loan {
  id: string;
  lender: string;
  /** The lender's own holdings here (warrants, an override), when it is also a holder. */
  holderId: string;
  contact: string;
  email: string;
  phone: string;
  kind: LoanKind;
  /** 1 is paid first. */
  rank: number;
  commitment: number;
  /** Borrowing base; null: none. */
  base: number | null;
  baseOn: string;
  nextBase: string;
  rate: number;
  /** How the rate is set: "SOFR + 3.50%". */
  rateText: string;
  dayCount: 360 | 365;
  start: string;
  matures: string;
  collateral: string;
  covenants: Covenant[];
  moves: LoanMove[];
  notes: string;
}
export interface BankAccount {
  id: string;
  bank: string;
  name: string;
  last4: string;
  balance: number;
  on: string;
}

// ---------- documents and data rooms ----------

export interface DocFile {
  /** Names the stored file; a new one for every version. */
  id: string;
  file: string;
  type: string;
  size: number;
  at: string;
  by: string;
}
export interface Doc {
  id: string;
  name: string;
  folder: string;
  date: string;
  note: string;
  /** Newest first. */
  versions: DocFile[];
  /** Whose pages it is on: nobody's, every holder's, or these. */
  share: "none" | "all" | "some";
  to: string[];
  /** Who opened it from their page, and when first. */
  opened: Record<string, string>;
}
export interface Guest {
  id: string;
  name: string;
  email: string;
  company: string;
  /** Last day the room opens for them; empty: until it closes. */
  until: string;
  /** false: files open on screen with no download button. */
  download: boolean;
  /** Folders of the room they may see; empty: all of it. */
  folders: string[];
  invited: string;
  agreed: string;
  lastIn: string;
}
export interface RoomEvent {
  at: string;
  guestId: string;
  do: "enter" | "agree" | "doc" | "ask";
  what: string;
}
/** A Keystone data room: some of the documents, laid out for guests who sign in with their email. */
export interface Room {
  id: string;
  name: string;
  welcome: string;
  open: boolean;
  /** Text to accept before anything shows; empty: none. */
  terms: string;
  items: { docId: string; folder: string }[];
  guests: Guest[];
  questions: { id: string; guestId: string; at: string; text: string; answer: string; everyone: boolean }[];
  log: RoomEvent[];
}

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

/** Something a holder asked for, or was asked for on their behalf: any transfer or change a transfer agent handles (services.ts). */
export type ServiceStatus = "received" | "review" | "waiting" | "done" | "refused";
export interface SentFile {
  id: string;
  file: string;
  type: string;
  size: number;
  /** Which of the papers asked for it is. */
  paper: string;
}
export interface ServiceRequest {
  id: string;
  no: number;
  kind: string;
  holderId: string;
  received: string;
  source: "page" | "email" | "phone" | "letter";
  fields: Record<string, string>;
  files: SentFile[];
  status: ServiceStatus;
  /** The agent working on it (an id from `desk`); empty: nobody yet. */
  agent: string;
  urgent: boolean;
  checks: Record<string, { by: string; at: string } | undefined>;
  /** Between the holder and the desk; `inside` notes are never shown to the holder. */
  thread: { at: string; by: string; from: "holder" | "desk"; text: string; inside: boolean }[];
  closed: string;
  outcome: string;
  /** The transfer request it became. */
  transferId?: string;
}
export interface Agent {
  id: string;
  name: string;
}
/** How the back office works this company's requests. */
export interface Desk {
  /** New requests go to whoever has the fewest open. */
  auto: boolean;
  /** Whoever closes a request must be someone other than the last person who checked it. */
  second: boolean;
  agents: Agent[];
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

// ---------- resolutions and corporate filings ----------

/** Who runs the company and may sign for it: directors, managers, general partners and officers. */
export type Role = "director" | "manager" | "partner" | "officer";
export interface Officer {
  id: string;
  name: string;
  email: string;
  role: Role;
  title: string;
  from: string;
  /** Last day in office; empty: still there. */
  until: string;
}
/** How someone signed. link: from an email sent to them. person: on the company's own screen. paper: a scanned page. */
export type SignedBy = "link" | "person" | "paper";
export interface Signer {
  id: string;
  name: string;
  email: string;
  /** director stands for whoever runs the company (its managers or general partners too); holder: a shareholder or member. */
  as: "director" | "holder" | "officer";
  title: string;
  /** Votes held, for a shareholder. */
  votes: number;
  sent: string;
  opened: string;
  signed?: { at: string; how: SignedBy; name: string; /** What they drew: strokes of x,y pairs from 0 to 1000. */ mark: number[][]; /** Who was at the screen, or stored the page. */ by: string; fileId?: string };
  declined?: { at: string; why: string };
}
export interface Decision {
  kind: string;
  fields: Record<string, string>;
}
export interface Todo {
  id: string;
  title: string;
  hint: string;
  /** Empty: no fixed day. */
  due: string;
  paper: string;
  done: { by: string; at: string } | null;
}
/** A resolution, or a paper that follows from one (a certificate, a notice, a state filing), from draft to signed and filed. */
export interface Resolution {
  id: string;
  /** 2026-007 */
  no: string;
  sort: "resolution" | "paper";
  title: string;
  /** What was typed in the box. */
  said: string;
  items: Decision[];
  by: "board" | "holders" | "both";
  /** consent: signed instead of a meeting. meeting: what a meeting decided, signed by its secretary. */
  how: "consent" | "meeting";
  /** The day it takes effect. */
  date: string;
  /** Percent of the votes that has to sign; 50 means more than half. */
  need: number;
  /** Set once someone changed the wording by hand; until then it follows the form. */
  text: string;
  /** Seal of the text, from the moment it went out for signing. */
  hash: string;
  signers: Signer[];
  status: "draft" | "signing" | "adopted" | "cancelled";
  created: string;
  createdBy: string;
  adopted: string;
  todos: Todo[];
  /** The resolution a paper belongs to. */
  parent: string;
  /** Its signed copy among the documents. */
  docId: string;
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
  /** Take off what the loans in the bank section owe as well. */
  loans?: boolean;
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
  // Added after the first version: a record saved before then has none of these.
  tables?: TableDef[];
  properties?: Property[];
  loans?: Loan[];
  accounts?: BankAccount[];
  docs?: Doc[];
  folders?: string[];
  rooms?: Room[];
  service?: ServiceRequest[];
  desk?: Desk;
  officers?: Officer[];
  resolutions?: Resolution[];
  /** The yearly list, ticked off: "2026:annual-report". */
  yearly?: Record<string, { by: string; at: string }>;
  /** Holders with a login of their own: they sign in with their email and a code. */
  logins?: string[];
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
