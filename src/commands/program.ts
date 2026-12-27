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
 * hard that is. Read only, at most WORST_CASE_READS (38) reads per address:
 *   3   the address, its programdata, and the upgrade authority
 *   17  finding who controls an authority that is a program derived address: its signature list (up to 10 pages of
 *       1,000, back to its first use) + up to 6 transactions (the 2 oldest, then the 4 newest) + the controller's account
 *   18  the same once more for a Squads v4 multisig's config authority
 * Nothing deeper is read; a path that would need more says `unproven=yes`, and a SEARCH line says how far it went.
 *
 * A CONTROLLER IS PROVEN BY SEED DERIVATION ONLY, never by a name list:
 *   Squads v4 vault       ["multisig", multisig, "vault", index u8] under SQDS4ep65...
 *   Squads v3 authority   ["squad", multisig, index u32 LE, "authority"] under SMPLecH5...
 *   DAO native treasury   ["native-treasury", governance] under the program that owns the governance account, AND that
 *                         program must be one of GOVERNANCE_PROGRAMS. Seeds alone prove nothing: any program can sign
 *                         for addresses it derives, so a one-key program could otherwise pass as a DAO.
 * WHICH TRANSACTIONS ARE READ: a DAO treasury is named beside its governance account in the transaction that created
 * it, and a busy account's newest transactions are often unsolicited token drops. So the list is paged back to the
 * account's first use, and the TWO OLDEST are read first, then the newest four.
 *
 * Lines: PROGRAM, PATH (one per hop), CONTROL (the grade and a reason), or NOT-CHECKED when a read failed (exit 2).
 */

export const SQUADS_V3_PROGRAM = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';

/**
 * The only SPL Governance deployments whose treasuries count as a DAO.
 *   GovER5   the default spl-governance instance (solana-program-library governance/README.md)
 *   dgov7    Drift DAO's own deployment (Realms registry public/realms/mainnet-beta.json, realm FVVXu18a)
 * The test instance is deliberately not listed.
 */
export const GOVERNANCE_PROGRAMS: readonly string[] = ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf'];

export const LIMITS = { signaturePages: 10, pageSize: 1000, oldest: 2, newest: 4 } as const;
const DISCOVERY_READS = LIMITS.signaturePages + LIMITS.oldest + LIMITS.newest + 1;
export const WORST_CASE_READS = 3 + DISCOVERY_READS + (1 + DISCOVERY_READS);

const LOADER = PROGRAMS.loaderV3;
/** Loaders whose programs cannot be upgraded at all: no upgrade instruction exists for them. */
const FIXED_LOADERS: readonly string[] = ['BPFLoader1111111111111111111111111111111111', 'BPFLoader2111111111111111111111111111111111'];
/** Built-in programs: only a validator software upgrade, adopted by the network, changes them. */
const NATIVE_LOADER = 'NativeLoader1111111111111111111111111111111';
const SQUADS_V3_MS_DISC = createHash('sha256').update('account:Ms').digest().subarray(0, 8);
const GOVERNANCE_V2_TYPES: readonly number[] = [18, 19, 20, 21];
const SQUADS_V3_MAX_INDEX = 4;
const SQUADS_V4_MAX_VAULT = 4;

class ReadFailed extends Error {}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface AccountRead {
  readonly owner: string;
  readonly executable: boolean;
  readonly bytes: Buffer;
}

async function readAccount(rpc: Rpc, address: string): Promise<AccountRead | null> {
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

/** GovernanceV2 and its twins: account type, realm 32, seed 32, reserved u32, vote threshold (tag 0/1 + u8, or tag 2), min weight u64, hold-up u32, voting time u32. */
export function parseGovernanceTimes(b: Uint8Array): { readonly holdUpSeconds: number; readonly votingSeconds: number } | null {
  const buf = Buffer.from(b);
  if (buf.length < 1 || !GOVERNANCE_V2_TYPES.includes(buf[0]!)) return null;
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
  readonly role: 'upgrade-authority' | 'multisig' | 'config-authority' | 'member' | 'wallet' | 'governance' | 'program' | 'account';
  readonly address: string | null;
  readonly path: ControlPath;
  /** On a member row: whether the member can vote. A member without the vote permission cannot approve (AG CC439). */
  readonly voter?: boolean;
}

type Controller = { readonly kind: 'squadsV4'; readonly multisig: string } | { readonly kind: 'squadsV3'; readonly multisig: string } | { readonly kind: 'governance'; readonly governance: string; readonly program: string };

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

async function resolvePda(rpc: Rpc, target: string, rows: PathRow[], followConfig: boolean, searches: SearchNote[]): Promise<ControlPath> {
  const found = await discoverController(rpc, target, searches);
  if (found === null) return { kind: 'pda_other', address: target };
  if (found.kind === 'governance') {
    const g = await readAccount(rpc, found.governance);
    const times = g && g.owner === found.program ? parseGovernanceTimes(g.bytes) : null;
    if (times === null) return { kind: 'pda_other', address: target };
    const path: ControlPath = { kind: 'dao_pda', address: target, holdUpSeconds: times.holdUpSeconds, votingSeconds: times.votingSeconds };
    rows.push({ role: 'governance', address: found.governance, path });
    return path;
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
  if (!ms || ms.owner !== PROGRAMS.squadsV4 || parseMultisig(ms.bytes) === null) return { kind: 'pda_other', address: target };
  return resolveMultisig(rpc, found.multisig, ms, rows, followConfig, searches);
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
      } else cfgPath = await resolvePda(rpc, cfg, rows, false, searches);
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
      root = authAcct && authAcct.owner === PROGRAMS.squadsV4 && parseMultisig(authAcct.bytes) !== null ? await resolveMultisig(rpc, auth, authAcct, rows, true, searches) : await resolvePda(rpc, auth, rows, true, searches);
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
  const plain = classifyAuthorityAddress(address);
  if (plain.kind === 'one_key' && acct.owner !== ZERO_KEY) {
    // On the curve, but owned by another program (a token mint, a token account): its key, if anyone holds it, does not
    // control the account's data. Not a wallet, so not judged.
    const root: ControlPath = { kind: 'unknown' };
    rows.push({ role: 'account', address, path: root });
    return { address, inputKind: 'account', programData: null, upgradeAuthority: null, rows, root, searches, note: 'data_account' };
  }
  const at = rows.length;
  const root = plain.kind === 'pda_other' && acct.owner === ZERO_KEY ? await resolvePda(rpc, address, rows, true, searches) : plain;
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

/** The plain reason printed with a grade. DRAFT wording: these sentences are on the words sheet. */
export function reasonOf(grade: Grade, keys: number | null, windowSeconds: number | null, unproven: boolean, note?: ReasonNote): string {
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
      if (isWeakControl(g, io.waitFloor ?? 0)) weak += 1;
      io.say(`CONTROL ${a} grade=${g.grade} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} unproven=${unprovenWord(g)} reason=${JSON.stringify(reasonOf(g.grade, g.keysToTake, g.windowSeconds, g.settingsUnproven ?? g.unproven, r.note) + programVotersWords(g.programVoters ?? 0) + ((g.paths ?? []).some((p) => isMinorityCouncil(p, io.waitFloor ?? 0)) ? ' Fewer than half of its voters can approve, so it counts as weak.' : ''))}`);
    } catch (e) {
      unread += 1;
      io.say(`NOT-CHECKED ${a} ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  io.say(io.failOnWeak ? `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${weak} weak, ${unread} not checked` : `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${unread} not checked`);
  return unread > 0 ? 2 : io.failOnWeak && weak > 0 ? 1 : 0;
}
