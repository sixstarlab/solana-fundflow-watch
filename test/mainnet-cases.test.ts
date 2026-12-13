// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The rules on real mainnet transactions, offline. Each fixture in test/fixtures/mainnet is a real getTransaction answer
// (json encoding, maxSupportedTransactionVersion 1, commitment confirmed), fetched on 2026-12-13 and filed unedited.
// See test/fixtures/mainnet/README.md.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { burnsIn } from '../src/cctp';
import { irisAgreeLine } from '../src/commands/cctp';
import { loadPublicKey, verifyPack } from '../src/pack';
import { RULES_AS_BUILT, type SolWatched, evaluateSolana } from '../src/rules';
import { readTransaction } from '../src/tx';
import { key } from './helpers';

type Answer = { result: { version: unknown; slot: number; transaction: { signatures: string[] } } };
const load = (name: string): Answer => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'mainnet', name), 'utf8')) as Answer;
const tx = (name: string) => {
  const a = load(name);
  return readTransaction(a.result.transaction.signatures[0]!, a.result);
};
const rules = (w: Partial<SolWatched>, name: string) =>
  evaluateSolana({ watched: { programs: [], mints: [], multisigs: [], councilKeys: [], ...w }, seen: new Set(), firedNonces: new Set(), transactions: [tx(name)], options: RULES_AS_BUILT }).events;

const DRIFT_COUNCIL_MULTISIG = '2LW6PSEjp81xSEttWwXDB6Etb1eKdhYPbFEojYbyhx88';

describe('Drift takeover (2026-04-01), the real transactions', () => {
  it('both are legacy transactions and read', () => {
    expect(load('drift-takeover-tx1.json').result.version).toBe('legacy');
    expect(tx('drift-takeover-tx1.json').signature.startsWith('2HvMSgDE')).toBe(true);
    expect(tx('drift-takeover-tx2.json').signature.startsWith('4BKBmAJn')).toBe(true);
  });
  it('with the council multisig watched, each fires one SA-596 naming it, with the nonce account and authority the box replay printed', () => {
    const one = rules({ multisigs: [DRIFT_COUNCIL_MULTISIG] }, 'drift-takeover-tx1.json').filter((e) => e.alertId === 'SA-596');
    const two = rules({ multisigs: [DRIFT_COUNCIL_MULTISIG] }, 'drift-takeover-tx2.json').filter((e) => e.alertId === 'SA-596');
    expect(one.map((e) => [e.fields.target, e.fields.nonceAccount, e.fields.authority])).toEqual([[DRIFT_COUNCIL_MULTISIG, '7s7s6saC5LHZoLyBXLM3pCjpWaA7meyQdP8NiH9ktAeC', '39JyWrdbVdRqjzw9yyEjxNtTbTKcTPLdtdCgbz7C7Aq8']]);
    expect(two.map((e) => [e.fields.target, e.fields.nonceAccount, e.fields.authority])).toEqual([[DRIFT_COUNCIL_MULTISIG, 'EmYEryTDXtuVCxrjNqJXbiwr4hfiJajd4g5P58vvhQnc', '6UJbu9ut5VAsFYQFgPEa5xPfoyF5bB5oi4EknFPvu924']]);
  });
  it('with nothing watched, nothing fires', () => {
    expect(rules({}, 'drift-takeover-tx1.json')).toEqual([]);
  });
});

describe('a third party\'s durable nonce swap through a watched program', () => {
  it('fires nothing: the program is only called, never changed', () => {
    const t = tx('third-party-nonce-swap.json');
    expect(t.instructions[0]!.programId).toBe('11111111111111111111111111111111');
    const jupiter = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
    expect(t.instructions.some((ix) => ix.programId === jupiter)).toBe(true);
    expect(rules({ programs: [{ program: jupiter, programData: key('a-programdata') }] }, 'third-party-nonce-swap.json')).toEqual([]);
  });
});

describe('a Drift-incident CCTP V2 burn', () => {
  // Circle's Iris answer for this burn (fetched on the box 2026-12-13, not filed here) gave destination domain 0,
  // mintRecipient 0xfcc4...5643 and amount 3374037257897. The burn read from the transaction alone must say the same.
  it('reads one V2 burn with the destination, recipient and amount Iris gave', () => {
    const t = tx('drift-cctp-v2-burn.json');
    expect(t.signature.startsWith('3iRu6ckX')).toBe(true);
    const { burns, bad } = burnsIn(t);
    expect(bad).toEqual([]);
    expect(burns.map((b) => [b.version, b.domain, b.recipient, b.amount])).toEqual([['v2', 0, '0xfcc47866bd2bd3066696662dbd1c89c882105643', 3374037257897n]]);
  });
});

describe('Circle\'s real Iris answer for that burn (test/fixtures/mainnet/drift-cctp-v2-burn-iris.json)', () => {
  it('agrees with the burn on domain, recipient and amount', () => {
    const t = tx('drift-cctp-v2-burn.json');
    const iris = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'mainnet', 'drift-cctp-v2-burn-iris.json'), 'utf8')) as { messages: Record<string, unknown>[] };
    expect(iris.messages).toHaveLength(1);
    expect(irisAgreeLine(t.signature, burnsIn(t).burns[0]!, iris.messages[0]!)).toMatch(/ v2 domain=yes recipient=yes amount=yes status="complete" finality-executed=\S+ verdict=AGREE$/);
  });
});

describe('the shipped example evidence pack (examples/drift-pack)', () => {
  const root = path.join(__dirname, '..', 'examples', 'drift-pack');
  it('verifies with its public key, and its printed lines hold both takeover nonce transactions', () => {
    const r = verifyPack(path.join(root, 'pack'), loadPublicKey(path.join(root, 'operator-public-key.pem')));
    expect(r.ok).toBe(true);
    expect(r.lines.at(-1)).toBe('VERIFY ok files=257');
    const out = readFileSync(path.join(root, 'pack', 'output.txt'), 'utf8');
    expect(out).toMatch(/^NONCE-FIRST 2026-04-01T16:05:18Z sig=2HvMSgDE\S* .*watched=2LW6PSEj/m);
    expect(out).toMatch(/^NONCE-FIRST 2026-04-01T16:05:19Z sig=4BKBmAJn\S* .*watched=2LW6PSEj/m);
  });
});
