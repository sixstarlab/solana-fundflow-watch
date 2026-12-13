// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { describe, expect, it } from 'vitest';
import { DEPOSIT_FOR_BURN_DISC, DEPOSIT_FOR_BURN_WITH_HOOK_DISC, TMM_V1, TMM_V2, burnLine, burnsIn, decodeBurn, domainName, evmAddressOf, usdc } from '../src/cctp';
import { irisAgreeLine, totals } from '../src/commands/cctp';
import { SolDecodeError } from '../src/decode';
import { readTransaction } from '../src/tx';
import { key, keyBytes, sig, txJson, u32, u64 } from './helpers';

const EVM = '00112233445566778899aabbccddeeff00112233';
const evm32 = (): Buffer => Buffer.concat([Buffer.alloc(12), Buffer.from(EVM, 'hex')]);

export function v2Burn(o: { amount: bigint; domain: number; minFinality: number; recipient?: Buffer; caller?: Buffer }): Buffer {
  return Buffer.concat([DEPOSIT_FOR_BURN_DISC, u64(o.amount), u32(o.domain), o.recipient ?? evm32(), o.caller ?? Buffer.alloc(32), u64(0), u32(o.minFinality)]);
}
export const v2Accounts = (burner: string): string[] => Array.from({ length: 18 }, (_, i) => (i === 0 ? burner : i === 10 ? key('usdc-mint') : key(`acct-${i}`)));

describe('decodeBurn', () => {
  it('reads a V2 burn: amount, destination, EVM recipient in lowercase, finality asked', () => {
    const b = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('burner')), data: v2Burn({ amount: 2500000000000n, domain: 0, minFinality: 1000 }) });
    expect(b).toMatchObject({ version: 'v2', burner: key('burner'), mint: key('usdc-mint'), amount: 2500000000000n, domain: 0, recipient: `0x${EVM}`, minFinality: 1000, anyoneMayRelay: true, withHook: false });
    expect(burnLine('2026-04-01T16:27:38Z', 's', b!)).toBe(`BURN 2026-04-01T16:27:38Z v2 sig=s burner=${key('burner')} amount=2500000 domain=0 (Ethereum) recipient=0x${EVM} finality-asked=fast`);
  });

  it('says finality-asked=full when the burn asks for full finality', () => {
    const b = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('burner')), data: v2Burn({ amount: 1n, domain: 6, minFinality: 2000 }) });
    expect(burnLine('t', 's', b!)).toMatch(/domain=6 \(Base\) .* finality-asked=full$/);
  });

  it('keeps a non-EVM recipient as a base58 key', () => {
    const r = keyBytes(key('sol-recipient'));
    const b = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('burner')), data: v2Burn({ amount: 1n, domain: 5, minFinality: 2000, recipient: r }) });
    expect(b?.recipient).toBe(key('sol-recipient'));
  });

  it('marks a burn with a named caller as not open to any relayer', () => {
    const b = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('burner')), data: v2Burn({ amount: 1n, domain: 3, minFinality: 2000, caller: Buffer.alloc(32, 7) }) });
    expect(b?.anyoneMayRelay).toBe(false);
  });

  it('reads a V1 burn, where finality does not apply', () => {
    const data = Buffer.concat([DEPOSIT_FOR_BURN_DISC, u64(5000000n), u32(3), evm32()]);
    const b = decodeBurn({ programId: TMM_V1, accounts: [key('v1-burner')], data });
    expect(b).toMatchObject({ version: 'v1', amount: 5000000n, domain: 3, recipient: `0x${EVM}`, minFinality: null });
    expect(burnLine('t', 's', b!)).toMatch(/v1 .* domain=3 \(Arbitrum\) .* finality-asked=n\/a$/);
  });

  it('reads a V2 burn with a hook only when the hook length fits', () => {
    const ok = Buffer.concat([DEPOSIT_FOR_BURN_WITH_HOOK_DISC, v2Burn({ amount: 1n, domain: 0, minFinality: 2000 }).subarray(8), u32(2), Buffer.from([1, 2])]);
    expect(decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: ok })?.withHook).toBe(true);
    const bad = Buffer.concat([DEPOSIT_FOR_BURN_WITH_HOOK_DISC, v2Burn({ amount: 1n, domain: 0, minFinality: 2000 }).subarray(8), u32(99)]);
    expect(() => decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: bad })).toThrow(SolDecodeError);
  });

  it('refuses a burn too short to read rather than guessing', () => {
    expect(() => decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: v2Burn({ amount: 1n, domain: 0, minFinality: 0 }).subarray(0, 60) })).toThrow(/needs 96 bytes/);
    expect(() => decodeBurn({ programId: TMM_V2, accounts: [key('b')], data: v2Burn({ amount: 1n, domain: 0, minFinality: 0 }) })).toThrow(/needs 18 accounts/);
  });

  it('ignores other programs and other instructions of the same program', () => {
    expect(decodeBurn({ programId: key('other'), accounts: [], data: v2Burn({ amount: 1n, domain: 0, minFinality: 0 }) })).toBeNull();
    expect(decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: Buffer.alloc(96, 1) })).toBeNull();
  });
});

describe('burnsIn', () => {
  it('finds burns in inner instructions and none in a failed transaction', () => {
    const burn = { program: TMM_V2, accounts: v2Accounts(key('burner')), data: v2Burn({ amount: 7n, domain: 0, minFinality: 2000 }) };
    const ok = readTransaction(sig('t1'), txJson({ instructions: [{ program: key('router'), accounts: [], data: Buffer.alloc(0) }], inner: { 0: [burn] } }));
    expect(burnsIn(ok).burns).toHaveLength(1);
    const failed = readTransaction(sig('t2'), txJson({ err: { InstructionError: [0, 'Custom'] }, instructions: [burn] }));
    expect(burnsIn(failed).burns).toHaveLength(0);
  });

  it('reports an unreadable burn as bad instead of skipping it quietly', () => {
    const tx = readTransaction(sig('t3'), txJson({ instructions: [{ program: TMM_V2, accounts: [key('b')], data: v2Burn({ amount: 1n, domain: 0, minFinality: 0 }) }] }));
    expect(burnsIn(tx).bad).toHaveLength(1);
  });
});

describe('numbers and names', () => {
  it('prints USDC base units as decimals', () => {
    expect(usdc(174580348340000n)).toBe('174580348.34');
    expect(usdc(1000000n)).toBe('1');
    expect(usdc(1n)).toBe('0.000001');
  });
  it('names known domains and says so for unknown ones', () => {
    expect(domainName(0)).toBe('Ethereum');
    expect(domainName(26)).toBe('Arc');
    expect(domainName(99)).toBe('CCTP domain 99');
  });
  it('reads an EVM address only from 12 zero bytes then 20', () => {
    expect(evmAddressOf(evm32())).toBe(`0x${EVM}`);
    expect(evmAddressOf(Buffer.alloc(32, 1))).toBeNull();
  });
  it('sums totals largest first', () => {
    const base = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: v2Burn({ amount: 1n, domain: 0, minFinality: 0 }) })!;
    const rows = [
      { ...base, sig: 'a', recipient: '0xa', amount: 5n },
      { ...base, sig: 'b', recipient: '0xb', amount: 9n },
      { ...base, sig: 'c', recipient: '0xa', amount: 6n },
    ];
    expect(totals(rows, (r) => r.recipient)).toEqual([
      ['0xa', { n: 2, amount: 11n }],
      ['0xb', { n: 1, amount: 9n }],
    ]);
  });
});

describe('irisAgreeLine', () => {
  const burn = decodeBurn({ programId: TMM_V2, accounts: v2Accounts(key('b')), data: v2Burn({ amount: 1234n, domain: 0, minFinality: 0 }) })!;
  const message = (o: { domain?: number; recipient?: string; amount?: string }) => ({
    status: 'complete',
    decodedMessage: { destinationDomain: String(o.domain ?? 0), finalityThresholdExecuted: '2000', decodedMessageBody: { mintRecipient: o.recipient ?? `0x000000000000000000000000${EVM.toUpperCase()}`, amount: o.amount ?? '1234' } },
  });
  it('agrees when domain, recipient and amount all match (case-insensitive recipient)', () => {
    expect(irisAgreeLine('s', burn, message({}))).toMatch(/domain=yes recipient=yes amount=yes status="complete" finality-executed=2000 verdict=AGREE$/);
  });
  it('differs on any one mismatch', () => {
    expect(irisAgreeLine('s', burn, message({ amount: '1235' }))).toMatch(/amount=no .*verdict=DIFFER$/);
    expect(irisAgreeLine('s', burn, message({ domain: 6 }))).toMatch(/domain=no .*verdict=DIFFER$/);
  });
  it('says missing when Iris gives nothing to compare', () => {
    expect(irisAgreeLine('s', burn, null)).toMatch(/domain=missing recipient=missing amount=missing .*verdict=DIFFER$/);
  });
  // A 50-burn sample on the box (2026-12-11) printed recipient=no on 4 burns that were right: Iris drops the leading zero of
  // a non-EVM mintRecipient (CCTP domain 25) and gives null for CCTP domain 27. The recipient is a 32-byte number, so it is
  // compared as one; a recipient Iris does not give is unknown, never yes and never no.
  describe('recipient as a 32-byte number', () => {
    const nonEvm = 'PjeSTWouVYJimvB2GqF6FxPTB6jjFeStsvLdsKAw95k';
    const dropped = '0x' + '5d2ff49b7b92f2adf6f4' + '4f1e864beec7ca6e1837' + 'bc0001d03dbd2c40387e0f3';
    const far = (domain: number) => ({ ...burn, domain, recipient: nonEvm });
    const msg = (domain: number, mintRecipient: unknown) => ({ status: 'complete', decodedMessage: { destinationDomain: String(domain), finalityThresholdExecuted: '2000', decodedMessageBody: { mintRecipient, amount: '1234' } } });
    it('agrees when Iris drops the leading zero (domain 25)', () => {
      expect(dropped.length - 2).toBe(63);
      expect(irisAgreeLine('s', far(25), msg(25, dropped))).toMatch(/domain=yes recipient=yes amount=yes .*verdict=AGREE$/);
    });
    it('still says no for a different number or a value that does not read', () => {
      expect(irisAgreeLine('s', far(25), msg(25, `0x${'0'.repeat(64)}`))).toMatch(/recipient=no .*verdict=DIFFER$/);
      expect(irisAgreeLine('s', far(27), msg(27, 'not a key'))).toMatch(/recipient=no .*verdict=DIFFER$/);
    });
    it('says unknown, and the verdict PARTIAL, when Iris gives no recipient (domain 27)', () => {
      expect(irisAgreeLine('s', far(27), msg(27, null))).toMatch(/domain=yes recipient=unknown amount=yes .*verdict=PARTIAL$/);
      expect(irisAgreeLine('s', far(27), msg(27, undefined))).toMatch(/recipient=unknown .*verdict=PARTIAL$/);
      expect(irisAgreeLine('s', far(27), { ...msg(27, null), decodedMessage: { destinationDomain: '6', decodedMessageBody: { mintRecipient: null, amount: '1234' } } })).toMatch(/domain=no recipient=unknown .*verdict=DIFFER$/);
    });
    it('an EVM recipient padded or bare agrees either way', () => {
      expect(burn.recipient).toBe(`0x${EVM}`);
      expect(irisAgreeLine('s', burn, message({ recipient: `0x${'0'.repeat(24)}${EVM}` }))).toMatch(/recipient=yes/);
      expect(irisAgreeLine('s', burn, message({ recipient: `0x${EVM}` }))).toMatch(/recipient=yes/);
      expect(irisAgreeLine('s', burn, message({ recipient: `0x01${'0'.repeat(22)}${EVM}` }))).toMatch(/recipient=no/);
    });
  });
});
