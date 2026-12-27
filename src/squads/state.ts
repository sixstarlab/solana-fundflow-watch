// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Decode, base58Encode } from '../base58';
import { findProgramAddress } from '../curve';
import { PROGRAMS, type RawInstruction, SolDecodeError, type SquadsAction, decodeInstruction } from '../decode';

/**
 * WHAT SQUADS KEEPS ON THE CHAIN, v4 and v3. Pure: bytes in, typed fields out. Nothing here reads a chain.
 *
 * Layouts, each read from public source:
 *   Squads v4   Squads-Protocol/v4 programs/squads_multisig_program/src/state: multisig.rs, proposal.rs,
 *               vault_transaction.rs, config_transaction.rs, batch.rs, and seeds.rs for the addresses
 *   Squads v3   Squads-Protocol/squads-mpl @ 3440b743 programs/squads-mpl/src: state.rs (Ms, MsTransaction,
 *               MsInstruction) and account.rs (the seeds)
 * Every parser answers null for bytes that do not fit whole. Nothing is ever filled in with a default.
 */

export const SQUADS_V3 = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';

const disc = (name: string): string => createHash('sha256').update(name).digest().subarray(0, 8).toString('hex');
const V4 = { multisig: disc('account:Multisig'), proposal: disc('account:Proposal'), vault: disc('account:VaultTransaction'), config: disc('account:ConfigTransaction'), batch: disc('account:Batch'), batchItem: disc('account:VaultBatchTransaction') } as const;
const V3 = { multisig: disc('account:Ms'), transaction: disc('account:MsTransaction'), instruction: disc('account:MsInstruction') } as const;
const discOf = (b: Uint8Array): string => Buffer.from(b.subarray(0, 8)).toString('hex');

/** A forward reader. A read past the end throws `Short`, which `whole` turns into null. */
class Short extends Error {}
class Reader {
  constructor(
    private readonly b: Buffer,
    private at = 0,
  ) {}
  take(n: number): Buffer {
    if (this.b.length - this.at < n) throw new Short();
    this.at += n;
    return this.b.subarray(this.at - n, this.at);
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  u16(): number {
    return this.take(2).readUInt16LE(0);
  }
  u32(): number {
    return this.take(4).readUInt32LE(0);
  }
  u64(): bigint {
    return this.take(8).readBigUInt64LE(0);
  }
  i64(): bigint {
    return this.take(8).readBigInt64LE(0);
  }
  key(): string {
    return base58Encode(Uint8Array.from(this.take(32)));
  }
  /** A Borsh Vec: its length, then its items. The length is checked against the bytes left before anything is built. */
  list<T>(size: number, read: () => T): T[] {
    const n = this.u32();
    if (n * size > this.b.length - this.at) throw new Short();
    return Array.from({ length: n }, read);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.take(this.u32()));
  }
}

function whole<T>(b: Uint8Array, kind: string, read: (r: Reader) => T | null): T | null {
  if (b.length < 8 || discOf(b) !== kind) return null;
  try {
    return read(new Reader(Buffer.from(b), 8));
  } catch (e) {
    if (e instanceof Short) return null;
    throw e;
  }
}

/** The Vote permission of a v4 member (Initiate 1, Vote 2, Execute 4). */
export const VOTE = 2;

/** A multisig's settings, as far as proposals need them. For v3 every member votes and there is no wait. */
export interface Council {
  /** Which Squads: v3 keeps the approvals needed at or under the number of members by itself (see `after` in judge.ts). */
  readonly squads: 'v4' | 'v3';
  readonly threshold: number;
  readonly timeLock: number;
  readonly voters: readonly string[];
  readonly members: number;
}

export interface MultisigState extends Council {
  readonly configAuthority: string | null;
  /** The number of the newest transaction. */
  readonly newest: bigint;
  /** Transactions up to this one were made before the last change of settings (see `canStillRun`). */
  readonly stale: bigint;
}

export function parseMultisigState(owner: string, b: Uint8Array): MultisigState | null {
  if (owner === PROGRAMS.squadsV4)
    return whole(b, V4.multisig, (r) => {
      r.key();
      const authority = r.key();
      const threshold = r.u16();
      const timeLock = r.u32();
      const newest = r.u64();
      const stale = r.u64();
      if (r.u8() === 1) r.key();
      r.u8();
      const members = r.list(33, () => ({ key: r.key(), votes: (r.u8() & VOTE) !== 0 }));
      return { squads: 'v4' as const, threshold, timeLock, newest, stale, voters: members.filter((m) => m.votes).map((m) => m.key), members: members.length, configAuthority: authority === PROGRAMS.system ? null : authority };
    });
  if (owner === SQUADS_V3)
    return whole(b, V3.multisig, (r) => {
      const threshold = r.u16();
      r.u16();
      const newest = BigInt(r.u32());
      const stale = BigInt(r.u32());
      r.u8();
      r.key();
      r.u8();
      const keys = r.list(32, () => r.key());
      return { squads: 'v3' as const, threshold, timeLock: 0, newest, stale, voters: keys, members: keys.length, configAuthority: null };
    });
  return null;
}

export const STATUSES = ['draft', 'active', 'rejected', 'approved', 'executing', 'executed', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];
const V3_STATUSES: readonly Status[] = ['draft', 'active', 'approved', 'executed', 'rejected', 'cancelled'];

/** The last second a date can hold (ECMAScript time values, 8.64e15 milliseconds), less the longest waiting time that can be added. */
const LAST_SECOND = 8.64e12 - 2 ** 32;

export interface ProposalState {
  readonly multisig: string;
  readonly index: bigint;
  readonly status: Status;
  /** When it took this status, in seconds. Null where Squads does not record it (v3, and a v4 proposal that is running). */
  readonly since: number | null;
  readonly approvals: number;
}

/** The approvals a proposal holds, each voter once. */
const distinct = (keys: readonly string[]): number => new Set(keys).size;

export function parseProposal(b: Uint8Array): ProposalState | null {
  return whole(b, V4.proposal, (r) => {
    const multisig = r.key();
    const index = r.u64();
    const status = STATUSES[r.u8()];
    if (status === undefined) return null;
    const since = status === 'executing' ? null : Number(r.i64());
    // A number no clock can show was never written by Squads, so these bytes are not a proposal.
    if (since !== null && Math.abs(since) > LAST_SECOND) return null;
    r.u8();
    const approvals = distinct(r.list(32, () => r.key()));
    r.list(32, () => r.key());
    r.list(32, () => r.key());
    return { multisig, index, status, since, approvals };
  });
}

/** What a transaction account holds. A v4 vault message names loaded accounts `lookup:<table>:<kind>:<n>` until the table is read. */
export type StoredTransaction =
  | { readonly kind: 'vault'; readonly multisig: string; readonly index: bigint; readonly creator: string; readonly vaultIndex: number; readonly instructions: readonly RawInstruction[] }
  | { readonly kind: 'config'; readonly multisig: string; readonly index: bigint; readonly creator: string; readonly actions: readonly SquadsAction[] }
  | { readonly kind: 'batch'; readonly multisig: string; readonly index: bigint; readonly creator: string; readonly vaultIndex: number; readonly size: number; readonly executed: number };

/** VaultTransactionMessage as the program keeps it: signer counts, keys, compiled instructions, lookups. Null when an index points past the accounts. */
function storedMessage(r: Reader): RawInstruction[] | null {
  r.take(3);
  const keys = r.list(32, () => r.key());
  const compiled = r.list(9, () => ({ program: r.u8(), accounts: r.bytes(), data: r.bytes() }));
  const lookups = r.list(40, () => ({ table: r.key(), writable: r.bytes(), readonly: r.bytes() }));
  const all = [...keys, ...lookups.flatMap((l) => [...l.writable].map((n) => `lookup:${l.table}:writable:${n}`)), ...lookups.flatMap((l) => [...l.readonly].map((n) => `lookup:${l.table}:readonly:${n}`))];
  const out: RawInstruction[] = [];
  for (const c of compiled) {
    const programId = all[c.program];
    const accounts = [...c.accounts].map((n) => all[n]);
    if (programId === undefined || accounts.some((a) => a === undefined)) return null;
    out.push({ programId, accounts: accounts as string[], data: c.data });
  }
  return out;
}

const CONFIG_CREATE = createHash('sha256').update('global:config_transaction_create').digest().subarray(0, 8);

export function parseStoredTransaction(b: Uint8Array): StoredTransaction | null {
  const head = (r: Reader) => ({ multisig: r.key(), creator: r.key(), index: r.u64() });
  const vault = whole(b, V4.vault, (r) => {
    const h = head(r);
    r.u8();
    const vaultIndex = r.u8();
    r.u8();
    r.bytes();
    const instructions = storedMessage(r);
    return instructions === null ? null : { kind: 'vault' as const, ...h, vaultIndex, instructions };
  });
  if (vault !== null) return vault;
  const batch = whole(b, V4.batch, (r) => {
    const h = head(r);
    r.u8();
    const vaultIndex = r.u8();
    r.u8();
    return { kind: 'batch' as const, ...h, vaultIndex, size: r.u32(), executed: r.u32() };
  });
  if (batch !== null) return batch;
  return whole(b, V4.config, (r) => {
    const h = head(r);
    r.u8();
    // The actions are kept as `config_transaction_create` took them, so its decoder reads them: the same Vec, then no memo.
    const data = Uint8Array.from([...CONFIG_CREATE, ...b.subarray(81), 0]);
    try {
      const d = decodeInstruction({ programId: PROGRAMS.squadsV4, accounts: [h.multisig, h.multisig, h.creator], data }, { squadsProposals: true });
      return d.kind === 'SquadsConfigProposal' ? { kind: 'config' as const, ...h, actions: d.actions } : null;
    } catch (e) {
      if (e instanceof SolDecodeError) return null;
      throw e;
    }
  });
}

/** One transaction of a v4 batch. */
export function parseBatchItem(b: Uint8Array): RawInstruction[] | null {
  return whole(b, V4.batchItem, (r) => {
    r.u8();
    r.bytes();
    return storedMessage(r);
  });
}

export interface V3Transaction extends ProposalState {
  readonly creator: string;
  readonly authorityIndex: number;
  readonly instructions: number;
}

export function parseV3Transaction(b: Uint8Array): V3Transaction | null {
  return whole(b, V3.transaction, (r) => {
    const creator = r.key();
    const multisig = r.key();
    const index = BigInt(r.u32());
    const authorityIndex = r.u32();
    r.u8();
    const status = V3_STATUSES[r.u8()];
    const instructions = r.u8();
    r.u8();
    const approvals = distinct(r.list(32, () => r.key()));
    return status === undefined ? null : { creator, multisig, index, authorityIndex, status, since: null, instructions, approvals };
  });
}

export function parseV3Instruction(b: Uint8Array): { readonly n: number; readonly instruction: RawInstruction } | null {
  return whole(b, V3.instruction, (r) => {
    const programId = r.key();
    const accounts = r.list(34, () => {
      const k = r.key();
      r.take(2);
      return k;
    });
    const data = r.bytes();
    return { n: r.u8(), instruction: { programId, accounts, data } };
  });
}

/** The multisig a proposal or transaction account belongs to, and its number; null for any other account. */
export function belongsTo(owner: string, b: Uint8Array): { readonly multisig: string; readonly index: bigint } | null {
  if (owner === SQUADS_V3) return parseV3Transaction(b);
  if (owner !== PROGRAMS.squadsV4) return null;
  return whole(b, V4.proposal, (r) => ({ multisig: r.key(), index: r.u64() })) ?? ([V4.vault, V4.config, V4.batch].includes(discOf(b)) ? whole(b, discOf(b), (r) => ({ multisig: r.key(), index: (r.key(), r.u64()) })) : null);
}

const bytesOf = (address: string): Uint8Array => {
  const b = base58Decode(address);
  if (b === undefined || b.length !== 32) throw new Error(`not an address: ${address}`);
  return b;
};
const le = (n: bigint, size: 4 | 8): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b.subarray(0, size);
};
const text = (s: string): Buffer => Buffer.from(s, 'utf8');

/** The addresses Squads derives from a multisig and a number. */
export const v4Transaction = (multisig: string, index: bigint): string => findProgramAddress([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8)], PROGRAMS.squadsV4).address;
export const v4Proposal = (multisig: string, index: bigint): string => findProgramAddress([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8), text('proposal')], PROGRAMS.squadsV4).address;
export const v4BatchItem = (multisig: string, index: bigint, n: number): string => findProgramAddress([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8), text('batch_transaction'), le(BigInt(n), 4)], PROGRAMS.squadsV4).address;
export const v4Vault = (multisig: string, index: number): string => findProgramAddress([text('multisig'), bytesOf(multisig), text('vault'), Uint8Array.of(index)], PROGRAMS.squadsV4).address;
export const v3Transaction = (multisig: string, index: bigint): string => findProgramAddress([text('squad'), bytesOf(multisig), le(index, 4), text('transaction')], SQUADS_V3).address;
export const v3Instruction = (transaction: string, n: number): string => findProgramAddress([text('squad'), bytesOf(transaction), Uint8Array.of(n), text('instruction')], SQUADS_V3).address;
export const v3Vault = (multisig: string, index: number): string => findProgramAddress([text('squad'), bytesOf(multisig), le(BigInt(index), 4), text('authority')], SQUADS_V3).address;

/**
 * Whether a proposal can still run. After a change of settings Squads refuses votes on every older proposal and refuses to
 * run an older config transaction, approved or not. An older vault transaction or batch that was approved in time STILL runs
 * (vault_transaction_execute.rs, batch_execute_transaction.rs and config_transaction_execute.rs say so in their checks).
 */
export function canStillRun(status: Status, index: bigint, stale: bigint, isConfig: boolean): boolean {
  if (status === 'approved' || status === 'executing') return index > stale || !isConfig;
  return (status === 'active' || status === 'draft') && index > stale;
}
