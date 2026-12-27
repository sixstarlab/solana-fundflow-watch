// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Encode } from '../base58';
import { PROGRAMS, type SquadsMultisigConfig, decodeInstruction, lookupTableAddresses, squadsLookupTables, squadsMultisigConfig } from '../decode';
import { MAX_TX_VERSION, PROGRESS_EVERY, type Rpc, accountBytes, iso, windowOf } from '../rpc';
import { RULES_AS_BUILT, RULES_BASE, type SolEvent, evaluateSolana, weakCouncilReasons } from '../rules';
import { gradeOf, isWeakControl } from '../keySafety';
import { type SolTransaction, TxReadError, TxVersionReadError, innerUnreadLine, readTransaction } from '../tx';
import { fieldWords } from './incident';

/**
 * `replay incident drift`: a program-control replay. Over a window it finds, ON THE CHAIN, who controls the program (its
 * programdata, upgrade authority, the protocol's admin key, the Squads multisigs named in their transactions, and those
 * multisigs' members as council keys, round by round), reads every transaction of theirs in the window, and runs the
 * control rules twice: `off` with the base rules only, `on` with the Squads proposal, durable nonce and nonce scan rules
 * added. All of these rules were written after the Drift incident; the replay says what they see today.
 *
 * "NOW" is printed wherever a value is today's state rather than the state at the time.
 */

export interface DriftCase {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly kind: 'program-control';
  readonly program: string;
  readonly from: string;
  readonly to: string;
  readonly maxPagesPerAddress: number;
  readonly adminAccounts: readonly { readonly label: string; readonly address: string; readonly account: string; readonly pubkeyOffset: number }[];
  readonly extraAddresses: readonly string[];
  readonly multisigs: readonly string[];
  readonly councilKeys: readonly string[];
  readonly mints: readonly string[];
}

export interface DriftIo {
  readonly rpc: Rpc;
  readonly say: (line: string) => void;
}

export const MAX_DISCOVERY_ROUNDS = 4;
export { PROGRESS_EVERY };
const SQUADS_V3 = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';
const sha8 = (s: string): Buffer => createHash('sha256').update(s).digest().subarray(0, 8);
export const MULTISIG_DISCRIMINATOR = sha8('account:Multisig');
export const MULTISIG_CREATE_V2 = sha8('global:multisig_create_v2');
const b58 = (b: Uint8Array): string => base58Encode(Uint8Array.from(b));

/** loader-v3 ProgramData: u32 3, u64 slot, Option<Pubkey> upgrade authority. Null when the bytes are not ProgramData. */
export function parseProgramData(bytes: Buffer): { slot: number; authority: string | null } | null {
  if (bytes.length < 13 || bytes.readUInt32LE(0) !== 3) return null;
  const slot = Number(bytes.readBigUInt64LE(4));
  const tag = bytes[12];
  if (tag === 0) return { slot, authority: null };
  if (tag !== 1 || bytes.length < 45) return null;
  return { slot, authority: b58(bytes.subarray(13, 45)) };
}

/**
 * The weak= reasons of a WEAK-COUNCIL line. One rule with `check multisig` and `check program` (AG CC440 A13, 2026-12-20):
 * 'few' also when check program would grade these settings weak (one key behind a wait, two or three keys with no wait).
 * The ALERT rules are unchanged: weakCouncilReasons alone still decides SA-597, and the replay results rest on it.
 */
export function councilWeakReasons(c: SquadsMultisigConfig): string[] {
  const reasons = [...weakCouncilReasons(c)];
  if (!reasons.includes('few') && isWeakControl(gradeOf({ kind: 'multisig', threshold: c.threshold, voters: c.voters, timeLockSeconds: c.timeLock, configAuthority: null }))) reasons.unshift('few');
  return reasons;
}

/**
 * A Squads v4 Multisig account's threshold, time lock and member keys, with whether each member can vote. Null when the
 * bytes are not one. Each member is 32 key bytes and one permissions byte (Initiate 1, Vote 2, Execute 4); a member
 * without Vote cannot approve, so it is not one of the keys that can take control (AG CC439, 2026-12-20: Drift's 7qipz
 * printed 7 members under voters=6).
 */
export function parseMultisig(bytes: Buffer): { threshold: number; timeLock: number; members: string[]; votes: boolean[] } | null {
  if (bytes.length < 8 + 32 + 32 + 2 + 4 + 8 + 8 + 1 || !bytes.subarray(0, 8).equals(MULTISIG_DISCRIMINATOR)) return null;
  let at = 8 + 32 + 32;
  const threshold = bytes.readUInt16LE(at);
  at += 2;
  const timeLock = bytes.readUInt32LE(at);
  at += 4 + 8 + 8;
  at += bytes[at] === 1 ? 33 : 1;
  at += 1;
  if (bytes.length < at + 4) return null;
  const n = bytes.readUInt32LE(at);
  at += 4;
  if (bytes.length < at + n * 33) return null;
  const members: string[] = [];
  const votes: boolean[] = [];
  for (let i = 0; i < n; i += 1) {
    members.push(b58(bytes.subarray(at + i * 33, at + i * 33 + 32)));
    votes.push((bytes[at + i * 33 + 32]! & 2) !== 0);
  }
  return { threshold, timeLock, members, votes };
}

/** A Squads v4 multisig_create_v2's settings at birth (MultisigCreateArgsV2); the multisig is account 2. */
export function parseMultisigCreate(data: Uint8Array): SquadsMultisigConfig | null {
  const d = Buffer.from(data);
  if (d.length < 8 || !d.subarray(0, 8).equals(MULTISIG_CREATE_V2)) return null;
  let at = 8;
  const need = (n: number): Buffer => {
    if (d.length < at + n) throw new Error('short');
    const out = d.subarray(at, at + n);
    at += n;
    return out;
  };
  try {
    const tag = need(1)[0]!;
    if (tag > 1) return null;
    const configAuthority = tag === 1 ? b58(need(32)) : null;
    const threshold = need(2).readUInt16LE(0);
    const members = need(4).readUInt32LE(0);
    let voters = 0;
    for (let i = 0; i < members; i += 1) {
      need(32);
      if ((need(1)[0]! & 2) !== 0) voters += 1;
    }
    const timeLock = need(4).readUInt32LE(0);
    return { threshold, timeLock, voters, members, configAuthority };
  } catch {
    return null;
  }
}

/** The nonce account and authority a System InitializeNonceAccount (6) or AuthorizeNonceAccount (7) sets, or null. */
export function nonceSetup(ix: { programId: string; accounts: readonly string[]; data: Uint8Array }): { event: string; nonce: string; authority: string } | null {
  if (ix.programId !== PROGRAMS.system || ix.data.length < 36) return null;
  const d = Buffer.from(ix.data);
  const tag = d.readUInt32LE(0);
  if (tag !== 6 && tag !== 7) return null;
  return { event: tag === 6 ? 'initialize' : 'authorize', nonce: ix.accounts[0] ?? '?', authority: b58(d.subarray(4, 36)) };
}

const isNonceFirst = (t: SolTransaction): boolean => {
  const f = t.instructions[0];
  return t.success && f !== undefined && f.programId === PROGRAMS.system && f.data.length >= 4 && Buffer.from(f.data).readUInt32LE(0) === 4;
};

export function alertLine(mode: string, e: SolEvent, t: number | undefined): string {
  return `ALERT ${mode} ${iso(t)} ${e.alertId} ${e.kind} sig=${e.signature} ${fieldWords(e.fields)}`;
}

/**
 * What did not read is counted, printed on the REPLAY line as `not-read=<n>`, and returned: a programdata account that
 * does not read stops the run (it is never printed as no upgrade authority), and a transaction the node does not hand
 * over, a nonce scan that did not read, a listing that stopped at its page cap, or discovery that stopped make the run's
 * exit code 2 (grant bug hunt M2, 2026-12-18).
 */
export async function replayDrift(cfg: DriftCase, io: DriftIo): Promise<{ off: number; on: number; notRead: number }> {
  const { rpc, say } = io;
  const from = Math.floor(Date.parse(cfg.from) / 1000);
  const to = Math.floor(Date.parse(cfg.to) / 1000);
  say(`WINDOW ${cfg.from} to ${cfg.to}`);
  const program = await accountBytes(rpc, cfg.program);
  if (!program || program.bytes.length < 36 || program.bytes.readUInt32LE(0) !== 2) throw new Error(`${cfg.program} is not an upgradeable program`);
  const programData = b58(program.bytes.subarray(4, 36));
  const pd = await accountBytes(rpc, programData);
  const pdState = pd ? parseProgramData(pd.bytes) : null;
  if (!pdState) throw new Error(`the programdata account ${programData} of ${cfg.program} did not read, so its upgrade authority is not known`);
  let notRead = 0;
  say(`FOUND program=${cfg.program} programdata=${programData} upgrade-authority-NOW=${pdState.authority ?? 'none'} last-deploy-slot-NOW=${pdState.slot}`);

  const times = new Map<string, number>();
  const failed = new Set<string>();
  const txs = new Map<string, SolTransaction>();
  const listed = async (address: string, label: string) => {
    const r = await windowOf(rpc, address, from, to, cfg.maxPagesPerAddress, undefined, (page, n, oldest) => say(`PROGRESS signatures ${label} ${address} page=${page} in-window=${n} oldest-seen=${iso(oldest)}`));
    say(`COVERAGE ${label} ${address} signatures=${r.rows.length} pages=${r.pages} oldest-seen=${iso(r.oldestSeen)} ${r.status}`);
    if (r.status === 'PARTIAL' || r.status === 'UNTIMED') notRead += 1;
    // Its whole history is after the window: today's holder of the role did not hold it then.
    if (r.status === 'ENDED' && r.oldestSeen !== null && r.oldestSeen > to) say(`HISTORY-AFTER-WINDOW ${label} ${address} first-seen=${iso(r.oldestSeen)}: this address has no history in the window. If another address held this role then, name it with --also.`);
    for (const row of r.rows) {
      if (row.blockTime !== null) times.set(row.signature, row.blockTime);
      if (row.failed) failed.add(row.signature);
    }
    return r.rows;
  };
  const fetchAll = async (rows: readonly { signature: string; slot: number; failed: boolean }[], into: Map<string, SolTransaction> = txs) => {
    let seen = 0;
    for (const row of rows) {
      // Printed once the previous rows are done, so the count is what has been read.
      if (seen > 0 && seen % PROGRESS_EVERY === 0) say(`PROGRESS transactions read=${seen} of ${rows.length}`);
      seen += 1;
      if (txs.has(row.signature) || into.has(row.signature)) continue;
      if (row.failed) {
        into.set(row.signature, { signature: row.signature, slot: row.slot, success: false, instructions: [] });
        continue;
      }
      const raw = await rpc('getTransaction', [row.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: MAX_TX_VERSION }]);
      if (raw === null) {
        notRead += 1;
        say(`MISSING ${row.signature} (the node holds no copy; not judged)`);
        continue;
      }
      try {
        const t = readTransaction(row.signature, raw);
        if (t.innerUnread) {
          notRead += 1;
          say(innerUnreadLine(row.signature));
        }
        into.set(row.signature, t);
      } catch (e) {
        if (!(e instanceof TxReadError) || e instanceof TxVersionReadError) throw e;
        notRead += 1;
        say(`MISSING ${row.signature} (${e.message})`);
      }
    }
    if (rows.length >= PROGRESS_EVERY) say(`PROGRESS transactions read=${rows.length} of ${rows.length}`);
  };

  const admins: [string, string][] = [];
  for (const a of cfg.adminAccounts) {
    const acct = await accountBytes(rpc, a.address);
    if (!acct || acct.owner !== cfg.program || acct.bytes.length < a.pubkeyOffset + 32 || !acct.bytes.subarray(0, 8).equals(sha8(`account:${a.account}`))) {
      say(`NOT-FOUND admin ${a.label} ${a.address} (not a ${a.account} account of the program; its admin is not watched)`);
      continue;
    }
    const admin = b58(acct.bytes.subarray(a.pubkeyOffset, a.pubkeyOffset + 32));
    admins.push([admin, `admin-NOW ${a.label}`]);
    say(`FOUND admin-NOW ${a.label}=${admin} (from ${a.address})`);
  }
  const seeds: [string, string][] = [[programData, 'programdata'], ...(pdState?.authority ? [[pdState.authority, 'upgrade-authority-NOW'] as [string, string]] : []), ...admins, ...cfg.extraAddresses.map((a): [string, string] => [a, 'extra'])];
  for (const [a, label] of seeds) await fetchAll(await listed(a, label));

  // Discovery in rounds: the Squads v4 multisigs named in every transaction read so far, their members as council keys, and
  // the council keys' own transactions, until a round finds nothing new. A multisig closed since is still taken when a
  // successful Squads v4 instruction in the window ran against it (GONE-NOW).
  const multisigs: string[] = [];
  const council = new Set(cfg.councilKeys);
  const tried = new Set<string>();
  const listedKeys = new Set<string>();
  const named = new Set(cfg.multisigs);
  const usedBySquads = (c: string) => [...txs.values()].filter((t) => t.success && t.instructions.some((ix) => ix.programId === PROGRAMS.squadsV4 && ix.accounts[0] === c)).length;
  for (let round = 1; ; round++) {
    for (const k of council) {
      if (listedKeys.has(k)) continue;
      listedKeys.add(k);
      await fetchAll(await listed(k, 'council-key'));
    }
    for (const t of txs.values()) for (const ix of t.instructions) if (ix.programId === PROGRAMS.squadsV4 && ix.accounts[0]) named.add(ix.accounts[0]);
    const fresh = [...named].filter((c) => !tried.has(c));
    if (fresh.length === 0) break;
    if (round > MAX_DISCOVERY_ROUNDS) {
      notRead += fresh.length;
      say(`DISCOVERY STOPPED at round ${MAX_DISCOVERY_ROUNDS}; ${fresh.length} candidate(s) not read: ${fresh.join(',')}`);
      break;
    }
    const found: string[] = [];
    for (const c of fresh) {
      tried.add(c);
      const acct = await accountBytes(rpc, c);
      if (!acct) {
        const n = usedBySquads(c);
        if (n === 0) continue;
        found.push(c);
        say(`FOUND multisig=${c} GONE-NOW (no account today; ${n} successful Squads v4 transaction(s) in the window ran against it) threshold-NOW=? time-lock-NOW=?`);
        continue;
      }
      const ms = acct.owner === PROGRAMS.squadsV4 ? parseMultisig(acct.bytes) : null;
      if (!ms) {
        say(`SKIPPED candidate=${c} owner=${acct.owner} (not a Squads v4 multisig NOW)`);
        continue;
      }
      found.push(c);
      for (const m of ms.members) council.add(m);
      // Every member's key is watched, a member that cannot vote too: it can still propose or execute. The count beside the
      // threshold is the voters alone, as `check multisig` and `check program` count them.
      const voters = ms.votes.filter((v) => v).length;
      say(`FOUND multisig=${c} threshold-NOW=${ms.threshold} of ${voters} time-lock-NOW=${ms.timeLock}s${voters === ms.members.length ? '' : ` members=${ms.members.length}`}`);
    }
    if (round > 1) say(`DISCOVERY round=${round} new-multisigs=${found.length}`);
    multisigs.push(...found);
    for (const m of found) await fetchAll(await listed(m, 'multisig'));
  }
  const squadsSeen = new Map<string, number>();
  for (const t of txs.values()) for (const ix of t.instructions) if (ix.programId === PROGRAMS.squadsV4 || ix.programId === SQUADS_V3) squadsSeen.set(ix.programId, (squadsSeen.get(ix.programId) ?? 0) + 1);
  for (const [p, n] of squadsSeen) say(`SQUADS-PROGRAM ${p === PROGRAMS.squadsV4 ? 'v4' : 'v3 (NOT DECODED)'} ${p} instructions=${n}`);

  const ordered = [...txs.values()].sort((a, b) => a.slot - b.slot);
  const nonceTargets = new Set([cfg.program, programData, ...multisigs]);
  for (const t of ordered) {
    if (!isNonceFirst(t)) continue;
    const names = t.instructions.flatMap((ix) => [ix.programId, ...ix.accounts]);
    const programs = [...new Set(t.instructions.map((ix) => ix.programId))];
    const sq = [...new Set(t.instructions.filter((ix) => ix.programId === PROGRAMS.squadsV4 && ix.accounts[0]).map((ix) => ix.accounts[0]))];
    say(`NONCE-FIRST ${iso(times.get(t.signature))} sig=${t.signature} nonce=${t.instructions[0]!.accounts[0] ?? '?'} watched=${names.find((k) => nonceTargets.has(k)) ?? 'none'} programs=${programs.join(',')} squads-multisigs=${sq.join(',') || 'none'}`);
  }
  // Lookup tables the window's Squads vault messages name, read NOW (a table only grows, so an old index still names the same key).
  const lookupTables = new Map<string, readonly string[]>();
  const tablesTried = new Set<string>();
  const readTables = async (list: readonly SolTransaction[]): Promise<void> => {
    for (const table of new Set(list.flatMap((t) => t.instructions.flatMap((ix) => squadsLookupTables(ix))))) {
      if (tablesTried.has(table)) continue;
      tablesTried.add(table);
      const acct = await accountBytes(rpc, table);
      const addresses = acct ? lookupTableAddresses(acct.owner, Uint8Array.from(acct.bytes)) : null;
      if (addresses) lookupTables.set(table, addresses);
      // A table that did not read leaves accounts, and so a program, unnamed: the window is not read whole (AG CC438 F3).
      else notRead += 1;
      say(addresses ? `LOOKUP-TABLE ${table} addresses=${addresses.length}` : `LOOKUP-TABLE ${table} NOT-READ (gone, or not a lookup table; its accounts stay labelled)`);
    }
  };
  // A proposal on a watched multisig that still names a lookup entry after its table read did not read whole: the table
  // does not hold that index yet, so the account, perhaps the program, stays unnamed (grant break g2, 2026-12-19). A
  // table that did not read is counted above. A proposal that does not decode is counted with the MALFORMED lines below.
  const checkEntries = (list: readonly SolTransaction[]): void => {
    for (const t of list) {
      if (!t.success) continue;
      for (const ix of t.instructions) {
        if (ix.programId !== PROGRAMS.squadsV4) continue;
        let d;
        try {
          d = decodeInstruction(ix, { squadsProposals: true, lookupTables });
        } catch {
          continue;
        }
        if (d.kind !== 'SquadsVaultProposal' || d.lookupAccounts === 0 || !multisigs.includes(d.multisig)) continue;
        const labels = [...new Set(d.instructions.flatMap((i) => [i.programId, ...i.accounts]).filter((k): k is string => typeof k === 'string' && k.startsWith('lookup:')))];
        const past = labels.map((l) => l.split(':')).filter(([, table]) => table !== undefined && lookupTables.has(table));
        if (past.length === 0) continue;
        notRead += 1;
        for (const [, table, kind, n] of past) say(`LOOKUP-TABLE ${table} entry ${kind} ${n} NOT-READ sig=${t.signature} (the table holds ${lookupTables.get(table!)!.length} addresses, not that one yet; the account stays labelled)`);
      }
    }
  };
  await readTables(ordered);
  checkEntries(ordered);
  // The nonce scan: which nonce accounts each council key holds NOW (System accounts of 80 bytes with the key at byte 8),
  // plus the nonce accounts the window's nonce-first transactions used, and each one's window. Joins the `on` run only.
  const scanTxs = new Map<string, SolTransaction>();
  const nonceAccounts = new Set<string>();
  for (const t of ordered) if (isNonceFirst(t) && t.instructions[0]!.accounts[0]) nonceAccounts.add(t.instructions[0]!.accounts[0]);
  for (const k of [...council].sort()) {
    try {
      const r = await rpc('getProgramAccounts', [PROGRAMS.system, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 8 }, filters: [{ dataSize: 80 }, { memcmp: { offset: 8, bytes: k } }] }]);
      if (!Array.isArray(r)) throw new Error('answered no list');
      if (!(r as { pubkey?: unknown }[]).every((row) => typeof row?.pubkey === 'string')) throw new Error('a row is not in the expected shape');
      const found = (r as { pubkey: string }[]).map((row) => row.pubkey);
      for (const n of found) nonceAccounts.add(n);
      say(`NONCE-SCAN council-key=${k} nonce-accounts-NOW=${found.length}${found.length > 0 ? ` ${found.sort().join(',')}` : ''}`);
    } catch (e) {
      notRead += 1;
      say(`NONCE-SCAN council-key=${k} NOT-READ (${e instanceof Error ? e.message : 'it threw'})`);
    }
  }
  for (const n of [...nonceAccounts].sort()) await fetchAll(await listed(n, 'nonce-account'), scanTxs);
  // The nonce scan's transactions join the on run, so their tables are read and their entries checked the same way
  // (grant break h3, h4, 2026-12-19). A transaction already in the window's own listing was checked above.
  const scanOnly = [...scanTxs.values()].filter((t) => !txs.has(t.signature)).sort((a, b) => a.slot - b.slot);
  await readTables(scanOnly);
  checkEntries(scanOnly);
  for (const t of [...txs.values(), ...scanTxs.values()].sort((a, b) => a.slot - b.slot)) {
    if (!t.success) continue;
    for (const ix of t.instructions) {
      const s = nonceSetup(ix);
      if (s && council.has(s.authority)) say(`NONCE-SETUP ${iso(times.get(t.signature))} sig=${t.signature} ${s.event} nonce=${s.nonce} authority=${s.authority} council-key=yes in-watch-listing=${txs.has(t.signature) ? 'yes' : 'no'}`);
    }
  }
  // A weak council: settings at birth from the window's multisig_create_v2, else the account NOW. A birth line, not an alert.
  for (const m of multisigs) {
    let birth: { t: SolTransaction; c: SquadsMultisigConfig } | null = null;
    for (const t of ordered) {
      if (!t.success) continue;
      const ix = t.instructions.find((i) => i.programId === PROGRAMS.squadsV4 && i.accounts[2] === m && parseMultisigCreate(i.data));
      if (ix) {
        birth = { t, c: parseMultisigCreate(ix.data)! };
        break;
      }
    }
    let c = birth?.c ?? null;
    let settingsFrom = 'birth';
    if (!c) {
      const acct = await accountBytes(rpc, m);
      c = acct ? squadsMultisigConfig(acct.owner, Uint8Array.from(acct.bytes)) : null;
      settingsFrom = 'NOW';
    }
    if (!c) {
      say(`WEAK-COUNCIL multisig=${m} NOT-JUDGED (no birth in the window and no account today)`);
      continue;
    }
    const reasons = councilWeakReasons(c);
    say(`WEAK-COUNCIL ${birth ? `born=${iso(times.get(birth.t.signature))} sig=${birth.t.signature}` : 'born=before-window'} multisig=${m} settings-from=${settingsFrom} threshold=${c.threshold} of voters=${c.voters} time-lock=${c.timeLock}s config-authority=${c.configAuthority ?? 'none'} weak=${reasons.length > 0 ? reasons.join(',') : 'no'}`);
  }
  const watched = { programs: [{ program: cfg.program, programData }], mints: cfg.mints, multisigs, councilKeys: [...council] };
  const withScan = [...ordered, ...scanTxs.values()].sort((a, b) => a.slot - b.slot);
  const result = { off: 0, on: 0, notRead: 0 };
  for (const mode of ['off', 'on'] as const) {
    const options = mode === 'on' ? { ...RULES_AS_BUILT, ...(lookupTables.size > 0 ? { lookupTables } : {}) } : RULES_BASE;
    const out = evaluateSolana({ watched, seen: new Set(), firedNonces: new Set(), transactions: mode === 'on' ? withScan : ordered, options });
    for (const e of out.events) say(alertLine(mode, e, times.get(e.signature)));
    const first = new Map<string, number | undefined>();
    for (const e of out.events) if (!first.has(e.kind)) first.set(e.kind, times.get(e.signature));
    for (const [kind, t] of first) say(`FIRST ${mode} ${kind} ${iso(t)}`);
    for (const m of out.malformed) say(`MALFORMED ${mode} sig=${m.signature} program=${m.programId} ${m.detail}`);
    // An instruction the as-built rules could not decode is not judged, so the window did not read whole (grant break g7,
    // 2026-12-19; replay incident counts these the same way). The off run is the older rules, kept for comparison only.
    if (mode === 'on') notRead += new Set(out.malformed.map((m) => m.signature)).size;
    result[mode] = out.events.length;
  }
  say(`REPLAY ${cfg.slug}: transactions=${ordered.length} failed=${failed.size} multisigs=${multisigs.length} council-keys=${council.size} alerts-off=${result.off} alerts-on=${result.on}${scanTxs.size > 0 ? ` nonce-scan-transactions=${scanTxs.size}` : ''}${notRead > 0 ? ` not-read=${notRead}` : ''}`);
  result.notRead = notRead;
  return result;
}
