// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { burnLine } from '../cctp';
import { MAX_TX_VERSION, PROGRESS_EVERY, type Rpc, accountBytes, iso, windowOf } from '../rpc';
import { RULES_AS_BUILT, type SolWatched, evaluateSolana } from '../rules';
import { decodeProposal } from '../realms/layout';
import { base58Encode } from '../base58';
import { type SolTransaction, TxReadError, TxVersionReadError, innerUnreadLine, readTransaction } from '../tx';
import { cctpBurnsBy, walletEvents } from '../wallet';

/**
 * `replay incident <name>`: this repository's rules run over the real transactions of a past incident, as if the victim
 * team had been watching. Every rule here was written AFTER these incidents; the replay says what the rules see today,
 * not what anyone could have seen then.
 *
 * Per incident: every listed signature, plus every signature of each window address in its window (oldest first, at most
 * `maxTx`). Lines:
 *   WATCH, PROGRAMDATA, READ <id> <label> txs=<n> <complete|ENDED|EMPTY|PARTIAL|CAP>
 *   ALERT <id> <utc> <rule id> <kind> sig=<sig> <fields>
 *   FOLLOW <id> <BURN line>     a CCTP burn by a watched wallet: where its funds were sent off Solana
 *   SKIP <id> sig=<sig> <why>
 *   DAO <id> proposal=<..> drafted=<utc> lead-to-attack=<seconds>
 *   FIRST <id> attack=<utc> first-alert=<utc|none> lead=<seconds|none> alerts=<n> before-attack=<n> [not-read=<n>]
 *   NOTE <id> <text>
 *   INCIDENT <id> done | INCIDENT <id> not read: <n> of <m> transactions | INCIDENT <id> stopped: <why>
 * A transaction the node does not hand over, or that does not read, a programdata account that does not read, or a DAO
 * proposal that does not read, is NOT read: the incident ends "not read" and is not counted as read (the run's exit code
 * is then 1), never "done" (grant bug hunt H1, 2026-12-18).
 * `lead` is positive when the first alert came BEFORE the attack transaction, 0 in the same second, none with no alert.
 */

export interface IncidentCase {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly kind: 'rules';
  readonly attack: string;
  readonly signatures: readonly { readonly label: string; readonly sig: string }[];
  readonly watch: { readonly wallets: readonly string[]; readonly programs: readonly string[]; readonly mints: readonly string[]; readonly multisigs: readonly string[]; readonly councilKeys: readonly string[] };
  readonly windows: readonly { readonly address: string; readonly from: string; readonly to: string }[];
  readonly realmsProposal?: string;
  readonly note?: string;
}

export interface IncidentIo {
  readonly rpc: Rpc;
  readonly say: (line: string) => void;
  readonly maxTx: number;
  /** Stake accounts named with --stake: an unproven signature (a program address wallet) counts for these only. */
  readonly knownStake?: ReadonlySet<string>;
}

interface Alert {
  readonly t: number | null;
  readonly line: string;
}

export const fieldWords = (f: Readonly<Record<string, string>>): string =>
  Object.keys(f)
    .sort()
    .map((k) => `${k}=${f[k]}`)
    .join(' ');

/** The FIRST line's numbers from alert times and the attack time, all in seconds. */
export function firstOf(times: readonly (number | null)[], attackS: number | null): { first: number | null; lead: number | null; count: number; before: number } {
  const known = times.filter((t): t is number => typeof t === 'number').sort((a, b) => a - b);
  const first = known[0] ?? null;
  return { first, lead: first !== null && attackS !== null ? attackS - first : null, count: times.length, before: attackS === null ? 0 : known.filter((t) => t < attackS).length };
}

/** The alerts this repository's rules make for one transaction. */
export function alertsOf(inc: IncidentCase, programData: Readonly<Record<string, string>>, tx: SolTransaction, knownStake?: ReadonlySet<string>): { line: string; follow: string[] }[] {
  return judge(inc, programData, tx, knownStake).alerts;
}

/** The alerts, and the instructions the rules could not read (printed as MALFORMED, never dropped; grant bug hunt L9). */
export function judge(inc: IncidentCase, programData: Readonly<Record<string, string>>, tx: SolTransaction, knownStake?: ReadonlySet<string>): { alerts: { line: string; follow: string[] }[]; malformed: string[] } {
  const watched: SolWatched = {
    programs: inc.watch.programs.filter((p) => programData[p]).map((p) => ({ program: p, programData: programData[p]! })),
    mints: inc.watch.mints,
    multisigs: inc.watch.multisigs,
    councilKeys: inc.watch.councilKeys,
  };
  const out: { line: string; follow: string[] }[] = [];
  const judged = evaluateSolana({ watched, seen: new Set(), firedNonces: new Set(), transactions: [tx], options: RULES_AS_BUILT });
  const malformed = judged.malformed.map((m) => `sig=${m.signature} program=${m.programId} ${m.detail}`);
  for (const e of judged.events) {
    out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${fieldWords(e.fields)}`, follow: [] });
  }
  for (const wallet of inc.watch.wallets) {
    const events = walletEvents(wallet, tx, knownStake ? { knownStake } : {});
    const burns = events.some((e) => e.kind === 'WALLET_OUTFLOW') ? cctpBurnsBy(wallet, tx) : [];
    events.forEach((e, i) => out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${fieldWords(e.fields)}`, follow: i === 0 ? burns.map((b) => burnLine(iso(tx.blockTime), tx.signature, b)) : [] }));
  }
  return { alerts: out, malformed };
}

/** A program account's programdata address (loader-v3 Program state: u32 2, then 32 bytes), or null. */
export async function programDataOf(rpc: Rpc, program: string): Promise<string | null> {
  const a = await accountBytes(rpc, program);
  if (!a || a.bytes.length < 36 || a.bytes.readUInt32LE(0) !== 2) return null;
  return base58Encode(Uint8Array.from(a.bytes.subarray(4, 36)));
}

export async function replayIncident(inc: IncidentCase, io: IncidentIo): Promise<boolean> {
  const { rpc, say } = io;
  say(`INCIDENT ${inc.id} ${inc.name}`);
  try {
    const w = inc.watch;
    say(`WATCH ${inc.id} wallets=${w.wallets.join(',') || 'none'} programs=${w.programs.join(',') || 'none'} mints=${w.mints.join(',') || 'none'}${io.knownStake && io.knownStake.size > 0 ? ` stake=${[...io.knownStake].join(',')}` : ''}`);
    const programData: Record<string, string> = {};
    let unread = 0;
    for (const p of w.programs) {
      const pd = await programDataOf(rpc, p);
      if (pd) programData[p] = pd;
      else unread += 1;
      say(`PROGRAMDATA ${inc.id} ${p} ${pd ?? 'not read (its program account is not an upgradeable program, or did not read)'}`);
    }
    const sigs = new Map<string, string>();
    for (const s of inc.signatures) sigs.set(s.sig, s.label);
    say(`READ ${inc.id} listed txs=${sigs.size} complete`);
    for (const win of inc.windows) {
      const r = await windowOf(rpc, win.address, Date.parse(win.from) / 1000, Date.parse(win.to) / 1000, 200, undefined, (page, n, oldest) => say(`PROGRESS ${inc.id} signatures ${win.address} page=${page} in-window=${n} oldest-seen=${iso(oldest)}`));
      const rows = [...r.rows].reverse();
      const capped = rows.length > io.maxTx;
      for (const row of rows.slice(0, io.maxTx)) if (!sigs.has(row.signature)) sigs.set(row.signature, win.address);
      say(`READ ${inc.id} ${win.address} txs=${Math.min(rows.length, io.maxTx)} ${capped ? 'CAP' : r.status}`);
      if (r.status === 'PARTIAL' || r.status === 'UNTIMED') unread += 1;
    }
    const alerts: Alert[] = [];
    let attackS: number | null = null;
    let seen = 0;
    let txUnread = 0;
    for (const [sig, label] of sigs) {
      if (seen > 0 && seen % PROGRESS_EVERY === 0) say(`PROGRESS ${inc.id} transactions read=${seen} of ${sigs.size}`);
      seen += 1;
      const raw = await rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }]);
      if (!raw) {
        txUnread += 1;
        say(`SKIP ${inc.id} sig=${sig} not found`);
        continue;
      }
      let tx: SolTransaction;
      try {
        tx = readTransaction(sig, raw);
      } catch (e) {
        if (!(e instanceof TxReadError) || e instanceof TxVersionReadError) throw e;
        txUnread += 1;
        say(`SKIP ${inc.id} sig=${sig} ${e.message}`);
        continue;
      }
      if (tx.innerUnread) {
        txUnread += 1;
        say(innerUnreadLine(sig));
      }
      const t = tx.blockTime ?? null;
      if (label === inc.attack && t !== null) attackS = t;
      const j = judge(inc, programData, tx, io.knownStake);
      for (const a of j.alerts) {
        alerts.push({ t, line: a.line });
        say(`ALERT ${inc.id} ${iso(t)} ${a.line}`);
        for (const f of a.follow) say(`FOLLOW ${inc.id} ${f}`);
      }
      for (const m of j.malformed) say(`MALFORMED ${inc.id} ${m}`);
    }
    if (inc.realmsProposal) {
      const a = await accountBytes(rpc, inc.realmsProposal);
      if (a) {
        const p = decodeProposal(a.bytes);
        say(`DAO ${inc.id} proposal=${inc.realmsProposal} drafted=${iso(p.draftAt)} lead-to-attack=${attackS === null ? 'none' : attackS - p.draftAt}`);
      } else {
        unread += 1;
        say(`DAO ${inc.id} proposal=${inc.realmsProposal} not read`);
      }
    }
    const f = firstOf(alerts.map((a) => a.t), attackS);
    const notRead = unread + txUnread;
    say(`FIRST ${inc.id} attack=${iso(attackS)} first-alert=${iso(f.first)} lead=${f.lead === null ? 'none' : f.lead} alerts=${f.count} before-attack=${f.before}${notRead > 0 ? ` not-read=${notRead}` : ''}`);
    if (inc.note) say(`NOTE ${inc.id} ${inc.note}`);
    if (notRead > 0) {
      say(`INCIDENT ${inc.id} not read: ${txUnread} of ${sigs.size} transactions${unread > 0 ? `, and ${unread} other read${unread === 1 ? '' : 's'} (a programdata account, a window listing or the DAO proposal)` : ''}`);
      return false;
    }
    say(`INCIDENT ${inc.id} done`);
    return true;
  } catch (e) {
    say(`INCIDENT ${inc.id} stopped: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
