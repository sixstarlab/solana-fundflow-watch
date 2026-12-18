// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { proposalTransactionAddress, realmsProposal } from '../src/commands/realms';
import { RealmsLayoutError, decodeProposal, decodeProposalTransaction } from '../src/realms/layout';
import { movesOf } from '../src/realms/moves';
import { BIP76, BIP76_PROPOSAL, BIP76_TRANSACTIONS, BONK, PAYEE_TOKEN_ACCOUNT, SOURCE, SPL_GOVERNANCE_PROGRAM, TREASURY } from './fixtures/bip76';
import { accountInfo, fakeRpc } from './helpers';

describe('Realms layouts', () => {
  it('reads the proposal name, state and draft time', () => {
    const p = decodeProposal(BIP76_PROPOSAL);
    expect(p.name).toBe('BIP # 76 - Sowellian BonkDAO');
    expect(p.state).toBe('done');
    expect(new Date(p.draftAt * 1000).toISOString()).toBe('2026-06-30T08:25:24.000Z');
    expect(p.options[0]?.nextIndex).toBe(4);
  });

  it('refuses a proposal transaction cut short', () => {
    expect(() => decodeProposalTransaction(BIP76_TRANSACTIONS[3]!.subarray(0, 60))).toThrow(RealmsLayoutError);
    expect(() => decodeProposal(BIP76_TRANSACTIONS[0]!)).toThrow(/account type 13 is not 14/);
  });

  it('reads BIP-76 tx 3 as the one money move: 442610445030596600 base units of BONK at 5 decimals', () => {
    const t = decodeProposalTransaction(BIP76_TRANSACTIONS[3]!);
    const r = movesOf(t.instructions);
    expect(r.unread).toBe(0);
    expect(r.moves).toEqual([{ kind: 'token', program: 'spl-token', source: SOURCE, to: PAYEE_TOKEN_ACCOUNT, amount: 442610445030596600n, decimals: 5 }]);
    expect(t.instructions[0]?.accounts[1]?.pubkey).toBe(BONK);
  });

  it('counts the other three instructions as not read, never as safe', () => {
    for (const i of [0, 1, 2]) expect(movesOf(decodeProposalTransaction(BIP76_TRANSACTIONS[i]!).instructions)).toEqual({ moves: [], unread: 1 });
  });

  it('does not count a transfer whose authority did not sign', () => {
    const t = decodeProposalTransaction(BIP76_TRANSACTIONS[3]!);
    const unsigned = t.instructions.map((ix) => ({ ...ix, accounts: ix.accounts.map((a) => ({ ...a, isSigner: false })) }));
    expect(movesOf(unsigned)).toEqual({ moves: [], unread: 1 });
  });
});

describe('realms proposal command', () => {
  const lines = async (handlers: Parameters<typeof fakeRpc>[0]): Promise<{ ok: boolean; code: number; out: string[] }> => {
    const out: string[] = [];
    const code = await realmsProposal(BIP76, { rpc: fakeRpc(handlers), say: (l) => out.push(l) });
    return { ok: code === 0, code, out };
  };
  const proposalAnswer = (address: unknown) => (address === BIP76 ? accountInfo(SPL_GOVERNANCE_PROGRAM, BIP76_PROPOSAL) : { context: { slot: 1 }, value: null });

  it('reads BIP-76 from the filtered account list: 4 transactions, 4 instructions, 1 move read, 3 not read', async () => {
    const { ok, out } = await lines({
      getAccountInfo: ([a]) => proposalAnswer(a),
      getProgramAccounts: () => [...BIP76_TRANSACTIONS].reverse().map((b, i) => ({ pubkey: `ptx${i}`, account: accountInfo(SPL_GOVERNANCE_PROGRAM, b).value })),
    });
    expect(ok).toBe(true);
    expect(out).toContain('PTX-SOURCE listed accounts=4');
    expect(out.at(-1)).toBe(`REALMS proposal=${BIP76} transactions=4 instructions=4 moves-read=1 not-read=3`);
    expect(out).toContain(`MOVE tx=3 ix=0 move=token program=spl-token source=${SOURCE} to=${PAYEE_TOKEN_ACCOUNT} amount=442610445030596600 decimals=5`);
    expect(out.filter((l) => l.endsWith(' not read'))).toHaveLength(3);
    expect(out.filter((l) => l.startsWith('PTX ')).map((l) => l.split(' ')[2])).toEqual(['tx=0', 'tx=1', 'tx=2', 'tx=3']);
    expect(out).toContain(`ACCT tx=3 ix=0 3 ${TREASURY} signer=yes writable=no`);
  });

  it('derives each transaction address when the node refuses the filtered list', async () => {
    const byAddress = new Map(BIP76_TRANSACTIONS.map((b, i) => [proposalTransactionAddress(SPL_GOVERNANCE_PROGRAM, BIP76, 0, i), b]));
    const { ok, out } = await lines({
      getAccountInfo: ([a]) => (byAddress.has(a as string) ? accountInfo(SPL_GOVERNANCE_PROGRAM, byAddress.get(a as string)!) : proposalAnswer(a)),
      getProgramAccounts: () => {
        throw new Error('getProgramAccounts refused (HTTP 410)');
      },
    });
    expect(ok).toBe(true);
    expect(out.some((l) => l.startsWith('PTX-SOURCE derived'))).toBe(true);
    expect(out.at(-1)).toBe(`REALMS proposal=${BIP76} transactions=4 instructions=4 moves-read=1 not-read=3`);
  });

  it('says a derived transaction is not found instead of skipping it, counts it missing and exits 2', async () => {
    const { code, out } = await lines({ getAccountInfo: ([a]) => proposalAnswer(a), getProgramAccounts: () => null });
    expect(out.filter((l) => / not found$/.test(l))).toHaveLength(4);
    expect(out.at(-1)).toBe(`REALMS proposal=${BIP76} transactions=0 instructions=0 moves-read=0 not-read=0 missing=4`);
    expect(code).toBe(2);
  });

  it('stops, and says so, when the proposal does not read', async () => {
    const { code, out } = await lines({ getAccountInfo: () => ({ context: { slot: 1 }, value: null }) });
    expect(code).toBe(2);
    expect(out.at(-1)).toMatch(/^REALMS stopped: the proposal .* did not read$/);
  });
});
