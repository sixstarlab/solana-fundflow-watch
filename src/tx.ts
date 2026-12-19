// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Decode } from './base58';
import type { RawInstruction } from './decode';
import { txVersionHandedLine, unreadableTxVersion } from './rpc';

/** One SPL token balance of `meta.preTokenBalances` or `meta.postTokenBalances`, in base units. */
export interface SolTokenBalance {
  readonly accountIndex: number;
  readonly mint: string;
  readonly owner: string | null;
  readonly amount: bigint;
  readonly decimals: number;
}

export interface SolBalances {
  /** Every account of the transaction in `meta`'s order: message keys, then loaded writable, then loaded readonly. */
  readonly keys: readonly string[];
  /** The fee in lamports, paid by keys[0]. */
  readonly fee: bigint;
  /** Null for a balance that did not arrive as a whole number a JSON number holds exactly (at or above 2^53 lamports). */
  readonly pre: readonly (bigint | null)[];
  readonly post: readonly (bigint | null)[];
  readonly preTokens: readonly SolTokenBalance[];
  readonly postTokens: readonly SolTokenBalance[];
}

export interface SolTransaction {
  readonly signature: string;
  readonly slot: number;
  readonly success: boolean;
  /** Top level instructions, each followed by its inner instructions, in order. */
  readonly instructions: readonly RawInstruction[];
  readonly balances?: SolBalances;
  /** True when the node sent balances that are not in the shape: the outflow rule then says it did not read them. */
  readonly balancesUnread?: true;
  /** True when the node recorded no inner instructions (`innerInstructions: null`): see innerUnreadLine. */
  readonly innerUnread?: true;
  readonly blockTime?: number;
  /** The accounts that signed the transaction (the first `header.numRequiredSignatures` message keys); absent when the answer had no header. */
  readonly signers?: readonly string[];
  /** Per entry of `instructions`, true when it is an inner instruction (run by a program, so its signers are not marked). */
  readonly inner?: readonly boolean[];
}

export class TxReadError extends Error {
  constructor(what: string) {
    super(`a transaction did not read: ${what}`);
    this.name = 'TxReadError';
  }
}

/**
 * A transaction the node handed over at a version this tool cannot read (it did not refuse it). Still a TxReadError,
 * but no command may pass it over as one malformed transaction: every caller lets it through, so the command stops
 * with a non-zero exit exactly as it does on a -32015 refusal.
 */
export class TxVersionReadError extends TxReadError {
  readonly txVersion: number;
  constructor(version: number) {
    super(`version ${version}`);
    this.message = txVersionHandedLine('getTransaction', version);
    this.txVersion = version;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAmount = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{1,40}$/.test(v);
const isLamports = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/**
 * The line for a transaction whose inner instructions the node did not record. Each command that reads transactions
 * prints it and counts the transaction as not read whole (grant bug hunt L8, 2026-12-18: `null` was read as "none").
 */
export const innerUnreadLine = (sig: string): string => `INNER-NOT-READ sig=${sig} the node did not record this transaction's inner instructions, so what other programs did in it is not judged`;

/**
 * Throws TxVersionReadError when a `getTransaction` answer carries a version newer than this tool reads, at the top
 * level (where Solana puts it) or inside `transaction` (AG CC438 F2, 2026-12-19). Every `getTransaction` answer goes
 * through this before any part of it is used, its block time included (AG CC438 F1: the incident window start).
 */
export function refuseNewerTxVersion(r: unknown): void {
  if (!isRecord(r)) return;
  for (const raw of [r.version, isRecord(r.transaction) ? r.transaction.version : undefined]) {
    const v = unreadableTxVersion(raw);
    if (v !== null) throw new TxVersionReadError(v);
  }
}

/** A `getTransaction` answer in the "json" encoding: keys resolved (lookup tables included), inner instructions flattened. */
export function readTransaction(signature: string, r: unknown): SolTransaction {
  const bad = (what: string): never => {
    throw new TxReadError(what);
  };
  refuseNewerTxVersion(r);
  if (!isRecord(r) || !isRecord(r.transaction) || !isRecord(r.transaction.message) || !isRecord(r.meta) || !Number.isSafeInteger(r.slot)) return bad('shape');
  const message = r.transaction.message;
  if (!Array.isArray(message.accountKeys) || !message.accountKeys.every((k) => typeof k === 'string')) return bad('account keys');
  const keys: string[] = [...(message.accountKeys as string[])];
  const loaded = isRecord(r.meta.loadedAddresses) ? r.meta.loadedAddresses : {};
  for (const part of [loaded.writable, loaded.readonly]) {
    if (part === undefined) continue;
    if (!Array.isArray(part) || !part.every((k) => typeof k === 'string')) return bad('loaded addresses');
    keys.push(...(part as string[]));
  }
  const ix = (raw: unknown): RawInstruction => {
    if (!isRecord(raw) || !Number.isSafeInteger(raw.programIdIndex) || !Array.isArray(raw.accounts) || typeof raw.data !== 'string') return bad('instruction');
    const programId = keys[raw.programIdIndex as number];
    const data = base58Decode(raw.data);
    const accounts = (raw.accounts as unknown[]).map((i) => (Number.isSafeInteger(i) ? keys[i as number] : undefined));
    if (programId === undefined || data === undefined || accounts.some((a) => a === undefined)) return bad('instruction index');
    return { programId, accounts: accounts as string[], data };
  };
  if (!Array.isArray(message.instructions)) return bad('instructions');
  const inner = Array.isArray(r.meta.innerInstructions) ? r.meta.innerInstructions : [];
  const flat: RawInstruction[] = [];
  const isInner: boolean[] = [];
  message.instructions.forEach((t: unknown, i: number) => {
    flat.push(ix(t));
    isInner.push(false);
    for (const group of inner)
      if (isRecord(group) && group.index === i && Array.isArray(group.instructions))
        for (const g of group.instructions) {
          flat.push(ix(g));
          isInner.push(true);
        }
  });
  const header = isRecord(message.header) ? message.header : undefined;
  const required = header?.numRequiredSignatures;
  const signers = Number.isSafeInteger(required) && (required as number) >= 1 && (required as number) <= (message.accountKeys as string[]).length ? (message.accountKeys as string[]).slice(0, required as number) : undefined;
  const balances = readBalances(keys, r.meta);
  const balancesUnread = !balances && (r.meta.preBalances !== undefined || r.meta.postBalances !== undefined);
  const innerUnread = r.meta.innerInstructions === null;
  const blockTime = Number.isSafeInteger(r.blockTime) && (r.blockTime as number) > 0 ? (r.blockTime as number) : undefined;
  return { signature, slot: r.slot as number, success: r.meta.err === null || r.meta.err === undefined, instructions: flat, inner: isInner, ...(signers ? { signers } : {}), ...(balances ? { balances } : {}), ...(balancesUnread ? { balancesUnread: true as const } : {}), ...(innerUnread ? { innerUnread: true as const } : {}), ...(blockTime !== undefined ? { blockTime } : {}) };
}

function tokenBalances(raw: unknown, keyCount: number): SolTokenBalance[] | undefined {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return undefined;
  const out: SolTokenBalance[] = [];
  for (const t of raw) {
    if (!isRecord(t) || !Number.isSafeInteger(t.accountIndex) || (t.accountIndex as number) < 0 || (t.accountIndex as number) >= keyCount) return undefined;
    if (typeof t.mint !== 'string' || !isRecord(t.uiTokenAmount) || !isAmount(t.uiTokenAmount.amount) || !Number.isSafeInteger(t.uiTokenAmount.decimals)) return undefined;
    out.push({ accountIndex: t.accountIndex as number, mint: t.mint, owner: typeof t.owner === 'string' ? t.owner : null, amount: BigInt(t.uiTokenAmount.amount), decimals: t.uiTokenAmount.decimals as number });
  }
  return out;
}

/**
 * The balances `meta` carries, or undefined when any part is not in the shape (nothing is then read from them). One
 * balance at or above 2^53 lamports is not held exactly by a JSON number: that one balance is null and the rest are read
 * (grant bug hunt M6, 2026-12-18: before, one such account anywhere in a transaction switched the outflow rule off).
 */
function readBalances(keys: readonly string[], meta: Record<string, unknown>): SolBalances | undefined {
  const { fee, preBalances, postBalances } = meta;
  if (!isLamports(fee) || !Array.isArray(preBalances) || !Array.isArray(postBalances)) return undefined;
  const isWhole = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (preBalances.length !== keys.length || postBalances.length !== keys.length || !preBalances.every(isWhole) || !postBalances.every(isWhole)) return undefined;
  const exact = (b: number): bigint | null => (Number.isSafeInteger(b) ? BigInt(b) : null);
  const preTokens = tokenBalances(meta.preTokenBalances, keys.length);
  const postTokens = tokenBalances(meta.postTokenBalances, keys.length);
  if (!preTokens || !postTokens) return undefined;
  return { keys: [...keys], fee: BigInt(fee), pre: (preBalances as number[]).map(exact), post: (postBalances as number[]).map(exact), preTokens, postTokens };
}
