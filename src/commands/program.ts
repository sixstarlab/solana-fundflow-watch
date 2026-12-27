// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Decode, base58Encode } from '../base58';
import { isOnCurve } from '../curve';
import { PROGRAMS, squadsMultisigConfig } from '../decode';
import { type ControlPath, type Grade, ZERO_KEY, classifyAuthorityAddress, countProgramVoters, gradeOf, isMinorityCouncil, isWeakControl } from '../keySafety';
import { MAX_TX_VERSION, type Rpc } from '../rpc';
import { TxReadError, readTransaction } from '../tx';
import { parseMultisig, parseProgramData } from './drift';

/**
 * `check program <address>`: who can take control of a program (or of a multisig or wallet given directly), and how
 * hard that is. Read only, at most WORST_CASE_READS (41) reads per address:
 *   3   the address, its programdata, and the upgrade authority
 *   17  finding who controls an authority that is a program derived address: its signature list (up to 10 pages of
 *       1,000, back to its first use) + up to 6 transactions (the 2 oldest, then the 4 newest) + the controller's account
 *   18  the same once more for a Squads v4 multisig's config authority
 *   3   when a DAO is found: the programdata of its governance program, to see who controls that program today, the
 *       governance account behind that control, for its wait, and the programdata of the copy that account runs on
 * Nothing deeper is read; a path that would need more says `unproven=yes`, and a SEARCH line says how far it went.
 *
 * A CONTROLLER IS PROVEN BY SEED DERIVATION ONLY, never by a name list:
 *   Squads v4 vault       ["multisig", multisig, "vault", index u8] under SQDS4ep65...
 *   Squads v3 authority   ["squad", multisig, index u32 LE, "authority"] under SMPLecH5...
 *   Serum multisig signer [multisig, nonce u8] under msigmtwz..., with the nonce the multisig's own account stores.
 *   DAO native treasury   ["native-treasury", governance] under the program that owns the governance account, AND that
 *                         program must be one of GOVERNANCE_PROGRAMS. Seeds alone prove nothing: any program can sign
 *                         for addresses it derives, so a one-key program could otherwise pass as a DAO.
 *   DAO governance        the authority is itself a governance account OWNED by one of GOVERNANCE_PROGRAMS (the older
 *                         program governance): only that program can sign for it.
 * WHO CONTROLS THE GOVERNANCE PROGRAM MATTERS TOO: whoever can upgrade it can act as every DAO on it. So each listed
 * program is pinned to the upgrade authority it had when it was checked, and its programdata is read again on every run.
 * A changed authority proves nothing any more (pda_other); no authority at all is fine, nobody can change the program.
 * While the pin holds, the wait of the DAO behind it is read too, and the shorter of the two waits is the one that counts.
 * WHICH TRANSACTIONS ARE READ: a DAO treasury is named beside its governance account in the transaction that created
 * it, and a busy account's newest transactions are often unsolicited token drops. So the list is paged back to the
 * account's first use, and the TWO OLDEST are read first, then the newest four.
 *
 * Lines: PROGRAM, PATH (one per hop), CONTROL (the grade and a reason), or NOT-CHECKED when a read failed (exit 2).
 */

export const SQUADS_V3_PROGRAM = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';

/**
 * Frozen Serum / Coral multisig program (it has no upgrade authority).
 */
export const SERUM_MULTISIG_PROGRAM = 'msigmtwzgXJHj2ext4XJjCDmpbcMuufFb5cHuwg6Xdt';

/**
 * The only SPL Governance deployments whose treasuries count as a DAO, each with the upgrade authority it is pinned to.
 * Source: the Realms registry (solana-labs/governance-ui public/realms/mainnet-beta.json), 33 programs. Read on mainnet
 * on 2026-12-23; a program is listed only when the vote of a DAO controls the program itself.
 *   GovER5   the default spl-governance instance, which most DAOs run on. Its authority is the native treasury of a
 *            governance on GoVERLMG..., the Realms security council's own copy of the program, which holds that copy too
 *   jtogv, dgov7   their upgrade authority is the native treasury of a governance on the same program
 *   the rest       their upgrade authority is a governance account of the same program
 * The DAO that controls a listed program is often a small council (4 to 7 tokens) with no wait after its vote. That is why
 * its wait is read on every run and the shorter one is the wait printed (see daoPath).
 * The other programs of that registry are not listed: one or a few keys can upgrade them, or what controls them is not proven.
 */
export const GOVERNANCE_AUTHORITIES: ReadonlyMap<string, string> = new Map([
  ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', 'HF7gCq7BMB6cFfhharTGGm31sqDdpmvLTgF4WEoW8y9n'],
  ['dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf', 'A1eC8n2tQBHPodn8sZHsc5XWciunZy9B1VgmcHgK1xhP'],
  ['jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx', '4ivLcnNLhe4cKdpV9b4jyEmxgbYWFgktHcTyyBvYavsD'],
  ['Ghope52FuF6HU3AAhJuAAyS2fiqbVhkAotb7YprL5tdS', '9RDUKDYq13zKEFjQby9G5VU1k7CFAAtzdDL1VMK5e1Ka'],
  ['GqTPL6qRf5aUuqscLh8Rg2HTxPUXfhhAXDptTLhp1t2J', '7Sn4TN4ZkMghVBAhZ88UkyzXoYkMScaE6qtk9eWV3rJz'],
  ['gUAedF544JeE6NYbQakQvribHykUNgaPJqcgf3UQVnY', '2MBnDMwgXUTH26aoD5fhKcCkH546EaZDuQv4FSqXPm32'],
  ['GovHgfDPyQ1GwazJTDY2avSVY8GGcpmCapmmCsymRaGe', 'G7wEQhJbJSfL2bxxPEprULPQA9xqigzrXVvJDjnDpk68'],
  ['pytGY6tWRgGinSCvRLnSv4fHfBTMoiDGiCsesmHWM6U', 'HVx4oW785bu8QDQ8AwSVfD7H4iuH51ttakc2G5f9XTX8'],
  ['J9uWvULFL47gtCPvgR3oN7W357iehn5WF2Vn9MJvcSxz', '7VZTFBDyJK5pdoQWzi8gEHDuqdmHW8xwghbyQKUxjqVt'],
  ['JPGov2SBA6f7XSJF5R4Si5jEJekGiyrwP2m7gSEqLUs', '7R6FjP2HfXAgKQjURC4tCBrUmRQLCgEUeX2berrfU4ox'],
  ['5hAykmD4YGcQ7Am3N7nC9kyELq6CThAkU82nhNKDJiCy', 'BKdo1xpr3GF9VtPyB94dbQVFMHfXn6ruRSqTizevSK1F'],
  ['GmtpXy362L8cZfkRmTZMYunWVe8TyRjX5B7sodPZ63LJ', 'CYk9EVF6hMJyqhwKEv3rmqEoSrKfvN8vXZ7KbuNAxZKV'],
  ['GMpXgTSJt2nJ7zjD1RwbT2QyPhKqD2MjAZuEaLsfPYLF', '3XjZXcLZXG1FDpseE6TJMzcnNRnaJ8FL2Lh1MH2PUA6c'],
  ['5sGZEdn32y8nHax7TxEyoHuPS3UXfPWtisgm8kqxat8H', 'FnzacDK2FZ7ifcMdxTKqugH3Gd7cs5ospnAHa4X7wQmZ'],
  ['GovMaiHfpVPw8BAM1mbdzgmSZYDw2tdP32J2fapoQoYs', '6egAu2HDLcSgeUYmiBvNLgp7Bd4nPk16gX9MvWuJpeX2'],
  ['GCockTxUjxuMdojHiABVZ5NKp6At8eTKDiizbPjiCo4m', '6A4xHcFSG4PqF1wkyQrZwZmpDwpZx8FmSg2g8HVpKbHK'],
  ['GRNPT8MPw3LYY6RdjsgKeFji5kMiG1fSxnxDjDBu4s73', '8F2st41o2y5JTJaTZSQexeCLxHEMJ9cdF7p22VzL8Ucy'],
  ['jdaoDN37BrVRvxuXSeyR7xE5Z9CAoQApexGrQJbnj6V', '8iWnYEaeYqcb5i8rKm7Jav5MvVMFmaG9eYjKEcGFH4D6'],
  ['GMnke6kxYvqoAXgbFGnu84QzvNHoqqTnijWSXYYTFQbB', 'A9RPUD5EYVWztXsEpzy6XBaR3wySJYH6sMDZXjBqDr3b'],
]);
export const GOVERNANCE_PROGRAMS: readonly string[] = [...GOVERNANCE_AUTHORITIES.keys()];

/**
 * The governance account that signs as a pinned authority, and the program that owns it, where the pin is that account's
 * native treasury. For every other listed program the pin is the governance account itself, on the listed program.
 */
export const GOVERNANCE_CONTROLLERS: ReadonlyMap<string, { readonly governance: string; readonly program: string }> = new Map([
  ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', { governance: '6rFUnQik5dhUsxJaxN2dKGJRD3cX8kQM3cyLD1kbaoCF', program: 'GoVERLMGbGF8kwAwhyNgF1BQ2uyQPawHCWbnFRmLZCf' }],
  ['dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf', { governance: 'EJ5kEb9XkQC4rbc7uM45xoLM8TiagGCLad5YpGtMyz4', program: 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf' }],
  ['jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx', { governance: 'EA4eoKGvoHK7ouJ2HnFbZPm18LuhUsoYVJEmETCVduvs', program: 'jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx' }],
]);

export const LIMITS = { signaturePages: 10, pageSize: 1000, oldest: 2, newest: 4 } as const;
const DISCOVERY_READS = LIMITS.signaturePages + LIMITS.oldest + LIMITS.newest + 1;
export const WORST_CASE_READS = 3 + DISCOVERY_READS + (1 + DISCOVERY_READS) + 3;

const LOADER = PROGRAMS.loaderV3;
/** Loaders whose programs cannot be upgraded at all: no upgrade instruction exists for them. */
const FIXED_LOADERS: readonly string[] = ['BPFLoader1111111111111111111111111111111111', 'BPFLoader2111111111111111111111111111111111'];
/** Built-in programs: only a validator software upgrade, adopted by the network, changes them. */
const NATIVE_LOADER = 'NativeLoader1111111111111111111111111111111';
const SQUADS_V3_MS_DISC = createHash('sha256').update('account:Ms').digest().subarray(0, 8);
const SERUM_MS_DISC = createHash('sha256').update('account:Multisig').digest().subarray(0, 8);
/** GovernanceV1 and its program, mint and token twins, then the same four in their V2 form. */
const GOVERNANCE_TYPES: readonly number[] = [3, 4, 9, 10, 18, 19, 20, 21];
const SQUADS_V3_MAX_INDEX = 4;
const SQUADS_V4_MAX_VAULT = 4;

class ReadFailed extends Error {}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface AccountRead {
  readonly owner: string;
  readonly executable: boolean;
  readonly bytes: Buffer;
}

export async function readAccount(rpc: Rpc, address: string): Promise<AccountRead | null> {
  const r = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
  if (!isRecord(r) || !('value' in r)) throw new ReadFailed(`account ${address} answered no value`);
  const v = r.value;
  if (v === null) return null;
  if (!isRecord(v) || typeof v.owner !== 'string' || !Array.isArray(v.data) || typeof v.data[0] !== 'string') throw new ReadFailed(`account ${address} is not in the expected shape`);
  return { owner: v.owner, executable: v.executable === true, bytes: Buffer.from(v.data[0], 'base64') };
}

/** loader-v3 Program state: u32 2, then the programdata address. */
export function programDataAddress(bytes: Uint8Array): string | null {
  if (bytes.length < 36 || Buffer.from(bytes).readUInt32LE(0) !== 2) return null;
  return base58Encode(Uint8Array.from(bytes.subarray(4, 36)));
}

function pda(seeds: readonly Uint8Array[], program: string): string | null {
  const p = base58Decode(program);
  if (!p || p.length !== 32) return null;
  for (let bump = 255; bump >= 0; bump -= 1) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(s);
    const out = new Uint8Array(h.update(Uint8Array.of(bump)).update(p).update('ProgramDerivedAddress').digest());
    const a = base58Encode(out);
    if (isOnCurve(a) === false) return a;
  }
  return null;
}

const keyBytes = (a: string): Uint8Array | null => {
  const b = base58Decode(a);
  return b && b.length === 32 ? b : null;
};

export function squadsV4VaultIndex(multisig: string, vault: string): number | null {
  const ms = keyBytes(multisig);
  if (!ms) return null;
  for (let i = 0; i <= SQUADS_V4_MAX_VAULT; i += 1) if (pda([Buffer.from('multisig'), ms, Buffer.from('vault'), Uint8Array.of(i)], PROGRAMS.squadsV4) === vault) return i;
  return null;
}

export function squadsV3AuthorityIndex(multisig: string, authority: string): number | null {
  const ms = keyBytes(multisig);
  if (!ms) return null;
  for (let i = 0; i <= SQUADS_V3_MAX_INDEX; i += 1) {
    const idx = Buffer.alloc(4);
    idx.writeUInt32LE(i);
    if (pda([Buffer.from('squad'), ms, idx, Buffer.from('authority')], SQUADS_V3_PROGRAM) === authority) return i;
  }
  return null;
}

export function isNativeTreasuryOf(treasury: string, governance: string, program: string): boolean {
  const g = keyBytes(governance);
  return g !== null && pda([Buffer.from('native-treasury'), g], program) === treasury;
}

/** Whether `signer` is a signer of this Serum multisig: with the nonce its account stores, or with any nonce when none is given. */
export function isSerumMultisigSigner(signer: string, multisig: string, nonce?: number): boolean {
  const ms = keyBytes(multisig);
  const want = keyBytes(signer);
  const program = keyBytes(SERUM_MULTISIG_PROGRAM);
  if (!ms || !want || !program || isOnCurve(signer) !== false) return false;
  // The nonce is chosen by whoever creates the multisig, so it need not be the highest one that works.
  const nonces = nonce === undefined ? Array.from({ length: 256 }, (_, i) => 255 - i) : [nonce];
  return nonces.some((n) => createHash('sha256').update(ms).update(Uint8Array.of(n)).update(program).update('ProgramDerivedAddress').digest().equals(Buffer.from(want)));
}

/**
 * Serum / Coral `Multisig`: disc 8, owners Vec<Pubkey>, threshold u64, nonce u8, owner_set_seqno u32. The members are the
 * DIFFERENT owners that can sign: older multisigs hold the same owner twice, an approval marks one slot only, and nobody
 * holds the all-zero key, so counting slots would show more keys than there are (coral-xyz/multisig lib.rs `approve`).
 */
export function parseSerumMultisig(b: Uint8Array): { readonly threshold: number; readonly members: readonly string[]; readonly nonce: number } | null {
  const buf = Buffer.from(b);
  if (buf.length < 25 || !buf.subarray(0, 8).equals(SERUM_MS_DISC)) return null;
  const n = buf.readUInt32LE(8);
  const at = 12 + n * 32;
  if (n > 1000 || buf.length < at + 13) return null;
  const threshold = buf.readBigUInt64LE(at);
  if (threshold > 1000n) return null;
  const members = new Set<string>();
  for (let i = 0; i < n; i += 1) members.add(base58Encode(Uint8Array.from(buf.subarray(12 + i * 32, 44 + i * 32))));
  members.delete(ZERO_KEY);
  return { threshold: Number(threshold), members: [...members], nonce: buf[at + 8]! };
}

/** Squads v3 `Ms`: disc 8, threshold u16, authority_index u16, transaction_index u32, ms_change_index u32, bump u8, create_key 32, allow_external_execute bool, keys Vec<Pubkey>. */
export function parseSquadsV3Ms(b: Uint8Array): { readonly threshold: number; readonly members: readonly string[] } | null {
  const buf = Buffer.from(b);
  if (buf.length < 58 || !buf.subarray(0, 8).equals(SQUADS_V3_MS_DISC)) return null;
  const threshold = buf.readUInt16LE(8);
  const n = buf.readUInt32LE(54);
  if (n > 1000 || buf.length < 58 + n * 32) return null;
  const members: string[] = [];
  for (let i = 0; i < n; i += 1) members.push(base58Encode(Uint8Array.from(buf.subarray(58 + i * 32, 90 + i * 32))));
  return { threshold, members };
}

/** The V1 and V2 governance accounts, whose first fields sit at the same places: account type, realm 32, seed or governed account 32, u32, vote threshold (tag 0/1 + u8, or tag 2), min weight u64, hold-up u32, voting time u32. */
export function parseGovernanceTimes(b: Uint8Array): { readonly holdUpSeconds: number; readonly votingSeconds: number } | null {
  const buf = Buffer.from(b);
  if (buf.length < 1 || !GOVERNANCE_TYPES.includes(buf[0]!)) return null;
  let at = 1 + 32 + 32 + 4;
  if (buf.length <= at) return null;
  const tag = buf[at]!;
  if (tag === 0 || tag === 1) at += 2;
  else if (tag === 2) at += 1;
  else return null;
  at += 8;
  if (buf.length < at + 8) return null;
  return { holdUpSeconds: buf.readUInt32LE(at), votingSeconds: buf.readUInt32LE(at + 4) };
}

export interface PathRow {
  readonly role: 'upgrade-authority' | 'multisig' | 'config-authority' | 'member' | 'wallet' | 'governance' | 'governance-program' | 'program' | 'account';
  readonly address: string | null;
  readonly path: ControlPath;
  /** On a member row: whether the member can vote. A member without the vote permission cannot approve (AG CC439). */
  readonly voter?: boolean;
}

type Controller =
  | { readonly kind: 'squadsV4'; readonly multisig: string }
  | { readonly kind: 'squadsV3'; readonly multisig: string }
  | { readonly kind: 'serum'; readonly multisig: string }
  | { readonly kind: 'governance'; readonly governance: string; readonly program: string };

type SigRow = { readonly signature: string; readonly err?: unknown };

/** Which successful signatures to read, from a list newest first: the two oldest, then the four newest. */
export function signaturesToRead(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new ReadFailed('the signature list did not read');
  if (!raw.every((s) => isRecord(s) && typeof s.signature === 'string')) throw new ReadFailed('the signature list holds a row that is not in the expected shape');
  const all = raw as SigRow[];
  const ok = all.filter((s) => s.err === null || s.err === undefined).map((s) => s.signature);
  const picked: string[] = [];
  for (const s of [...ok].reverse().slice(0, LIMITS.oldest)) picked.push(s);
  for (const s of ok) {
    if (picked.length >= LIMITS.oldest + LIMITS.newest) break;
    if (!picked.includes(s)) picked.push(s);
  }
  return picked;
}

/** The signature list, newest first, paged back to the first use or LIMITS.signaturePages pages. */
async function signatureList(rpc: Rpc, target: string): Promise<{ readonly rows: SigRow[]; readonly complete: boolean }> {
  const rows: SigRow[] = [];
  let before: string | undefined;
  for (let page = 0; page < LIMITS.signaturePages; page += 1) {
    const raw = await rpc('getSignaturesForAddress', [target, { limit: LIMITS.pageSize, commitment: 'confirmed', ...(before === undefined ? {} : { before }) }]);
    if (!Array.isArray(raw)) throw new ReadFailed('the signature list did not read');
    // A row not in the shape is a list that did not read whole, never a shorter list (grant break g3 sibling, 2026-12-18).
    if (!raw.every((s) => isRecord(s) && typeof s.signature === 'string')) throw new ReadFailed('the signature list holds a row that is not in the expected shape');
    const got = raw as SigRow[];
    rows.push(...got);
    if (got.length < LIMITS.pageSize) return { rows, complete: true };
    before = got[got.length - 1]!.signature;
  }
  return { rows, complete: false };
}

/** How far one search went, printed as a SEARCH line when it proved nothing. */
export interface SearchNote {
  readonly address: string;
  readonly signatures: number;
  readonly complete: boolean;
  readonly transactions: number;
}

export function controllerIn(ixs: readonly { readonly programId: string; readonly accounts: readonly string[] }[], target: string): Controller | null {
  for (const ix of ixs) {
    for (const candidate of ix.accounts) {
      if (candidate === target) continue;
      if (ix.programId === PROGRAMS.squadsV4 && squadsV4VaultIndex(candidate, target) !== null) return { kind: 'squadsV4', multisig: candidate };
      if (ix.programId === SQUADS_V3_PROGRAM && squadsV3AuthorityIndex(candidate, target) !== null) return { kind: 'squadsV3', multisig: candidate };
      if (ix.programId === SERUM_MULTISIG_PROGRAM && isSerumMultisigSigner(target, candidate)) return { kind: 'serum', multisig: candidate };
      if (GOVERNANCE_PROGRAMS.includes(ix.programId) && isNativeTreasuryOf(target, candidate, ix.programId)) return { kind: 'governance', governance: candidate, program: ix.programId };
    }
  }
  return null;
}

async function discoverController(rpc: Rpc, target: string, searches: SearchNote[]): Promise<Controller | null> {
  const list = await signatureList(rpc, target);
  const sigs = signaturesToRead(list.rows);
  let read = 0;
  for (const sig of sigs) {
    const raw = await rpc('getTransaction', [sig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: MAX_TX_VERSION }]);
    read += 1;
    if (raw === null) continue;
    let tx;
    try {
      tx = readTransaction(sig, raw);
    } catch (e) {
      if (e instanceof TxReadError) throw new ReadFailed(e.message);
      throw e;
    }
    if (!tx.success) continue;
    const found = controllerIn(tx.instructions, target);
    if (found) return found;
  }
  searches.push({ address: target, signatures: list.rows.length, complete: list.complete, transactions: read });
  return null;
}

/** Who can upgrade a governance program today: the pinned authority, nobody at all, or anyone else (or it did not read). */
async function governanceProgramHeldBy(rpc: Rpc, program: string, pinned: string): Promise<'pinned' | 'nobody' | 'other'> {
  const id = keyBytes(program);
  const data = id === null ? null : pda([id], LOADER);
  const acct = data === null ? null : await readAccount(rpc, data);
  const state = acct && acct.owner === LOADER ? parseProgramData(acct.bytes) : null;
  if (state === null) return 'other';
  return state.authority === null ? 'nobody' : state.authority === pinned ? 'pinned' : 'other';
}

/**
 * The wait after a vote of the DAO that can upgrade a listed governance program: seconds, null when that DAO's account did
 * not parse, Infinity when nobody can upgrade the program, false when it is no longer held as the list says.
 */
async function governanceProgramWait(rpc: Rpc, program: string): Promise<number | null | false> {
  const pinned = GOVERNANCE_AUTHORITIES.get(program);
  if (pinned === undefined) return false;
  const held = await governanceProgramHeldBy(rpc, program, pinned);
  if (held !== 'pinned') return held === 'nobody' ? Infinity : false;
  const by = GOVERNANCE_CONTROLLERS.get(program) ?? { governance: pinned, program };
  // The controlling DAO can run on another copy of the program. Whoever holds that copy holds this one.
  if (by.program !== program && (await governanceProgramHeldBy(rpc, by.program, pinned)) === 'other') return false;
  const acct = await readAccount(rpc, by.governance);
  return acct && acct.owner === by.program ? (parseGovernanceTimes(acct.bytes)?.holdUpSeconds ?? null) : null;
}

/**
 * The DAO path of a governance account on a listed governance program, or null when it does not prove one. A DAO that can
 * change the governance program can act as every DAO on it, so the SHORTER of the two waits is the wait of the path.
 */
async function daoPath(rpc: Rpc, target: string, governance: string, acct: AccountRead, rows: PathRow[]): Promise<ControlPath | null> {
  const times = parseGovernanceTimes(acct.bytes);
  const programWait = times === null ? false : await governanceProgramWait(rpc, acct.owner);
  if (times === null || programWait === false) return null;
  rows.push({ role: 'governance', address: governance, path: { kind: 'dao_pda', address: target, holdUpSeconds: times.holdUpSeconds, votingSeconds: times.votingSeconds } });
  if (programWait !== Infinity) rows.push({ role: 'governance-program', address: acct.owner, path: { kind: 'dao_pda', address: acct.owner, holdUpSeconds: programWait } });
  return { kind: 'dao_pda', address: target, holdUpSeconds: programWait === null ? null : Math.min(times.holdUpSeconds, programWait), votingSeconds: times.votingSeconds };
}

/** A Serum multisig has no time lock, and only its own signer can change its owners, so it has no config authority. */
function serumPath(multisig: string, ms: { readonly threshold: number; readonly members: readonly string[] }, rows: PathRow[]): ControlPath {
  const path: ControlPath = { kind: 'multisig', threshold: ms.threshold, voters: ms.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: countProgramVoters(ms.members) };
  rows.push({ role: 'multisig', address: multisig, path });
  for (const m of ms.members) rows.push({ role: 'member', address: m, path: classifyAuthorityAddress(m), voter: true });
  return path;
}

async function resolvePda(rpc: Rpc, target: string, rows: PathRow[], followConfig: boolean, searches: SearchNote[]): Promise<ControlPath> {
  const found = await discoverController(rpc, target, searches);
  if (found === null) return { kind: 'pda_other', address: target };
  if (found.kind === 'governance') {
    const g = await readAccount(rpc, found.governance);
    return (g && g.owner === found.program ? await daoPath(rpc, target, found.governance, g, rows) : null) ?? { kind: 'pda_other', address: target };
  }
  const ms = await readAccount(rpc, found.multisig);
  if (found.kind === 'squadsV3') {
    const v3 = ms && ms.owner === SQUADS_V3_PROGRAM ? parseSquadsV3Ms(ms.bytes) : null;
    if (v3 === null) return { kind: 'pda_other', address: target };
    const path: ControlPath = { kind: 'multisig', threshold: v3.threshold, voters: v3.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: countProgramVoters(v3.members) };
    rows.push({ role: 'multisig', address: found.multisig, path });
    for (const m of v3.members) rows.push({ role: 'member', address: m, path: classifyAuthorityAddress(m), voter: true });
    return path;
  }
  if (found.kind === 'serum') {
    const serum = ms && ms.owner === SERUM_MULTISIG_PROGRAM ? parseSerumMultisig(ms.bytes) : null;
    if (serum === null || !isSerumMultisigSigner(target, found.multisig, serum.nonce)) return { kind: 'pda_other', address: target };
    return serumPath(found.multisig, serum, rows);
  }
  if (!ms || ms.owner !== PROGRAMS.squadsV4 || parseMultisig(ms.bytes) === null) return { kind: 'pda_other', address: target };
  return resolveMultisig(rpc, found.multisig, ms, rows, followConfig, searches);
}

/** An off-curve authority whose account was already read: a governance account on a listed program answers for itself. */
async function resolveAuthority(rpc: Rpc, target: string, acct: AccountRead | null, rows: PathRow[], followConfig: boolean, searches: SearchNote[]): Promise<ControlPath> {
  if (acct !== null && GOVERNANCE_PROGRAMS.includes(acct.owner)) return (await daoPath(rpc, target, target, acct, rows)) ?? { kind: 'pda_other', address: target };
  return resolvePda(rpc, target, rows, followConfig, searches);
}

async function resolveMultisig(rpc: Rpc, address: string, acct: AccountRead, rows: PathRow[], followConfig: boolean, searches: SearchNote[]): Promise<ControlPath> {
  const ms = parseMultisig(acct.bytes);
  if (!ms) return { kind: 'pda_other', address };
  const msCfg = squadsMultisigConfig(acct.owner, Uint8Array.from(acct.bytes));
  const cfg = msCfg?.configAuthority ?? null;
  let cfgPath: ControlPath | null = null;
  if (cfg !== null) {
    const plain = classifyAuthorityAddress(cfg);
    if (plain.kind !== 'pda_other' || !followConfig) cfgPath = plain;
    else {
      const inner = await readAccount(rpc, cfg);
      const innerMs = inner && inner.owner === PROGRAMS.squadsV4 ? parseMultisig(inner.bytes) : null;
      if (inner && innerMs) {
        const innerMsCfg = squadsMultisigConfig(inner.owner, Uint8Array.from(inner.bytes));
        const innerCfg = innerMsCfg?.configAuthority ?? null;
        cfgPath = { kind: 'multisig', threshold: innerMs.threshold, voters: innerMsCfg?.voters ?? innerMs.members.length, timeLockSeconds: innerMs.timeLock, configAuthority: innerCfg === null ? null : classifyAuthorityAddress(innerCfg), programVoters: countProgramVoters(innerMs.members.filter((_, i) => innerMs.votes[i] === true)) };
      } else cfgPath = await resolveAuthority(rpc, cfg, inner, rows, false, searches);
    }
    rows.push({ role: 'config-authority', address: cfg, path: cfgPath });
  }
  const path: ControlPath = { kind: 'multisig', threshold: ms.threshold, voters: msCfg?.voters ?? ms.members.length, timeLockSeconds: ms.timeLock, configAuthority: cfgPath, programVoters: countProgramVoters(ms.members.filter((_, i) => ms.votes[i] === true)) };
  rows.push({ role: 'multisig', address, path });
  ms.members.forEach((m, i) => rows.push({ role: 'member', address: m, path: classifyAuthorityAddress(m), voter: ms.votes[i] === true }));
  return path;
}

export interface ProgramAnswer {
  readonly address: string;
  readonly inputKind: 'program' | 'multisig' | 'wallet' | 'pda' | 'account';
  readonly programData: string | null;
  readonly upgradeAuthority: string | null;
  readonly rows: readonly PathRow[];
  readonly root: ControlPath;
  /** Searches for a controller that proved nothing, in the order they ran. */
  readonly searches: readonly SearchNote[];
  /** Why the grade is what it is, when the plain grade reason would not say it (see reasonOf). */
  readonly note?: ReasonNote;
}

/** native: a built-in program. other_loader: a program on a loader this check does not read. data_account: an account
 * of another program that is on the curve, so it looks like a wallet key but its data is the owning program's. */
export type ReasonNote = 'native' | 'other_loader' | 'data_account';

/** The control path of one address. Null when the account does not exist; throws when a read fails. */
export async function readControl(rpc: Rpc, address: string): Promise<ProgramAnswer | null> {
  const acct = await readAccount(rpc, address);
  const rows: PathRow[] = [];
  const searches: SearchNote[] = [];
  if (acct === null) {
    // An empty address (0 lamports, so no account) can still be a Squads vault or DAO treasury that holds an authority:
    // when it is off the curve, look for its controller the same way as a funded one. No history at all: no account.
    if (isOnCurve(address) !== false) return null;
    const root = await resolvePda(rpc, address, rows, true, searches);
    if (root.kind === 'pda_other' && searches.every((n) => n.signatures === 0)) return null;
    rows.unshift({ role: 'wallet', address, path: root });
    return { address, inputKind: 'pda', programData: null, upgradeAuthority: null, rows, root, searches };
  }
  if (acct.executable && acct.owner === LOADER) {
    const pd = programDataAddress(acct.bytes);
    if (!pd) throw new ReadFailed('the program account has no programdata address');
    const pdAcct = await readAccount(rpc, pd);
    if (!pdAcct) throw new ReadFailed('the programdata account is missing');
    const parsed = parseProgramData(pdAcct.bytes);
    if (!parsed) throw new ReadFailed('the programdata account is not in the expected layout');
    const auth = parsed.authority;
    let root: ControlPath;
    if (auth === null) {
      root = { kind: 'immutable' };
      rows.push({ role: 'upgrade-authority', address: null, path: root });
    } else if (isOnCurve(auth) === true) {
      root = classifyAuthorityAddress(auth);
      rows.push({ role: 'upgrade-authority', address: auth, path: root });
    } else {
      const authAcct = await readAccount(rpc, auth);
      const at = rows.length;
      root = authAcct && authAcct.owner === PROGRAMS.squadsV4 && parseMultisig(authAcct.bytes) !== null ? await resolveMultisig(rpc, auth, authAcct, rows, true, searches) : await resolveAuthority(rpc, auth, authAcct, rows, true, searches);
      rows.splice(at, 0, { role: 'upgrade-authority', address: auth, path: root });
    }
    return { address, inputKind: 'program', programData: pd, upgradeAuthority: auth, rows, root, searches };
  }
  if (acct.executable) {
    // Never graded from its address: a program's address says nothing about who can change it.
    if (FIXED_LOADERS.includes(acct.owner) || acct.owner === NATIVE_LOADER) {
      const root: ControlPath = { kind: 'immutable' };
      rows.push({ role: 'upgrade-authority', address: null, path: root });
      return { address, inputKind: 'program', programData: null, upgradeAuthority: null, rows, root, searches, ...(acct.owner === NATIVE_LOADER ? { note: 'native' as const } : {}) };
    }
    const root: ControlPath = { kind: 'unknown' };
    rows.push({ role: 'program', address, path: root });
    return { address, inputKind: 'program', programData: null, upgradeAuthority: null, rows, root, searches, note: 'other_loader' };
  }
  if (acct.owner === PROGRAMS.squadsV4 && parseMultisig(acct.bytes) !== null) {
    const root = await resolveMultisig(rpc, address, acct, rows, true, searches);
    return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root, searches };
  }
  if (acct.owner === SQUADS_V3_PROGRAM) {
    // A Squads v3 multisig typed in directly, graded as resolvePda's v3 branch grades one reached through a program:
    // its threshold of all members, no time lock and no config authority (v3 has neither).
    const v3 = parseSquadsV3Ms(acct.bytes);
    if (v3 !== null) {
      const root: ControlPath = { kind: 'multisig', threshold: v3.threshold, voters: v3.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: countProgramVoters(v3.members) };
      rows.push({ role: 'multisig', address, path: root });
      for (const m of v3.members) rows.push({ role: 'member', address: m, path: classifyAuthorityAddress(m), voter: true });
      return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root, searches };
    }
  }
  if (acct.owner === SERUM_MULTISIG_PROGRAM) {
    const serum = parseSerumMultisig(acct.bytes);
    if (serum !== null) return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root: serumPath(address, serum, rows), searches };
  }
  const plain = classifyAuthorityAddress(address);
  if (plain.kind === 'one_key' && acct.owner !== ZERO_KEY) {
    // On the curve, but owned by another program (a token mint, a token account): its key, if anyone holds it, does not
    // control the account's data. Not a wallet, so not judged.
    const root: ControlPath = { kind: 'unknown' };
    rows.push({ role: 'account', address, path: root });
    return { address, inputKind: 'account', programData: null, upgradeAuthority: null, rows, root, searches, note: 'data_account' };
  }
  const at = rows.length;
  const root = plain.kind === 'pda_other' && (acct.owner === ZERO_KEY || GOVERNANCE_PROGRAMS.includes(acct.owner)) ? await resolveAuthority(rpc, address, acct, rows, true, searches) : plain;
  rows.splice(at, 0, { role: 'wallet', address, path: root });
  return { address, inputKind: root.kind === 'one_key' ? 'wallet' : 'pda', programData: null, upgradeAuthority: null, rows, root, searches };
}

/** Seconds as plain words: whole days, hours or minutes when they divide evenly, else seconds. */
export function durationWords(s: number): string {
  const unit = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (s > 0 && s % 86400 === 0) return unit(s / 86400, 'day');
  if (s > 0 && s % 3600 === 0) return unit(s / 3600, 'hour');
  if (s > 0 && s % 60 === 0) return unit(s / 60, 'minute');
  return unit(s, 'second');
}

/**
 * The plain reason printed with a grade. `ownWait`: the wait of the
 * DAO itself, when the wait of the path is shorter (or did not read) because of who can change its governance program.
 */
export function reasonOf(grade: Grade, keys: number | null, windowSeconds: number | null, unproven: boolean, note?: ReasonNote, ownWait?: number): string {
  if (grade === 'dao_pda' && ownWait !== undefined) {
    const start = `A DAO vote controls it, then a wait of ${durationWords(ownWait)}. But another DAO can change the governance program it runs on`;
    const votes = 'Who can vote and how many votes it needs were not read';
    if (windowSeconds === null) return `${start}, and the wait after that vote did not read. ${votes}, so it counts as weak.`;
    return windowSeconds > 0 ? `${start}, after its own vote and a shorter wait of ${durationWords(windowSeconds)}. ${votes}.` : `${start}, with no wait after its own vote. ${votes}, so it counts as weak.`;
  }
  if (note === 'native') return 'Built into Solana itself: only a network-wide upgrade of the validator software can change it.';
  if (note === 'other_loader') return 'It is a program on a loader this check does not read. Treat it as unknown.';
  if (note === 'data_account') return 'It is a data account of another program, not a wallet or a program, so this check cannot judge it. Treat it as unknown.';
  const k = keys ?? 0;
  const wait = windowSeconds !== null && windowSeconds > 0 ? `after a wait of ${durationWords(windowSeconds)}` : 'with no waiting time';
  const base: Record<Grade, string> = {
    immutable: 'Nobody can change it: there is no upgrade authority.',
    one_key_no_window: 'One key can take control, with no waiting time.',
    one_key: `One key can take control, ${wait}.`,
    few_keys_no_window: `${k} keys can take control, with no waiting time.`,
    few_keys_with_window: `${k} keys can take control, ${wait}.`,
    council_no_window: `${k} keys are needed to take control, with no waiting time.`,
    council_with_window: `${k} keys are needed to take control, ${wait}.`,
    dao_pda: windowSeconds !== null && windowSeconds > 0 ? `A DAO vote controls it, then a wait of ${durationWords(windowSeconds)} before the change runs. Who can vote and how many votes it needs were not read.` : `${windowSeconds === null ? 'A DAO vote controls it. The wait after the vote did not read.' : 'A DAO vote controls it, with no wait before the change runs.'} Who can vote and how many votes it needs were not read, so it counts as weak.`,
    pda_other: 'Another program controls it, and this check could not prove which one. Treat it as unknown.',
    unknown: 'Its control did not read. Treat it as unknown.',
  };
  return unproven ? `${base[grade]} Its settings can be changed by an address this check could not prove, so it may take fewer keys.` : base[grade];
}

/** The sentence for voters that are program addresses, empty when there are none. */
export function programVotersWords(n: number): string {
  if (n <= 0) return '';
  return ` ${n === 1 ? '1 of its voters is a program address, not a key' : `${n} of its voters are program addresses, not keys`}. Who controls ${n === 1 ? 'it' : 'them'} was not read, so it may take fewer keys.`;
}

/** `unproven=`: yes when an address on the path could not be proven, which is all that the grade pda_other means. */
const unprovenWord = (g: { readonly grade: Grade; readonly unproven: boolean }): string => (g.unproven || g.grade === 'pda_other' ? 'yes' : 'no');

function rowLine(r: PathRow): string {
  const g = gradeOf(r.path);
  const kind = r.path.kind === 'one_key' && r.address !== null && isOnCurve(r.address) === false ? 'pda_other' : r.path.kind;
  const extra =
    r.path.kind === 'multisig'
      ? ` threshold=${r.path.threshold} voters=${r.path.voters} time-lock=${r.path.timeLockSeconds}s`
      : r.path.kind === 'dao_pda' && typeof r.path.votingSeconds === 'number'
        ? ` voting=${r.path.votingSeconds}s`
        : '';
  return `PATH role=${r.role} address=${r.address ?? 'none'} kind=${kind} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} grade=${g.grade} unproven=${unprovenWord(g)}${extra}${r.role === 'member' && r.voter !== undefined ? ` voter=${r.voter ? 'yes' : 'no'}` : ''}`;
}

/** `check program <address...>`: exit 0 when every address was checked, 1 when --fail-on-weak flags a weak control, 2 when one did not read or does not exist. */
export async function checkPrograms(addresses: readonly string[], io: { rpc: Rpc; say: (l: string) => void; failOnWeak?: boolean; waitFloor?: number }): Promise<0 | 1 | 2> {
  let unread = 0;
  let weak = 0;
  for (const a of addresses) {
    try {
      const r = await readControl(io.rpc, a);
      if (r === null) {
        unread += 1;
        io.say(`NOT-CHECKED ${a} no account`);
        continue;
      }
      io.say(`PROGRAM ${a} kind=${r.inputKind} programdata=${r.programData ?? 'none'} upgrade-authority=${r.upgradeAuthority ?? 'none'}`);
      for (const row of r.rows) io.say(rowLine(row));
      for (const n of r.searches) io.say(`SEARCH address=${n.address} signatures=${n.signatures} complete=${n.complete ? 'yes' : 'no'} transactions=${n.transactions} found=none`);
      const g = gradeOf(r.root);
      const dao = r.rows.find((row) => row.role === 'governance')?.path;
      const daoWait = dao?.kind === 'dao_pda' ? (dao.holdUpSeconds ?? 0) : 0;
      const ownWait = g.grade === 'dao_pda' && daoWait > (g.windowSeconds ?? 0) ? daoWait : undefined;
      if (isWeakControl(g, io.waitFloor ?? 0)) weak += 1;
      io.say(`CONTROL ${a} grade=${g.grade} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} unproven=${unprovenWord(g)} reason=${JSON.stringify(reasonOf(g.grade, g.keysToTake, g.windowSeconds, g.settingsUnproven ?? g.unproven, r.note, ownWait) + programVotersWords(g.programVoters ?? 0) + ((g.paths ?? []).some((p) => isMinorityCouncil(p, io.waitFloor ?? 0)) ? ' Fewer than half of its voters can approve, so it counts as weak.' : ''))}`);
    } catch (e) {
      unread += 1;
      io.say(`NOT-CHECKED ${a} ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  io.say(io.failOnWeak ? `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${weak} weak, ${unread} not checked` : `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${unread} not checked`);
  return unread > 0 ? 2 : io.failOnWeak && weak > 0 ? 1 : 0;
}
