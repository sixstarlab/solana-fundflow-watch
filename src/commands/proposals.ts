// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Encode } from '../base58';
import { PROGRAMS, type RawInstruction, lookupTableAddresses } from '../decode';
import { type Rpc, RpcError, iso } from '../rpc';
import { type Change, type Detail, type Risk, type Waiting, judgeInstructions, judgeTogether, ownSettings, settingsChanges, worst } from '../squads/judge';
import { type MultisigState, SQUADS_V3, type Status, belongsTo, canStillRun, parseBatchItem, parseMultisigState, parseProposal, parseStoredTransaction, parseV3Instruction, parseV3Transaction, v3Instruction, v3Transaction, v3Vault, v4BatchItem, v4Proposal, v4Transaction, v4Vault } from '../squads/state';
import { type MultisigRead, multisigLine, readMultisig } from './check';
import { durationWords } from './program';

/**
 * `check proposals <address>`: what each proposal of a Squads multisig (v4 or v3) would change, read from the accounts Squads
 * keeps on the chain, never from a web page or a description. Give the multisig, one of its proposals or a transaction.
 *
 * HOW IT READS. Squads numbers every transaction and derives its address from the number, so the newest `--last` numbers are
 * read directly, in groups of 100 accounts. No history is searched. Older numbers are not read, and the last line says so.
 *
 * WHAT IT SAYS. A proposal that can still run is printed with every change it would make. One that cannot run any more is
 * counted, and printed with --all. Whatever did not read or is not decoded is said, never left out, and never shown as fine.
 *
 * Lines: MULTISIG, PROPOSAL, CHANGE (one for each step), CODE (the new code behind an upgrade), then CHECK.
 */

export const LAST_DEFAULT = 100;
export const LAST_MAX = 1000;
export const GROUP = 100;
/** The most transactions of batches read in one run. What is past it is said, and the batch is not judged as fine. */
export const BATCH_ITEMS_MAX = 500;
/** The most instruction accounts of v3 transactions read in one run. One v3 transaction can hold 255. What is past it is said. */
export const V3_STEPS_MAX = 5000;
/** A waiting time shorter than an hour counts as none here unless --wait-floor says otherwise: a second gives no one time to step in. */
export const WAIT_FLOOR_DEFAULT = 3600;

/** How often the reading starts again because the multisig itself changed meanwhile. */
const STARTS_AGAIN_MAX = 2;

type Account = { readonly owner: string; readonly bytes: Buffer } | null;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * One node, and the newest slot it answered from. Public addresses put several nodes behind one name, and one that is behind
 * answers "no account" for a proposal the first one just counted. So every later read asks for that slot or a newer one
 * (`minContextSlot`), and an answer that is older all the same did not read.
 */
interface Node {
  readonly rpc: Rpc;
  slot: number;
}

/** Accounts by address, in groups. An answer that is not in the shape throws: it did not read, and is never taken as "no account". */
async function readAll(node: Node, addresses: readonly string[]): Promise<Map<string, Account>> {
  const out = new Map<string, Account>();
  const wanted = [...new Set(addresses)];
  for (let at = 0; at < wanted.length; at += GROUP) {
    const group = wanted.slice(at, at + GROUP);
    const r = await node.rpc('getMultipleAccounts', [group, { encoding: 'base64', commitment: 'confirmed', ...(node.slot > 0 ? { minContextSlot: node.slot } : {}) }]);
    if (!isRecord(r) || !Array.isArray(r.value) || r.value.length !== group.length) throw new RpcError('getMultipleAccounts answered no list of the asked length');
    const slot = isRecord(r.context) ? r.context.slot : null;
    if (typeof slot !== 'number' || !Number.isSafeInteger(slot)) throw new RpcError('getMultipleAccounts did not say which slot it answered from');
    if (slot < node.slot) throw new RpcError(`the node answered from slot ${slot}, older than the ${node.slot} it answered from before`);
    node.slot = slot;
    r.value.forEach((v: unknown, i) => {
      if (v === null) out.set(group[i]!, null);
      else if (isRecord(v) && typeof v.owner === 'string' && Array.isArray(v.data) && typeof v.data[0] === 'string') out.set(group[i]!, { owner: v.owner, bytes: Buffer.from(v.data[0], 'base64') });
      else throw new RpcError(`getMultipleAccounts for ${group[i]} is not in the expected shape`);
    });
  }
  return out;
}

/** Something is stored at this address. SOL sent to an address that holds no account of its own leaves an empty system account. */
const isThere = (a: Account): boolean => a !== null && !(a.owner === PROGRAMS.system && a.bytes.length === 0);

/** How many of each one's parts are read when all of them together may be `most`: by turn (0 first), then in order. */
function share(sizes: readonly number[], turns: readonly number[], most: number): number[] {
  const out = sizes.map(() => 0);
  let room = most;
  for (const turn of [0, 1, 2, 3])
    sizes.forEach((n, i) => {
      if (turns[i] !== turn) return;
      out[i] = Math.min(n, room);
      room -= out[i]!;
    });
  return out;
}

/** `not-read` when the account that holds the status is there and does not read, so whether it can still run is not known. */
export type RowStatus = Status | 'not-opened' | 'not-read';

export interface ProposalRow {
  readonly index: bigint;
  readonly proposal: string;
  readonly transaction: string;
  readonly status: RowStatus;
  readonly since: number | null;
  readonly approvals: number;
  readonly creator: string | null;
  /** The address that signs when it runs. Null for a config transaction, which Squads itself runs, and when it did not read. */
  readonly vault: string | null;
  readonly open: boolean;
  readonly risk: Risk;
  readonly changes: readonly Change[];
  /** Parts that did not read. */
  readonly unread: number;
}

export interface ProposalsAnswer {
  readonly multisig: string;
  readonly state: MultisigState;
  /** The settings judged as `check multisig` judges them. An error text when a part of that did not read. */
  readonly settings: MultisigRead | string;
  readonly rows: readonly ProposalRow[];
  /** Numbers with no account left at either address: Squads lets a finished proposal be closed. */
  readonly closed: number;
  readonly older: bigint;
  /** The newest slot the node answered from. */
  readonly slot: number;
  /** False when the multisig changed each time it was read, so a newer proposal can be missing from the rows. */
  readonly settled: boolean;
}

/** What one transaction holds, before it is judged. `parts` are the instructions the vault signs, null when they did not read. */
interface Held {
  readonly index: bigint;
  readonly proposal: string;
  readonly transaction: string;
  readonly status: RowStatus;
  readonly since: number | null;
  readonly approvals: number;
  readonly creator: string | null;
  readonly vault: string | null;
  readonly isConfig: boolean;
  readonly actions: Waiting['actions'];
  readonly parts: readonly RawInstruction[];
  readonly notes: readonly Change[];
}

const LOOKUP = /^lookup:([1-9A-HJ-NP-Za-km-z]{32,44}):(?:writable|readonly):(\d{1,3})$/;
const unread = (detail: Detail): Change => ({ code: 'not-read', risk: 'not-judged', detail });

/** The instructions with every account a lookup table names, where the table reads. A name that stays `lookup:...` was not found. */
async function named(node: Node, lists: readonly (readonly RawInstruction[])[]): Promise<RawInstruction[][]> {
  const tables = new Set<string>();
  for (const ix of lists.flat()) for (const k of [ix.programId, ...ix.accounts]) if (LOOKUP.test(k)) tables.add(LOOKUP.exec(k)![1]!);
  const read = await readAll(node, [...tables]);
  const names = new Map([...read].map(([t, a]) => [t, a === null ? null : lookupTableAddresses(a.owner, Uint8Array.from(a.bytes))]));
  const name = (k: string): string => {
    const m = LOOKUP.exec(k);
    return m === null ? k : (names.get(m[1]!)?.[Number(m[2])] ?? k);
  };
  return lists.map((ixs) => ixs.map((ix) => ({ programId: name(ix.programId), accounts: ix.accounts.map(name), data: ix.data })));
}

/** Whether a row can still run. One whose status did not read is counted with those that can, so it is never passed over. */
function isOpen(status: RowStatus, index: bigint, stale: bigint, isConfig: boolean): boolean {
  if (status === 'not-read') return true;
  // A transaction whose proposal was never opened can still be opened and voted on, unless the settings changed after it.
  return status === 'not-opened' ? index > stale : canStillRun(status, index, stale, isConfig);
}

/**
 * Whose parts are read first when there are more than one run reads: what is approved, then what is being voted on, then what
 * only waits to be opened, then what cannot run. One member can make any number of drafts, and they never push out the rest.
 */
function turnOf(status: RowStatus, open: boolean): number {
  if (!open) return 3;
  return status === 'draft' || status === 'not-opened' ? 2 : status === 'active' ? 1 : 0;
}

async function heldV4(node: Node, multisig: string, indexes: readonly bigint[], stale: bigint): Promise<{ held: Held[]; closed: number }> {
  const at = indexes.map((index) => ({ index, proposal: v4Proposal(multisig, index), transaction: v4Transaction(multisig, index) }));
  const accounts = await readAll(node, at.flatMap((a) => [a.proposal, a.transaction]));
  const mine = (a: Account): Account => (a !== null && a.owner === PROGRAMS.squadsV4 ? a : null);
  const found = at.flatMap((a) => {
    const pAccount = accounts.get(a.proposal) ?? null;
    const tAccount = accounts.get(a.transaction) ?? null;
    if (!isThere(pAccount) && !isThere(tAccount)) return [];
    const p = mine(pAccount) === null ? null : parseProposal(pAccount!.bytes);
    const t = mine(tAccount) === null ? null : parseStoredTransaction(tAccount!.bytes);
    // An account at the right address that does not parse, or names another multisig or number, did not read.
    const pOk = p !== null && p.multisig === multisig && p.index === a.index;
    const tOk = t !== null && t.multisig === multisig && t.index === a.index;
    const badProposal = isThere(pAccount) && !pOk;
    // Without a status that read, nobody knows whether it can still run. That holds at any number, old ones too.
    const status: RowStatus = badProposal || (!isThere(pAccount) && !tOk) ? 'not-read' : pOk ? p.status : 'not-opened';
    return [{ ...a, p: pOk ? p : null, t: tOk ? t : null, badProposal, status }];
  });
  const sizes = found.map((f) => (f.t?.kind === 'batch' ? f.t.size : 0));
  const reads = share(sizes, found.map((f) => turnOf(f.status, isOpen(f.status, f.index, stale, false))), BATCH_ITEMS_MAX);
  const items = found.map((f, i) => Array.from({ length: reads[i]! }, (_, n) => v4BatchItem(multisig, f.index, n + 1)));
  const itemAccounts = await readAll(node, items.flat());
  const held = found.map((f, i): Held => {
    const base = { index: f.index, proposal: f.proposal, transaction: f.transaction, status: f.status, since: f.p?.since ?? null, approvals: f.p?.approvals ?? 0, creator: f.t?.creator ?? null, isConfig: false, vault: null, actions: [], parts: [] };
    const notes: Change[] = f.badProposal ? [unread({ part: 'proposal' })] : [];
    if (f.t === null) return { ...base, notes: [...notes, unread({ part: 'transaction' })] };
    if (f.t.kind === 'config') return { ...base, isConfig: true, actions: f.t.actions, notes };
    const vault = v4Vault(multisig, f.t.vaultIndex);
    if (f.t.kind === 'vault') return { ...base, vault, parts: f.t.instructions, notes };
    const parts: RawInstruction[] = [];
    items[i]!.forEach((address, n) => {
      const a = mine(itemAccounts.get(address) ?? null);
      const ixs = a === null ? null : parseBatchItem(a.bytes);
      if (ixs !== null) parts.push(...ixs);
      // A step that already ran can be closed; one that has yet to run did not read.
      else notes.push(n < (f.t as { executed: number }).executed ? { code: 'batch-step-closed', risk: 'low', detail: { step: n + 1 } } : unread({ part: 'batch-step', step: n + 1 }));
    });
    if (f.t.size === 0) notes.push({ code: 'batch-empty', risk: 'not-judged', detail: {} });
    if (items[i]!.length < f.t.size) notes.push(unread({ part: 'batch', read: items[i]!.length, size: f.t.size }));
    if (f.t.executed > 0) notes.push({ code: 'batch-partly-run', risk: 'low', detail: { executed: f.t.executed, size: f.t.size } });
    return { ...base, vault, parts, notes };
  });
  return { held, closed: indexes.length - found.length };
}

async function heldV3(node: Node, multisig: string, indexes: readonly bigint[], stale: bigint): Promise<{ held: Held[]; closed: number }> {
  const at = indexes.map((index) => ({ index, transaction: v3Transaction(multisig, index) }));
  const accounts = await readAll(node, at.map((a) => a.transaction));
  const found = at.flatMap((a) => {
    const acct = accounts.get(a.transaction) ?? null;
    if (!isThere(acct)) return [];
    const t = acct!.owner === SQUADS_V3 ? parseV3Transaction(acct!.bytes) : null;
    const ok = t !== null && t.multisig === multisig && t.index === a.index;
    return [{ ...a, t: ok ? t : null, status: ok ? t.status : ('not-read' as const) }];
  });
  const reads = share(found.map((f) => f.t?.instructions ?? 0), found.map((f) => turnOf(f.status, isOpen(f.status, f.index, stale, false))), V3_STEPS_MAX);
  const steps = found.map((f, i) => Array.from({ length: reads[i]! }, (_, n) => v3Instruction(f.transaction, n + 1)));
  const stepAccounts = await readAll(node, steps.flat());
  const held = found.map((f, i): Held => {
    const base = { index: f.index, proposal: f.transaction, transaction: f.transaction, status: f.status, since: null, approvals: f.t?.approvals ?? 0, creator: f.t?.creator ?? null, isConfig: false, actions: [] };
    if (f.t === null) return { ...base, vault: null, parts: [], notes: [unread({ part: 'transaction' })] };
    const parts: RawInstruction[] = [];
    const notes: Change[] = [];
    steps[i]!.forEach((address, n) => {
      const a = stepAccounts.get(address) ?? null;
      const ix = a !== null && a.owner === SQUADS_V3 ? parseV3Instruction(a.bytes) : null;
      if (ix !== null && ix.n === n + 1) parts.push(ix.instruction);
      else notes.push(unread({ part: 'instruction', step: n + 1 }));
    });
    if (steps[i]!.length < f.t.instructions) notes.push(unread({ part: 'instructions', read: steps[i]!.length, size: f.t.instructions }));
    if (f.t.instructions === 0) notes.push({ code: 'no-instructions', risk: 'not-judged', detail: {} });
    return { ...base, vault: v3Vault(multisig, f.t.authorityIndex), parts, notes };
  });
  return { held, closed: indexes.length - found.length };
}

/** Everything `check proposals` knows about one address. Null when it is not a Squads multisig, proposal or transaction. */
export async function readProposals(rpc: Rpc, address: string, o: { last?: number; waitFloor?: number } = {}): Promise<ProposalsAnswer | null> {
  const waitFloor = o.waitFloor ?? WAIT_FLOOR_DEFAULT;
  const node: Node = { rpc, slot: 0 };
  let acct = (await readAll(node, [address])).get(address) ?? null;
  if (acct === null) return null;
  let multisig = address;
  let asked: bigint | null = null;
  let state = parseMultisigState(acct.owner, acct.bytes);
  if (state === null) {
    const of = belongsTo(acct.owner, acct.bytes);
    if (of === null) return null;
    ({ multisig, index: asked } = of);
    acct = (await readAll(node, [multisig])).get(multisig) ?? null;
    state = acct === null ? null : parseMultisigState(acct.owner, acct.bytes);
    if (state === null) throw new RpcError(`the multisig ${multisig} did not read`);
  }
  const last = BigInt(o.last ?? LAST_DEFAULT);
  for (let again = 0; ; again += 1) {
    const read = await readNewest(node, multisig, state, last, asked);
    // The multisig once more, now that everything else is read. The first answer can come from a node that was behind, and then
    // a newer proposal was never looked for. When it changed, the reading starts again from it.
    const now: Account = (await readAll(node, [multisig])).get(multisig) ?? null;
    if (now !== null && now.owner === acct!.owner && now.bytes.equals(acct!.bytes)) return answer(rpc, node, { address, multisig, asked, state, acct: now, waitFloor, settled: true }, read);
    // What the last reading found is still told. Otherwise one member who keeps adding proposals would hide the others.
    if (again === STARTS_AGAIN_MAX) return answer(rpc, node, { address, multisig, asked, state, acct: acct!, waitFloor, settled: false }, read);
    acct = now;
    state = now === null ? null : parseMultisigState(now.owner, now.bytes);
    if (state === null) throw new RpcError(`the multisig ${multisig} did not read`);
  }
}

interface Newest {
  readonly held: readonly Held[];
  /** The instructions of each one, with the accounts its lookup tables name. */
  readonly parts: readonly (readonly RawInstruction[])[];
  readonly closed: number;
  readonly older: bigint;
}

/** The newest `last` transactions, and the one that was asked for. */
async function readNewest(node: Node, multisig: string, state: MultisigState, last: bigint, asked: bigint | null): Promise<Newest> {
  const first = state.newest > last ? state.newest - last + 1n : 1n;
  const indexes: bigint[] = [];
  for (let i = state.newest; i >= first; i -= 1n) indexes.push(i);
  if (asked !== null && asked >= 1n && asked < first) indexes.push(asked);
  const { held, closed } = await (state.squads === 'v4' ? heldV4 : heldV3)(node, multisig, indexes, state.stale);
  return { held, parts: await named(node, held.map((h) => h.parts)), closed, older: first - 1n };
}

interface About {
  readonly address: string;
  readonly multisig: string;
  readonly asked: bigint | null;
  readonly state: MultisigState;
  readonly acct: NonNullable<Account>;
  readonly waitFloor: number;
  readonly settled: boolean;
}

/** What was read, judged. */
async function answer(rpc: Rpc, node: Node, { address, multisig, asked, state, acct, waitFloor, settled }: About, { held, parts, closed, older }: Newest): Promise<ProposalsAnswer> {
  // The one that was asked for is judged or it is an error, never left out: the node can be behind, or it was closed meanwhile.
  if (asked !== null && !held.some((h) => h.proposal === address || h.transaction === address)) throw new RpcError(`${address} is transaction ${asked}, and the node did not give it again with its multisig, whose newest is ${state.newest}`);
  const now = state;
  const judged = held.map((h, i) => {
    const actions = h.isConfig ? h.actions : ownSettings(parts[i]!, multisig);
    const changes = [...(h.isConfig ? settingsChanges(h.actions, now, waitFloor) : judgeInstructions(parts[i]!, multisig, now, waitFloor)), ...h.notes];
    // An account whose name did not read can be anyone's, so the step that names it was not read in full.
    if (parts[i]!.some((ix) => [ix.programId, ...ix.accounts].some((k) => LOOKUP.test(k)))) changes.push(unread({ part: 'lookup' }));
    return { h, actions, changes, open: isOpen(h.status, h.index, now.stale, h.isConfig) };
  });
  const waiting = judged.filter((j) => j.open);
  // Oldest first, so the answer does not depend on the order they were read in.
  const inOrder = [...waiting].sort((a, b) => (a.h.index < b.h.index ? -1 : 1));
  const together = judgeTogether(inOrder.map((j) => ({ changes: j.changes, actions: j.actions, isConfig: j.h.isConfig })), now, waitFloor);
  const rows = judged.map(({ h, changes, open }): ProposalRow => {
    const n = inOrder.findIndex((j) => j.h === h);
    const all = n < 0 ? changes : together[n]!;
    return { index: h.index, proposal: h.proposal, transaction: h.transaction, status: h.status, since: h.since, approvals: h.approvals, creator: h.creator, vault: h.vault, open, risk: worst(all.map((c) => c.risk)), changes: all, unread: all.filter((c) => c.code === 'not-read').length };
  });
  const settings = await readMultisig(rpc, multisig, acct, waitFloor).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  return { multisig, state, settings: settings ?? 'not a Squads multisig', rows, closed, older, slot: node.slot, settled };
}

/** loader-v3 buffer: u32 1, Option<Pubkey> authority, then the code from byte 37. */
const CODE_AT = 37;

export interface UpgradeCode {
  /** SHA-256 of the code with the zero bytes at its end left out, as `solana-verify` computes it. */
  readonly hash: string;
  /** The key that can still rewrite this code, null when nobody can. */
  readonly writer: string | null;
}

export function upgradeCode(owner: string, b: Uint8Array): UpgradeCode | null {
  const buf = Buffer.from(b);
  if (owner !== PROGRAMS.loaderV3 || buf.length <= CODE_AT || buf.readUInt32LE(0) !== 1 || buf[4]! > 1) return null;
  let end = buf.length;
  while (end > CODE_AT && buf[end - 1] === 0) end -= 1;
  return { hash: createHash('sha256').update(buf.subarray(CODE_AT, end)).digest('hex'), writer: buf[4] === 1 ? base58Encode(Uint8Array.from(buf.subarray(5, 37))) : null };
}

const units = (n: string, decimals: number): string => {
  const s = n.padStart(decimals + 1, '0');
  const frac = decimals === 0 ? '' : s.slice(-decimals).replace(/0+$/, '');
  return `${decimals === 0 ? s : s.slice(0, -decimals)}${frac === '' ? '' : `.${frac}`}`;
};
const wait = (s: number): string => (s === 0 ? 'none' : durationWords(s));

/** One change in a plain sentence. */
export function changeWords(c: Change): string {
  const d = c.detail;
  const say = ((): string => {
    switch (c.code) {
      case 'threshold':
        return `Changes the approvals needed from ${d.from} to ${d.to}.`;
      case 'time-lock':
        return `Changes the waiting time from ${wait(Number(d.from))} to ${wait(Number(d.to))}.`;
      case 'member-add':
        return `Adds ${d.member} as a member.`;
      case 'member-remove':
        return `Removes ${d.member} as a member.`;
      case 'config-authority':
        return `Gives ${d.to} the power to change this multisig's settings without a vote.`;
      case 'config-authority-removed':
        return `Removes the address that could change this multisig's settings without a vote.`;
      case 'rent-collector':
        return d.to === null ? 'Removes the address that gets the account deposits back.' : `Sends the deposits of closed accounts to ${d.to}.`;
      case 'spending-limit-add':
        return `Lets ${d.members} member(s) spend up to ${d.amount} base units of ${d.mint === PROGRAMS.system ? 'SOL' : `token ${d.mint}`} ${d.period === 'OneTime' ? 'once' : `every ${String(d.period).toLowerCase()}`} without a vote${d.destinations === 0 ? ', to any address' : ''}.`;
      case 'spending-limit-remove':
        return 'Removes a spending limit.';
      case 'program-upgrade':
        return `Replaces the code of program ${d.program}.`;
      case 'upgrade-authority':
        return d.to === null ? `Makes ${d.target} final: nobody can change its code any more.` : `Gives ${d.to} the power to change the code of ${d.target}.`;
      case 'token-authority':
        return d.to === null ? `Removes a control (${d.type}) of ${d.account}, a token or a token account, for good.` : `Gives ${d.to} a control (${d.type}) of ${d.account}, a token or a token account.`;
      case 'token-approve':
        return `Lets ${d.delegate} move up to ${d.amount} base units out of a token account.`;
      case 'token-revoke':
        return `Takes back an approval to spend from ${d.source}.`;
      case 'nonce-authority':
        return `Sets who controls a durable nonce, a way to sign now and send later: ${d.to}.`;
      case 'nonce-advance':
        return `Uses the durable nonce ${d.nonce}.`;
      case 'account-owner':
        return `Hands account ${d.account} to program ${d.to}.`;
      case 'stake-authority':
        return `Gives ${d.to} control (${d.role}) of stake account ${d.stake}.`;
      case 'stake-lockup':
        return `Changes the lockup of stake account ${d.stake}.`;
      case 'stake-withdraw':
        return `Takes ${units(String(d.lamports), 9)} SOL out of stake account ${d.stake}, to ${d.to}.`;
      case 'sol-transfer':
        return `Sends ${units(String(d.lamports), 9)} SOL to ${d.to}.`;
      case 'token-transfer':
        return typeof d.mint === 'string' && typeof d.decimals === 'number' ? `Sends ${units(String(d.amount), d.decimals)} of token ${d.mint} to token account ${d.to}.` : `Sends ${d.amount} base units of a token to token account ${d.to}.`;
      case 'token-account-open':
        return `Opens a token account for ${d.owner} for token ${d.mint}.`;
      case 'verified-build-record':
        return "Changes the public record of where a program's source code is published. It does not change any code.";
      case 'compute-budget':
        return 'Sets fee and size limits for the transaction. It changes nothing.';
      case 'other-multisig':
        return `Changes the settings (${d.change}) of another multisig, ${d.multisig}.`;
      case 'batch-empty':
        return 'This batch is empty. Transactions can be added while it is a draft.';
      case 'batch-partly-run':
        return `Already run: ${d.executed} of the ${d.size} transactions in this batch.`;
      case 'batch-step-closed':
        return `Transaction ${d.step} of this batch has run and its account is closed.`;
      case 'no-instructions':
        return 'It holds no instructions.';
      case 'not-read':
        return `Could not read ${d.part === 'batch' ? `more than ${d.read} of the ${d.size} transactions of this batch` : d.part === 'instructions' ? `more than ${d.read} of its ${d.size} instructions` : d.part === 'lookup' ? 'an address that it takes from a lookup table' : d.part === 'batch-step' ? `transaction ${d.step} of this batch` : d.part === 'instruction' ? `instruction ${d.step}` : `the ${d.part}`}.`;
      default:
        return `This tool does not decode this instruction of program ${d.program}, so it cannot say what it does.`;
    }
  })();
  if (!('leaves-threshold' in d)) return d.together === 'not-every-order-tried' ? `${say} More changes of settings wait than this tool can try in every order, so check them together.` : say;
  const left = `${d['leaves-threshold']} of ${d['leaves-voters']} voters able to act, ${Number(d['leaves-time-lock']) > 0 ? `after ${wait(Number(d['leaves-time-lock']))}` : 'with no waiting time'}`;
  const fresh = Number(d['new-voters'] ?? 0);
  const who = fresh === 0 ? '' : fresh === 1 ? ' One of those voters is new, and that one alone can approve.' : ` ${fresh} of those voters are new, and they can approve without the others.`;
  return `${say} ${d.together === 'yes' ? 'Run with other proposals that wait, it leaves' : 'This leaves'} ${left}${d.weak === 'yes' ? ', which counts as weak' : ''}.${who}`;
}

const detailWords = (d: Detail): string =>
  Object.entries(d)
    .map(([k, v]) => ` ${k}=${v === null ? 'none' : v}`)
    .join('');

function proposalLine(a: ProposalsAnswer, r: ProposalRow): string {
  const at = r.status === 'approved' && r.since !== null ? ` can-run-from=${iso(r.since + a.state.timeLock)}` : '';
  return `PROPOSAL index=${r.index} status=${r.status} can-run=${r.status === 'not-read' ? 'unknown' : r.open ? 'yes' : 'no'} approvals=${r.approvals} of ${a.state.threshold} risk=${r.risk} since=${iso(r.since)}${at} creator=${r.creator ?? 'none'} vault=${r.vault ?? 'none'} proposal=${r.proposal} transaction=${r.transaction}`;
}

/** The code behind an upgrade that waits: its fingerprint, and whether anyone but the vault can still rewrite it. */
async function codeLines(node: Node, r: ProposalRow, say: (l: string) => void): Promise<number> {
  let notRead = 0;
  for (const c of r.changes.filter((x) => x.code === 'program-upgrade')) {
    const buffer = String(c.detail.buffer);
    const head = `CODE index=${r.index} program=${c.detail.program} buffer=${buffer}`;
    try {
      if (LOOKUP.test(buffer)) throw new Error('its address is in a lookup table that did not read');
      const a = (await readAll(node, [buffer])).get(buffer) ?? null;
      const code = a === null ? null : upgradeCode(a.owner, a.bytes);
      if (code === null) throw new Error(a === null ? 'no account' : 'not a program buffer');
      const words = code.writer !== null && code.writer !== r.vault ? ` says=${JSON.stringify(`${code.writer} can still rewrite this code, so the fingerprint can change before the upgrade runs.`)}` : '';
      say(`${head} sha256=${code.hash} can-rewrite=${code.writer === null ? 'nobody' : code.writer === r.vault ? 'this vault' : code.writer}${words}`);
    } catch (e) {
      notRead += 1;
      say(`${head} NOT-READ (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return notRead;
}

/**
 * Exit code 0 when every proposal that can still run was read and none is high risk or undecoded, 1 when one is, 2 when
 * something did not read. Not read wins, as in the other checks.
 */
export async function checkProposals(address: string, io: { rpc: Rpc; say: (l: string) => void; last?: number; all?: boolean; waitFloor?: number }): Promise<0 | 1 | 2> {
  let a: ProposalsAnswer | null;
  try {
    a = await readProposals(io.rpc, address, { ...(io.last === undefined ? {} : { last: io.last }), ...(io.waitFloor === undefined ? {} : { waitFloor: io.waitFloor }) });
  } catch (e) {
    io.say(`NOT-CHECKED ${address} ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (a === null) {
    io.say(`NOT-CHECKED ${address} not a Squads v4 or v3 multisig, proposal or transaction`);
    return 2;
  }
  const s = a.state;
  let notRead = 0;
  if (!a.settled) {
    notRead += 1;
    io.say(`NOT-CHECKED ${address} the multisig changed each time it was read, so a newer proposal can be missing. This is what the last reading found.`);
  }
  if (typeof a.settings === 'string') {
    notRead += 1;
    io.say(`MULTISIG ${a.multisig} NOT-READ (${a.settings})`);
  } else io.say(`${multisigLine(a.multisig, a.settings)} transactions=${a.state.newest}`);
  for (const r of a.rows) {
    const asked = r.proposal === address || r.transaction === address;
    if (!r.open && !asked && io.all !== true) continue;
    io.say(proposalLine(a, r));
    r.changes.forEach((c, i) => io.say(`CHANGE index=${r.index} step=${i + 1} what=${c.code} risk=${c.risk}${detailWords(c.detail)} says=${JSON.stringify(changeWords(c))}`));
    if (r.open) notRead += r.unread + (await codeLines({ rpc: io.rpc, slot: a.slot }, r, io.say));
  }
  const open = a.rows.filter((r) => r.open);
  const count = (risk: Risk): number => open.filter((r) => r.risk === risk).length;
  io.say(`CHECK proposals: ${open.length} can still run (${count('high')} high, ${count('not-judged')} not judged, ${count('review')} review, ${count('low')} low), ${a.rows.length - open.length} finished or refused, ${a.closed} closed, ${a.older} older not looked at, ${notRead} part(s) not read`);
  return notRead > 0 ? 2 : count('high') + count('not-judged') > 0 ? 1 : 0;
}
