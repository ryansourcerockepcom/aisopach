// Meetings and written consents: who may vote and how many votes they have, whether there is a quorum, and what passed.

import { capTable, replay } from "./ledger.ts";
import type { Choice, Ledgerbook, Meeting, Proposal } from "./model.ts";

export interface Tally {
  proposal: Proposal;
  for: number;
  against: number;
  abstain: number;
  /** Percent of the basis (votes cast, or votes entitled) in favor. */
  share: number;
  passed: boolean;
}
export interface Result {
  entitled: number;
  present: number;
  /** Percent present. */
  turnout: number;
  quorum: boolean;
  voters: { holderId: string; votes: number }[];
  tallies: Tally[];
}
export function result(book: Ledgerbook, m: Meeting): Result {
  const cap = capTable(book, replay(book, m.record));
  const voters = cap.rows.filter((r) => r.votes > 0).map((r) => ({ holderId: r.holderId, votes: r.votes }));
  const entitled = cap.votes;
  const present = voters.filter((v) => m.ballots[v.holderId]).reduce((a, v) => a + v.votes, 0);
  const turnout = entitled ? (present / entitled) * 100 : 0;
  // A written consent has no quorum: what counts is the share of everything entitled to vote.
  const quorum = m.kind === "consent" || turnout >= m.quorum;
  const tallies = m.proposals.map((proposal) => {
    const sum = (c: Choice) => voters.reduce((a, v) => a + (m.ballots[v.holderId]?.choices[proposal.id] === c ? v.votes : 0), 0);
    const yes = sum("for");
    const against = sum("against");
    const over = m.kind === "consent" || proposal.basis === "outstanding" ? entitled : yes + against;
    const share = over ? (yes / over) * 100 : 0;
    // "50" means more than half; any other figure means at least that much.
    const enough = proposal.need === 50 ? share > 50 : share >= proposal.need - 1e-9;
    return { proposal, for: yes, against, abstain: sum("abstain"), share, passed: quorum && yes > 0 && enough };
  });
  return { entitled, present, turnout, quorum, voters, tallies };
}
