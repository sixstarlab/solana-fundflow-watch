// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Encode } from '../base58';

/**
 * SPL GOVERNANCE (REALMS) ACCOUNTS, decoded from the program's borsh layouts in
 * solana-labs/solana-program-library governance/program/src/state (read 2026-11-06; seeds re-read at master
 * 264ca72de06b0c2b45c0b15d298000fe3f82db2e on 2026-12-10):
 *
 *   enums.rs GovernanceAccountType: ProposalTransactionV2 13, ProposalV2 14. ProposalState: Draft 0, SigningOff 1,
 *     Voting 2, Succeeded 3, Executing 4, Completed 5, Cancelled 6, Defeated 7, ExecutingWithErrors 8, Vetoed 9.
 *   proposal.rs ProposalV2: account_type, governance, governing_token_mint, state, token_owner_record, signatories_count,
 *     signatories_signed_off_count, vote_type, options Vec<ProposalOption>, deny_vote_weight Option<u64>, reserved1,
 *     abstain_vote_weight Option<u64>, start_voting_at Option<i64>, draft_at i64, signing_off_at, voting_at,
 *     voting_at_slot, voting_completed_at, executing_at, closed_at, execution_flags, max_vote_weight, max_voting_time,
 *     vote_threshold, reserved [u8; 64], name, description_link, veto_vote_weight.
 *   proposal_transaction.rs ProposalTransactionV2: account_type, proposal, option_index u8, transaction_index u16,
 *     legacy u32, instructions Vec<{program_id, accounts Vec<{pubkey, is_signer, is_writable}>, data Vec<u8>}>,
 *     executed_at Option<i64>, execution_status u8, reserved_v2 [u8; 8]. Its address is the PDA of
 *     ["governance", proposal, option_index as 1 byte, transaction_index as 2 bytes little-endian].
 *
 * Every read past the end, every tag outside its enum and every length longer than the bytes left throws.
 */

export const SPL_GOVERNANCE_PROGRAM = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw';
export const ACCOUNT_TYPE = { proposalTransactionV2: 13, proposalV2: 14 } as const;
export const PROPOSAL_STATES = ['draft', 'signing off', 'voting', 'passed', 'running', 'done', 'cancelled', 'defeated', 'ran with errors', 'vetoed'] as const;

export class RealmsLayoutError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'RealmsLayoutError';
  }
}

const TEXT_MAX = 2_000;

export class BorshReader {
  private at = 0;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly who: string,
  ) {}
  private need(n: number, what: string): Uint8Array {
    if (n < 0 || this.bytes.length - this.at < n) throw new RealmsLayoutError(`${this.who}: ${what} needs ${n} byte(s) at offset ${this.at}, the data has ${this.bytes.length}`);
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  skip(n: number, what: string): void {
    this.need(n, what);
  }
  u8(what: string): number {
    return this.need(1, what)[0]!;
  }
  u16(what: string): number {
    const b = this.need(2, what);
    return b[0]! | (b[1]! << 8);
  }
  u32(what: string): number {
    const b = this.need(4, what);
    return (b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0;
  }
  u64(what: string): bigint {
    const b = this.need(8, what);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
    return v;
  }
  time(what: string): number {
    let v = this.u64(what);
    if (v >= 1n << 63n) v -= 1n << 64n;
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) throw new RealmsLayoutError(`${this.who}: ${what} is out of range`);
    return Number(v);
  }
  bool(what: string): boolean {
    const v = this.u8(what);
    if (v > 1) throw new RealmsLayoutError(`${this.who}: ${what} is ${v}, not 0 or 1`);
    return v === 1;
  }
  key(what: string): string {
    return base58Encode(this.need(32, what));
  }
  bytesVec(what: string): Uint8Array {
    return Uint8Array.from(this.need(this.u32(`${what} length`), what));
  }
  text(what: string): string {
    const raw = this.need(this.u32(`${what} length`), what);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw).slice(0, TEXT_MAX);
    } catch {
      throw new RealmsLayoutError(`${this.who}: ${what} is not UTF-8`);
    }
  }
  option<T>(what: string, read: () => T): T | null {
    const tag = this.u8(`${what} tag`);
    if (tag === 0) return null;
    if (tag === 1) return read();
    throw new RealmsLayoutError(`${this.who}: ${what} tag is ${tag}, not 0 or 1`);
  }
  vec<T>(what: string, minItem: number, read: (i: number) => T): T[] {
    const n = this.u32(`${what} length`);
    if (n * minItem > this.bytes.length - this.at) throw new RealmsLayoutError(`${this.who}: ${what} claims ${n} item(s), more than the data holds`);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read(i));
    return out;
  }
}

function accountType(r: BorshReader, want: number, who: string): void {
  const t = r.u8('account type');
  if (t !== want) throw new RealmsLayoutError(`${who}: account type ${t} is not ${want}`);
}

function voteThreshold(r: BorshReader, what: string): void {
  const tag = r.u8(`${what} tag`);
  if (tag === 0 || tag === 1) r.u8(`${what} percentage`);
  else if (tag !== 2) throw new RealmsLayoutError(`proposal: ${what} tag is ${tag}, not 0, 1 or 2`);
}

export interface ProposalRead {
  readonly governance: string;
  readonly state: (typeof PROPOSAL_STATES)[number];
  readonly options: readonly { readonly label: string; readonly transactions: number; readonly executed: number; readonly nextIndex: number }[];
  readonly draftAt: number;
  readonly votingCompletedAt: number | null;
  readonly executingAt: number | null;
  readonly name: string;
}

export function decodeProposal(bytes: Uint8Array): ProposalRead {
  const who = 'proposal';
  const r = new BorshReader(bytes, who);
  accountType(r, ACCOUNT_TYPE.proposalV2, who);
  const governance = r.key('governance');
  r.key('governing token mint');
  const stateByte = r.u8('state');
  const state = PROPOSAL_STATES[stateByte];
  if (state === undefined) throw new RealmsLayoutError(`${who}: state ${stateByte} is not one the program has`);
  r.key('token owner record');
  r.u8('signatories count');
  r.u8('signatories signed off count');
  const voteType = r.u8('vote type tag');
  if (voteType === 1) r.skip(4, 'multiple choice settings');
  else if (voteType !== 0) throw new RealmsLayoutError(`${who}: vote type tag is ${voteType}, not 0 or 1`);
  const options = r.vec('options', 19, () => {
    const label = r.text('option label');
    r.u64('option vote weight');
    const result = r.u8('option vote result');
    if (result > 2) throw new RealmsLayoutError(`${who}: option vote result ${result} is not 0, 1 or 2`);
    const executed = r.u16('option transactions executed');
    const transactions = r.u16('option transactions');
    const nextIndex = r.u16('option next transaction index');
    return { label, transactions, executed, nextIndex };
  });
  r.option('deny vote weight', () => r.u64('deny vote weight'));
  r.u8('reserved1');
  r.option('abstain vote weight', () => r.u64('abstain vote weight'));
  r.option('start voting at', () => r.time('start voting at'));
  const draftAt = r.time('draft at');
  r.option('signing off at', () => r.time('signing off at'));
  r.option('voting at', () => r.time('voting at'));
  r.option('voting at slot', () => r.u64('voting at slot'));
  const votingCompletedAt = r.option('voting completed at', () => r.time('voting completed at'));
  const executingAt = r.option('executing at', () => r.time('executing at'));
  r.option('closed at', () => r.time('closed at'));
  const flags = r.u8('execution flags');
  if (flags > 2) throw new RealmsLayoutError(`${who}: execution flags ${flags} is not 0, 1 or 2`);
  r.option('max vote weight', () => r.u64('max vote weight'));
  r.option('max voting time', () => r.u32('max voting time'));
  r.option('vote threshold', () => voteThreshold(r, 'vote threshold'));
  r.skip(64, 'reserved');
  const name = r.text('name');
  r.text('description link');
  r.u64('veto vote weight');
  return { governance, state, options, draftAt, votingCompletedAt, executingAt, name };
}

export interface InstructionRead {
  readonly programId: string;
  readonly accounts: readonly { readonly pubkey: string; readonly isSigner: boolean; readonly isWritable: boolean }[];
  readonly data: Uint8Array;
}

export interface ProposalTransactionRead {
  readonly proposal: string;
  readonly optionIndex: number;
  readonly transactionIndex: number;
  readonly instructions: readonly InstructionRead[];
  readonly executedAt: number | null;
  readonly status: 'none' | 'success' | 'error';
}

const STATUSES = ['none', 'success', 'error'] as const;

export function decodeProposalTransaction(bytes: Uint8Array): ProposalTransactionRead {
  const who = 'proposal transaction';
  const r = new BorshReader(bytes, who);
  accountType(r, ACCOUNT_TYPE.proposalTransactionV2, who);
  const proposal = r.key('proposal');
  const optionIndex = r.u8('option index');
  const transactionIndex = r.u16('transaction index');
  r.u32('legacy hold up time');
  const instructions = r.vec('instructions', 40, () => {
    const programId = r.key('program id');
    const accounts = r.vec('accounts', 34, () => ({ pubkey: r.key('account'), isSigner: r.bool('is signer'), isWritable: r.bool('is writable') }));
    const data = r.bytesVec('data');
    return { programId, accounts, data };
  });
  const executedAt = r.option('executed at', () => r.time('executed at'));
  const s = r.u8('execution status');
  const status = STATUSES[s];
  if (status === undefined) throw new RealmsLayoutError(`${who}: execution status ${s} is not 0, 1 or 2`);
  r.skip(8, 'reserved');
  return { proposal, optionIndex, transactionIndex, instructions, executedAt, status };
}
