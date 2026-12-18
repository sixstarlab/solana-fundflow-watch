// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// GRANT THREAD BREAK PASS on the newer transaction version words (heads eb8ba19 and 3972068), 2026-12-18, rule b.
//
// The builder's tests cover a node that REFUSES a newer transaction (code -32015): every command names it and exits
// non-zero, and no per-transaction catch swallows it (each one catches a decode error only; read in the source).
// What is not covered is the node that does not refuse: it ignores maxSupportedTransactionVersion and hands a newer
// transaction over anyway. `check node` already treats that as "not a pass" (the builder's n6). The readers do not:
// readTransaction never looks at the answer's version, so a version 2 answer is read as if its layout were known.
// o1 asks that such an answer is not judged. o2 and o3 are the controls that must keep passing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_TX_VERSION } from '../src/rpc';
import { TxReadError, readTransaction } from '../src/tx';

type Answer = { result: Record<string, unknown> & { version: number | string; transaction: { signatures: string[] } } };
const load = (name: string): Answer => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'mainnet', name), 'utf8')) as Answer;
const V1 = load('tx-v1-slot462975747.json');
const V0 = load('tx-v0-slot462975747.json');

describe('grant break pass: a newer transaction handed over without a refusal (3972068)', () => {
  it('o1: an answer marked with a version above the one this tool reads is not judged', () => {
    const newer = { ...V1.result, version: MAX_TX_VERSION + 1 };
    const sig = V1.result.transaction.signatures[0]!;
    expect(() => readTransaction(sig, newer), 'a version 2 answer was read as if its layout were known').toThrow(TxReadError);
  });

  it('o2 HELD: the real version 1 and version 0 answers are still read', () => {
    expect(V1.result.version).toBe(1);
    expect(readTransaction(V1.result.transaction.signatures[0]!, V1.result).instructions.length).toBeGreaterThan(0);
    expect(readTransaction(V0.result.transaction.signatures[0]!, V0.result).instructions.length).toBeGreaterThan(0);
  });

  it('o3 HELD: an answer marked "legacy", or with no version at all, is still read', () => {
    const legacy = { ...V0.result, version: 'legacy' };
    const none: Record<string, unknown> = { ...V0.result };
    delete none.version;
    expect(readTransaction(V0.result.transaction.signatures[0]!, legacy).instructions.length).toBeGreaterThan(0);
    expect(readTransaction(V0.result.transaction.signatures[0]!, none).instructions.length).toBeGreaterThan(0);
  });
});
