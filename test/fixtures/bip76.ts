// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// BonkDAO BIP-76 as account bytes, RECONSTRUCTED from a printed read of mainnet (not raw account data):
//   proposal 6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj, program GovER5..., four stored transactions of one
//   instruction each. Program ids, account lists, signer and writable flags, data lengths and execution times are as
//   printed. For tx 0 and tx 1 only the first 16 data bytes were printed, so the rest is zero padding (neither is a
//   program this tool reads, so the padding cannot change a result). tx 2 (1 byte) and tx 3 (10 bytes) are whole.
//   The proposal account's fields other than its name, owner and draft time are made up to fill the layout.
import { SPL_GOVERNANCE_PROGRAM } from '../../src/realms/layout';
import { i64, key, keyBytes, str, u16, u32, u64 } from '../helpers';

export const BIP76 = '6wR1jdhhJ31bbdRNXva8MxqsgsNLKTxargcdAyZ7FcRj';
export const TREASURY = 'AGkGWK1R669KDT4FCqgDgK7PgahGJPjD4J9xmVjuL9kn';
export const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
export const SOURCE = 'F8FqZuUKfoy58aHLW6bfeEhfW9sTtJyqFTqnxVmGZ6dU';
export const PAYEE_TOKEN_ACCOUNT = '28AymsqjJ6p312raqaNUNn8DADT4kyRAwT2nJ87scmPy';
export const DRAFTED = '2026-06-30T08:25:24Z';

const SYSTEM = '11111111111111111111111111111111';
const META = 'metaThtkusoWYDvHBFXfvc93Z3d8iBeDZ4DVyq8SYVR';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const seconds = (iso: string): number => Date.parse(iso) / 1000;
const flag = (b: boolean): Buffer => Buffer.from([b ? 1 : 0]);
const some = (b: Buffer): Buffer => Buffer.concat([Buffer.from([1]), b]);
const none = Buffer.from([0]);

type Acct = [string, boolean, boolean];
interface StoredIx {
  readonly program: string;
  readonly accounts: readonly Acct[];
  readonly data: Buffer;
}

const padded = (hexHead: string, length: number): Buffer => Buffer.concat([Buffer.from(hexHead, 'hex'), Buffer.alloc(length - hexHead.length / 2)]);

export const STORED: readonly { readonly executed: string; readonly ix: StoredIx }[] = [
  {
    executed: '2026-07-06T08:26:17Z',
    ix: { program: META, data: padded('1e237586c48b2c1968fbfdcd824b1818', 73), accounts: [[TREASURY, true, true], [TREASURY, true, false], ['5MPSbn2eKtTYa9N151mepiuaNiGZRqFCqAhqa624gM8o', false, true], ['HsEeBFqFfo2uNrYTR1aAhQLdjCiNBCBjnacJtADEUM1L', false, false], [SYSTEM, false, false]] },
  },
  {
    executed: '2026-07-06T08:26:22Z',
    ix: {
      program: META,
      data: padded('a883b309e8623dfa0400000011000000', 147),
      accounts: [
        [TREASURY, true, true],
        [TREASURY, true, false],
        ['5MPSbn2eKtTYa9N151mepiuaNiGZRqFCqAhqa624gM8o', false, true],
        ['HsEeBFqFfo2uNrYTR1aAhQLdjCiNBCBjnacJtADEUM1L', false, false],
        ['HsEeBFqFfo2uNrYTR1aAhQLdjCiNBCBjnacJtADEUM1L', false, false],
        [SYSTEM, false, false],
        ['6kQWcJ2XxNLvJrgTPBMQxYTbYGRzfAbeusYHdrmGMwFi', false, false],
        ['CFHQhv3yQALrqniWtSLPFuejUi1KneLcJRneZn3G8dZq', false, false],
        ['2jpYjxSDdxNUZrddaNEsfpKzarPc2YtYUvKX7G5s5k5n', false, false],
        ['bAmtrggHmECTeDvbw3XQ7rYCb1SXPg4qm7cbHeBCPm7', false, false],
      ],
    },
  },
  {
    executed: '2026-07-06T08:26:24Z',
    ix: { program: ATA, data: Buffer.from('01', 'hex'), accounts: [[TREASURY, true, true], [PAYEE_TOKEN_ACCOUNT, false, true], ['9bxWkNf3BtJ6iehq9KbX9uCWMjem4TFiPZ19T2sYJHvQ', false, false], [BONK, false, false], [SYSTEM, false, false], [TOKEN, false, false]] },
  },
  {
    executed: '2026-07-06T08:26:28Z',
    ix: { program: TOKEN, data: Buffer.from('0cf81fedcdda77240605', 'hex'), accounts: [[SOURCE, false, true], [BONK, false, false], [PAYEE_TOKEN_ACCOUNT, false, true], [TREASURY, true, false]] },
  },
];

/** A ProposalTransactionV2 account (SPL Governance account type 13). */
export function proposalTransactionBytes(proposal: string, index: number, executed: string, ix: StoredIx): Buffer {
  const accounts = Buffer.concat([u32(ix.accounts.length), ...ix.accounts.map(([k, s, w]) => Buffer.concat([keyBytes(k), flag(s), flag(w)]))]);
  const instruction = Buffer.concat([keyBytes(ix.program), accounts, u32(ix.data.length), ix.data]);
  return Buffer.concat([Buffer.from([13]), keyBytes(proposal), Buffer.from([0]), u16(index), u32(0), u32(1), instruction, some(i64(seconds(executed))), Buffer.from([1]), Buffer.alloc(8)]);
}

/** A ProposalV2 account (SPL Governance account type 14) with one option holding `transactions` stored transactions. */
export function proposalBytes(o: { name: string; drafted: string; transactions: number; state?: number }): Buffer {
  const option = Buffer.concat([str('Approve'), u64(0), Buffer.from([1]), u16(o.transactions), u16(o.transactions), u16(o.transactions)]);
  return Buffer.concat([
    Buffer.from([14]),
    keyBytes(key('governance')),
    keyBytes(key('governing-mint')),
    Buffer.from([o.state ?? 5]),
    keyBytes(key('token-owner-record')),
    Buffer.from([1, 1]),
    Buffer.from([0]),
    u32(1),
    option,
    some(u64(0)),
    Buffer.from([0]),
    none,
    none,
    i64(seconds(o.drafted)),
    none,
    none,
    none,
    none,
    none,
    none,
    Buffer.from([0]),
    none,
    none,
    none,
    Buffer.alloc(64),
    str(o.name),
    str(''),
    u64(0),
  ]);
}

export const BIP76_PROPOSAL = proposalBytes({ name: 'BIP # 76 - Sowellian BonkDAO', drafted: DRAFTED, transactions: 4 });
export const BIP76_TRANSACTIONS = STORED.map((s, i) => proposalTransactionBytes(BIP76, i, s.executed, s.ix));
export { SPL_GOVERNANCE_PROGRAM };
