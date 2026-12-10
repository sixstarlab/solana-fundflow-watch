// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Decode } from '../base58';
import { type Burn, SOLANA_DOMAIN, TMM_V1, TMM_V2, burnLine, burnsIn, usdc } from '../cctp';
import { type FetchLike, type Rpc, iso, windowOf } from '../rpc';
import { TxReadError, readTransaction } from '../tx';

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
}

type Printed = Burn & { readonly sig: string };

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
  const raw = await rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
  if (!raw) return null;
  return { tx: readTransaction(sig, raw), blockTime: (raw as { blockTime?: number }).blockTime ?? null };
}

/** A signature from the first block at or after `toS`, found by a binary search on block times. */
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
    if (t < toS) lo = slot;
    else hi = mid;
  }
  const { slot } = await timeAt(hi);
  const block = (await rpc('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 0, commitment: 'confirmed' }])) as { signatures?: unknown[]; blockTime?: number } | null;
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
  let recipient = 'missing';
  if (body && typeof body.mintRecipient === 'string') {
    const r = body.mintRecipient.toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(burn.recipient)) recipient = yes(r.startsWith('0x') && r.endsWith(burn.recipient.slice(2)));
    else {
      const bytes = base58Decode(burn.recipient);
      recipient = yes(bytes !== undefined && r === `0x${Buffer.from(bytes).toString('hex')}`);
    }
  }
  const amount = body && 'amount' in body ? yes(String(body.amount) === String(burn.amount)) : 'missing';
  const all = domain === 'yes' && recipient === 'yes' && amount === 'yes';
  // How the transfer settled, which can differ from what the burn asked for: Iris's finalityThresholdExecuted.
  const executed = dm && 'finalityThresholdExecuted' in dm ? String(dm.finalityThresholdExecuted) : m && 'finalityThresholdExecuted' in m ? String(m.finalityThresholdExecuted) : 'missing';
  return `IRIS-AGREE sig=${sig} ${burn.version} domain=${domain} recipient=${recipient} amount=${amount} status=${JSON.stringify(m?.status ?? null)} finality-executed=${executed} verdict=${all ? 'AGREE' : 'DIFFER'}`;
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

export async function replayCctp(a: CctpArgs, io: CctpIo): Promise<Printed[]> {
  const { rpc, say } = io;
  const printed: Printed[] = [];
  let badCount = 0;
  const take = async (sig: string, floor: bigint): Promise<number> => {
    let got;
    try {
      got = await getTx(rpc, sig);
    } catch (e) {
      if (!(e instanceof TxReadError)) throw e;
      badCount += 1;
      say(`MALFORMED sig=${sig} ${e.message}`);
      return 0;
    }
    if (!got) {
      say(`TX sig=${sig} not found`);
      return 0;
    }
    const { burns, bad } = burnsIn(got.tx);
    badCount += bad.length;
    for (const m of bad) say(`MALFORMED sig=${sig} ${m}`);
    for (const b of burns) {
      if (b.amount < floor) continue;
      say(burnLine(iso(got.blockTime), sig, b));
      printed.push({ ...b, sig });
    }
    return burns.length;
  };
  if (a.mode === 'recent') {
    const page = await rpc('getSignaturesForAddress', [TMM_V2, { limit: a.limit, commitment: 'confirmed' }]);
    const sigs = Array.isArray(page) ? (page as { signature: string; err: unknown }[]).filter((r) => r.err === null) : [];
    say(`COVERAGE v2 ${TMM_V2} recent=${sigs.length}`);
    for (const r of sigs) {
      if (printed.length >= 3) break;
      await take(r.signature, 0n);
    }
  } else if (a.mode === 'sigs') {
    say(`COVERAGE sigs=${a.sigs.length}`);
    for (const sig of a.sigs) if ((await take(sig, 0n)) === 0) say(`TX sig=${sig} holds no CCTP burn`);
  } else {
    const fromS = Date.parse(a.from) / 1000;
    const toS = Date.parse(a.to) / 1000;
    const floor = BigInt(a.minUsdc) * 1000000n;
    const before = await signatureAt(rpc, toS, say);
    let read = 0;
    let all = 0;
    for (const program of [TMM_V1, TMM_V2]) {
      const w = await windowOf(rpc, program, fromS, toS, 100000, before);
      const ok = w.rows.filter((r) => !r.failed);
      say(`COVERAGE ${program === TMM_V1 ? 'v1' : 'v2'} ${program} pages=${w.pages} in-window=${ok.length} ${w.status}`);
      for (const r of [...ok].reverse()) {
        if (read >= a.maxTx) break;
        read += 1;
        all += await take(r.signature, floor);
      }
    }
    say(`READ transactions=${read} of cap ${a.maxTx}${read >= a.maxTx ? ' CAP REACHED, window NOT complete' : ''} burns-all=${all} burns-at-or-above-${a.minUsdc}-USDC=${printed.length}`);
    for (const [k, v] of totals(printed, (b) => b.burner)) say(`TOTAL burner=${k} burns=${v.n} amount=${usdc(v.amount)}`);
    for (const [k, v] of totals(printed, (b) => `${b.domain}:${b.recipient}`)) say(`TOTAL recipient=${k} burns=${v.n} amount=${usdc(v.amount)}`);
  }
  for (const p of printed.slice(0, a.iris)) {
    const m = await iris(p.sig, io);
    if (m) say(irisAgreeLine(p.sig, p, m));
  }
  say(`MEASURE cctp: mode=${a.mode} burns=${printed.length} malformed=${badCount}`);
  return printed;
}
