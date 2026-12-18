// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Decode } from '../base58';
import { type Burn, SOLANA_DOMAIN, TMM_V1, TMM_V2, burnLine, burnsIn, replaceLine, replacesIn, usdc } from '../cctp';
import { type FetchLike, MAX_TX_VERSION, PROGRESS_EVERY, type Rpc, iso, windowOf } from '../rpc';
import { TxReadError, TxVersionReadError, innerUnreadLine, readTransaction } from '../tx';

/**
 * `replay cctp`: every CCTP burn on Solana in a window (both TokenMessengerMinter programs), each burn at or above a floor
 * printed with where it was sent, then totals per burner and per destination recipient. Optional: `--iris=N` asks Circle's
 * public attestation service about the first N burns printed and compares its destination domain, recipient and amount
 * with what was read from the burn.
 */

export interface CctpArgs {
  readonly mode: 'window' | 'recent' | 'sigs';
  readonly from: string;
  readonly to: string;
  readonly minUsdc: number;
  readonly maxTx: number;
  readonly limit: number;
  readonly iris: number;
  readonly sigs: readonly string[];
}

export interface CctpIo {
  readonly rpc: Rpc;
  readonly fetch: FetchLike;
  readonly say: (line: string) => void;
  readonly wait?: (ms: number) => Promise<void>;
  /** Where `--state` keeps progress, so a window run that stopped can go on from where it stopped. */
  readonly state?: StateStore;
}

export interface StateStore {
  load(): string | null;
  save(text: string): void;
}

type Printed = Burn & { readonly sig: string; readonly line?: string };

/** A window run's progress: the window it is for, every signature already read, and the burns printed so far. */
interface CctpState {
  readonly kind: 'solana-fundflow-watch/cctp-state';
  readonly version: 1;
  readonly from: string;
  readonly to: string;
  readonly minUsdc: number;
  readonly before: string;
  readonly done: string[];
  readonly all: number;
  readonly bad: number;
  readonly printed: { sig: string; line: string; burn: Record<string, string | number | boolean | null> }[];
}

const STATE_EVERY = 50;

function burnToJson(b: Printed): Record<string, string | number | boolean | null> {
  return { version: b.version, withHook: b.withHook, burner: b.burner, mint: b.mint, amount: b.amount.toString(), domain: b.domain, recipient: b.recipient, minFinality: b.minFinality, anyoneMayRelay: b.anyoneMayRelay };
}

function burnFromJson(sig: string, line: string, j: Record<string, string | number | boolean | null>): Printed {
  return { sig, line, version: j.version === 'v1' ? 'v1' : 'v2', withHook: j.withHook === true, burner: String(j.burner), mint: j.mint === null ? null : String(j.mint), amount: BigInt(String(j.amount)), domain: Number(j.domain), recipient: String(j.recipient), minFinality: j.minFinality === null ? null : Number(j.minFinality), anyoneMayRelay: j.anyoneMayRelay === null ? null : j.anyoneMayRelay === true };
}

/** The saved state when it is for this same window and floor, else null (a state for another window is never mixed in). */
export function loadState(text: string | null, a: CctpArgs): CctpState | null {
  if (text === null) return null;
  let s: CctpState;
  try {
    s = JSON.parse(text) as CctpState;
  } catch {
    throw new Error('the --state file is not JSON; move it away to start the window again');
  }
  if (s.kind !== 'solana-fundflow-watch/cctp-state' || s.version !== 1 || !Array.isArray(s.done) || !Array.isArray(s.printed)) throw new Error('the --state file is not a replay cctp state');
  if (s.from !== a.from || s.to !== a.to || s.minUsdc !== a.minUsdc) throw new Error(`the --state file is for ${s.from} to ${s.to} min-usdc=${s.minUsdc}, not this window`);
  return s;
}

/** Sums by key, largest first. */
export function totals(rows: readonly Printed[], keyOf: (b: Printed) => string): [string, { n: number; amount: bigint }][] {
  const m = new Map<string, { n: number; amount: bigint }>();
  for (const r of rows) {
    const k = keyOf(r);
    const cur = m.get(k) ?? { n: 0, amount: 0n };
    m.set(k, { n: cur.n + 1, amount: cur.amount + r.amount });
  }
  return [...m.entries()].sort((a, b) => (b[1].amount > a[1].amount ? 1 : b[1].amount < a[1].amount ? -1 : 0));
}

async function getTx(rpc: Rpc, sig: string) {
  const raw = await rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }]);
  if (!raw) return null;
  return { tx: readTransaction(sig, raw), blockTime: (raw as { blockTime?: number }).blockTime ?? null };
}

/**
 * A signature from the first block AFTER `toS`, found by a binary search on block times. The listing starts before it, so
 * a burn in the second `toS` itself is in the window, as it is for replay window and replay incident (grant bug hunt L1,
 * 2026-12-18: the block at `toS` was the start, so that second was left out while the window said complete).
 */
export async function signatureAt(rpc: Rpc, toS: number, say: (l: string) => void): Promise<string> {
  let lo = Number(await rpc('getFirstAvailableBlock', []));
  let hi = Number(await rpc('getSlot', [{ commitment: 'confirmed' }]));
  const timeAt = async (slot: number): Promise<{ slot: number; t: number }> => {
    for (let s = slot; s < slot + 50; s += 1) {
      try {
        const t = await rpc('getBlockTime', [s]);
        if (typeof t === 'number') return { slot: s, t };
      } catch {
        /* a skipped slot: try the next */
      }
    }
    throw new Error(`no block time in 50 slots from ${slot}`);
  };
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const { slot, t } = await timeAt(mid);
    if (t <= toS) lo = slot;
    else hi = mid;
  }
  const { slot } = await timeAt(hi);
  const block = (await rpc('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }])) as { signatures?: unknown[]; blockTime?: number } | null;
  const sig = block && Array.isArray(block.signatures) ? block.signatures[0] : undefined;
  if (typeof sig !== 'string') throw new Error(`block ${slot} gave no signature`);
  say(`BEFORE slot=${slot} time=${iso(block?.blockTime)} sig=${sig}`);
  return sig;
}

/** Field names only, a few levels down: what Iris answers, without copying a whole message. */
export function shapeOf(v: unknown, depth = 0): string {
  if (Array.isArray(v)) return v.length === 0 ? '[]' : `[${shapeOf(v[0], depth + 1)} x${v.length}]`;
  if (v === null || typeof v !== 'object') return typeof v;
  if (depth >= 3) return '{...}';
  return `{${Object.keys(v).map((k) => `${k}:${shapeOf((v as Record<string, unknown>)[k], depth + 1)}`).join(',')}}`;
}

/** Does Iris's message say what was read from the burn? Domain, recipient and amount, each yes, no or missing. */
export function irisAgreeLine(sig: string, burn: Burn, m: Record<string, unknown> | null): string {
  const dm = m && typeof m.decodedMessage === 'object' && m.decodedMessage ? (m.decodedMessage as Record<string, unknown>) : null;
  const body = dm && typeof dm.decodedMessageBody === 'object' && dm.decodedMessageBody ? (dm.decodedMessageBody as Record<string, unknown>) : null;
  const yes = (v: boolean): string => (v ? 'yes' : 'no');
  const domain = dm && 'destinationDomain' in dm ? yes(String(dm.destinationDomain) === String(burn.domain)) : 'missing';
  // The recipient is a 32-byte number: Iris can drop its leading zeros (CCTP domain 25) or give none (domain 27). Compared
  // as a number; a recipient Iris does not give is unknown, never yes and never no; a value that does not read is no.
  let recipient = 'missing';
  if (body) {
    const r = body.mintRecipient;
    if (r === null || r === undefined) recipient = 'unknown';
    else {
      const theirs = recipientNumber(r);
      const ours = recipientNumber(burn.recipient);
      recipient = yes(theirs !== null && ours !== null && theirs === ours);
    }
  }
  const amount = body && 'amount' in body ? yes(String(body.amount) === String(burn.amount)) : 'missing';
  const all = domain === 'yes' && recipient === 'yes' && amount === 'yes';
  const partial = domain === 'yes' && recipient === 'unknown' && amount === 'yes';
  // How the transfer settled, which can differ from what the burn asked for: Iris's finalityThresholdExecuted.
  const executed = dm && 'finalityThresholdExecuted' in dm ? String(dm.finalityThresholdExecuted) : m && 'finalityThresholdExecuted' in m ? String(m.finalityThresholdExecuted) : 'missing';
  return `IRIS-AGREE sig=${sig} ${burn.version} domain=${domain} recipient=${recipient} amount=${amount} status=${JSON.stringify(m?.status ?? null)} finality-executed=${executed} verdict=${all ? 'AGREE' : partial ? 'PARTIAL' : 'DIFFER'}`;
}

/** A recipient as a number: 0x and 1 to 64 hex digits, or a base58 key of exactly 32 bytes. Null when it does not read. */
export function recipientNumber(v: unknown): bigint | null {
  if (typeof v !== 'string') return null;
  if (/^0x[0-9a-fA-F]{1,64}$/.test(v)) return BigInt(v);
  const bytes = base58Decode(v);
  return bytes === undefined || bytes.length !== 32 ? null : BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
}

export const IRIS_HOST = 'https://iris-api.circle.com';

async function iris(sig: string, io: CctpIo): Promise<Record<string, unknown> | null> {
  let first: Record<string, unknown> | null = null;
  try {
    const res = await io.fetch(`${IRIS_HOST}/v2/messages/${SOLANA_DOMAIN}?transactionHash=${sig}`, { headers: { accept: 'application/json' } });
    const text = await res.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON: the shape line says so */
    }
    io.say(`IRIS sig=${sig} http=${res.status} shape=${body === null ? `not-json(${text.length} chars)` : shapeOf(body)}`);
    const list = body && Array.isArray(body.messages) ? (body.messages as unknown[]) : [];
    if (list.length > 1) io.say(`IRIS sig=${sig} messages=${list.length} (the first is compared)`);
    if (list[0] && typeof list[0] === 'object') first = list[0] as Record<string, unknown>;
  } catch (e) {
    io.say(`IRIS sig=${sig} not read: ${e instanceof Error ? e.message : String(e)}`);
  }
  await (io.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(1100);
  return first;
}

export async function replayCctp(a: CctpArgs, io: CctpIo): Promise<Printed[] & { notRead: number }> {
  const { rpc, say } = io;
  const printed: Printed[] = [];
  let badCount = 0;
  const done = new Set<string>();
  let cut = 0;
  // A transaction the node does not hand over, or that does not read, is NOT read: it is counted, never taken as "no burn",
  // never kept as done in --state (so the same command tries it again), and the run's exit code is then 2 (grant bug hunt
  // H2, M1, 2026-12-18). `take` answers null for such a transaction, else the number of burns read in it and of burns that
  // did not read.
  let notRead = 0;
  const restored = new Map<string, number>();
  // A transaction that read but not whole (its inner instructions were not recorded, or a burn in it did not decode) is
  // counted as not read too, and `whole` is false so it is not kept as done in --state either: the next run with the same
  // state reads it again and ends not read again (grant break g1, g2, 2026-12-18). A burn line already printed for it is
  // not printed twice.
  const take = async (sig: string, floor: bigint, cap = Infinity): Promise<{ burns: number; bad: number; whole: boolean } | null> => {
    let got;
    try {
      got = await getTx(rpc, sig);
    } catch (e) {
      if (!(e instanceof TxReadError) || e instanceof TxVersionReadError) throw e;
      badCount += 1;
      notRead += 1;
      say(`MALFORMED sig=${sig} ${e.message}`);
      return null;
    }
    if (!got) {
      notRead += 1;
      say(`TX sig=${sig} not found`);
      return null;
    }
    if (got.tx.innerUnread) say(innerUnreadLine(sig));
    const { burns, bad } = burnsIn(got.tx);
    badCount += bad.length;
    for (const m of bad) say(`MALFORMED sig=${sig} ${m}`);
    const whole = !got.tx.innerUnread && bad.length === 0;
    if (!whole) notRead += 1;
    for (const r of replacesIn(got.tx)) say(replaceLine(iso(got.blockTime), sig, r));
    for (const b of burns) {
      if (b.amount < floor) continue;
      if (printed.length >= cap) {
        cut += 1;
        continue;
      }
      const line = burnLine(iso(got.blockTime), sig, b);
      // A burn line restored from --state for this signature is not printed again; two burns in one transaction that
      // print the same line are still two burns (grant break g9, 2026-12-18).
      const again = restored.get(`${sig} ${line}`) ?? 0;
      if (again > 0) {
        restored.set(`${sig} ${line}`, again - 1);
        continue;
      }
      say(line);
      printed.push({ ...b, sig, line });
    }
    return { burns: burns.length, bad: bad.length, whole };
  };
  if (a.mode === 'recent') {
    const page = await rpc('getSignaturesForAddress', [TMM_V2, { limit: a.limit, commitment: 'confirmed' }]);
    if (!Array.isArray(page)) throw new Error('getSignaturesForAddress answered no list');
    const sigs = (page as { signature: string; err: unknown }[]).filter((r) => r.err === null);
    say(`COVERAGE v2 ${TMM_V2} recent=${sigs.length}`);
    let read = 0;
    for (const r of sigs) {
      if (printed.length >= 3) break;
      await take(r.signature, 0n, 3);
      read += 1;
    }
    if (printed.length >= 3 && (read < sigs.length || cut > 0)) say(`STOP --recent shows at most 3 burns: ${printed.length} shown after reading ${read} of ${sigs.length} signatures`);
  } else if (a.mode === 'sigs') {
    say(`COVERAGE sigs=${a.sigs.length}`);
    for (const sig of a.sigs) {
      const n = await take(sig, 0n);
      if (n !== null && n.burns === 0 && n.bad === 0) say(`TX sig=${sig} holds no CCTP burn`);
    }
  } else {
    const fromS = Date.parse(a.from) / 1000;
    const toS = Date.parse(a.to) / 1000;
    const floor = BigInt(a.minUsdc) * 1000000n;
    const saved = loadState(io.state?.load() ?? null, a);
    let read = 0;
    let all = 0;
    let before: string;
    if (saved) {
      before = saved.before;
      for (const d of saved.done) done.add(d);
      all = saved.all;
      read = saved.done.length;
      // Every transaction that did not read whole is left out of done and read again, so its malformed count comes back
      // with it; the saved count is not added again.
      for (const p of saved.printed) {
        printed.push(burnFromJson(p.sig, p.line, p.burn));
        if (!done.has(p.sig)) restored.set(`${p.sig} ${p.line}`, (restored.get(`${p.sig} ${p.line}`) ?? 0) + 1);
      }
      say(`RESUME state read=${read} burns-at-or-above-${a.minUsdc}-USDC=${printed.length} before=${before}`);
      for (const p of printed) say(p.line!);
    } else before = await signatureAt(rpc, toS, say);
    const save = (): void => {
      if (!io.state) return;
      const st: CctpState = { kind: 'solana-fundflow-watch/cctp-state', version: 1, from: a.from, to: a.to, minUsdc: a.minUsdc, before, done: [...done], all, bad: badCount, printed: printed.map((p) => ({ sig: p.sig, line: p.line ?? '', burn: burnToJson(p) })) };
      io.state.save(JSON.stringify(st));
    };
    try {
      for (const program of [TMM_V1, TMM_V2]) {
        const tag = program === TMM_V1 ? 'v1' : 'v2';
        const w = await windowOf(rpc, program, fromS, toS, 100000, before, (page, n, oldest) => say(`PROGRESS signatures ${tag} ${program} page=${page} in-window=${n} oldest-seen=${iso(oldest)}`));
        const ok = w.rows.filter((r) => !r.failed);
        say(`COVERAGE ${program === TMM_V1 ? 'v1' : 'v2'} ${program} pages=${w.pages} in-window=${ok.length} ${w.status}`);
        if (w.status === 'PARTIAL' || w.status === 'UNTIMED') notRead += 1;
        for (const r of [...ok].reverse()) {
          if (done.has(r.signature)) continue;
          if (read >= a.maxTx) break;
          const n = await take(r.signature, floor);
          read += 1;
          if (n === null || !n.whole) continue;
          all += n.burns;
          done.add(r.signature);
          if (read % STATE_EVERY === 0) save();
          if (read % PROGRESS_EVERY === 0) say(`PROGRESS transactions read=${read} burns-all=${all}`);
        }
      }
    } catch (e) {
      save();
      if (io.state) say(`STOPPED after ${read} transactions; the progress is saved, run the same command again to go on`);
      throw e;
    }
    save();
    say(`READ transactions=${read} of cap ${a.maxTx}${read >= a.maxTx ? ' CAP REACHED, window NOT complete' : ''}${notRead > 0 ? ` not-read=${notRead}, window NOT complete` : ''} burns-all=${all} burns-at-or-above-${a.minUsdc}-USDC=${printed.length}`);
    for (const [k, v] of totals(printed, (b) => b.burner)) say(`TOTAL burner=${k} burns=${v.n} amount=${usdc(v.amount)}`);
    for (const [k, v] of totals(printed, (b) => `${b.domain}:${b.recipient}`)) say(`TOTAL recipient=${k} burns=${v.n} amount=${usdc(v.amount)}`);
  }
  let irisUnread = 0;
  for (const p of printed.slice(0, a.iris)) {
    const m = await iris(p.sig, io);
    if (m) say(irisAgreeLine(p.sig, p, m));
    else irisUnread += 1;
  }
  say(`MEASURE cctp: mode=${a.mode} burns=${printed.length} malformed=${badCount}${notRead > 0 ? ` not-read=${notRead}` : ''}${irisUnread > 0 ? ` iris-not-read=${irisUnread}` : ''}`);
  return Object.assign(printed, { notRead: notRead + irisUnread });
}
