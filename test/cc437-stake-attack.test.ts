// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// CC437 C2: second adversarial attack on SA-617 (stakeAuthorityChangesOf) and SA-618 (stakeWithdrawalsOf),
// checked against solana-program/stake at commit 8fd8e404 (program/src/processor.rs and interface/src/state.rs).
// Every attempt uses offline crafted transaction JSON or instruction bytes; no real keys and no network.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode } from '../src/base58';
import { isOnCurve } from '../src/curve';
import { PROGRAMS } from '../src/decode';
import { readTransaction } from '../src/tx';
import { stakeAuthorityChangesOf, stakeWithdrawalsOf, walletEvents } from '../src/wallet';

const k = (seed: string): string => base58Encode(createHash('sha256').update(`cc437:${seed}`).digest());
const findCurve = (want: boolean, tag: string): string => {
  for (let i = 0; i < 64; i += 1) {
    const cand = k(`${tag}:${i}`);
    if (isOnCurve(cand) === want) return cand;
  }
  throw new Error('no matching curve key');
};
const keyBytes = (a: string): number[] => Array.from(base58Decode(a)!);
const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
const u64 = (n: bigint): number[] => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 255n));

const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const WALLET = findCurve(true, 'watched-wallet');
const THIEF = findCurve(true, 'thief');
const STRANGER = findCurve(true, 'stranger');
const DECOY = findCurve(true, 'decoy');
const STAKE = findCurve(true, 'stake-account');
const VAULT_PDA = findCurve(false, 'watched-vault-pda');
const POOL_PDA = findCurve(false, 'stake-pool-pda');
const WRAPPER_PROG = findCurve(false, 'wrapper-program');
const LST_MINT = findCurve(false, 'lst-mint');

/** Builds a raw getTransaction JSON response supporting static signers, lookup-table loadedAddresses, and inner CPIs. */
function rawTx(opts: {
  signers: string[];
  unsigned?: string[];
  loadedWritable?: string[];
  loadedReadonly?: string[];
  readonlySignedCount?: number;
  top: { program: string; accounts: string[]; data: number[] }[];
  inner?: Record<number, { program: string; accounts: string[]; data: number[] }[]>;
  preTokens?: { accountKey: string; mint: string; owner: string; amount: string; decimals: number }[];
  postTokens?: { accountKey: string; mint: string; owner: string; amount: string; decimals: number }[];
}) {
  const staticKeys: string[] = [...opts.signers];
  for (const u of opts.unsigned ?? []) if (!staticKeys.includes(u)) staticKeys.push(u);
  const loadedW = opts.loadedWritable ?? [];
  const loadedR = opts.loadedReadonly ?? [];
  for (const ix of [...opts.top, ...Object.values(opts.inner ?? {}).flat()]) {
    for (const acc of [ix.program, ...ix.accounts]) {
      if (!staticKeys.includes(acc) && !loadedW.includes(acc) && !loadedR.includes(acc)) staticKeys.push(acc);
    }
  }
  const allKeys = [...staticKeys, ...loadedW, ...loadedR];
  const idx = (a: string): number => {
    const at = allKeys.indexOf(a);
    if (at < 0) throw new Error(`missing key ${a}`);
    return at;
  };
  const enc = (ix: { program: string; accounts: string[]; data: number[] }) => ({
    programIdIndex: idx(ix.program),
    accounts: ix.accounts.map(idx),
    data: base58Encode(Uint8Array.from(ix.data)),
  });
  const mapTok = (list?: { accountKey: string; mint: string; owner: string; amount: string; decimals: number }[]) =>
    (list ?? []).map((t) => ({
      accountIndex: idx(t.accountKey),
      mint: t.mint,
      owner: t.owner,
      uiTokenAmount: { amount: t.amount, decimals: t.decimals },
    }));
  const readonlySigned = opts.readonlySignedCount ?? 0;
  return readTransaction('cc437OfflineSig', {
    slot: 437000,
    blockTime: 1775059200,
    version: loadedW.length + loadedR.length > 0 ? 0 : 'legacy',
    transaction: {
      message: {
        header: {
          numRequiredSignatures: opts.signers.length,
          numReadonlySignedAccounts: readonlySigned,
          numReadonlyUnsignedAccounts: 0,
        },
        accountKeys: staticKeys,
        instructions: opts.top.map(enc),
      },
      signatures: opts.signers.map((_, i) => `sig${i}`),
    },
    meta: {
      err: null,
      fee: 5000,
      preBalances: allKeys.map(() => 10_000_000_000),
      postBalances: allKeys.map((_, i) => (i === 0 ? 9_999_995_000 : 10_000_000_000)),
      preTokenBalances: mapTok(opts.preTokens),
      postTokenBalances: mapTok(opts.postTokens),
      innerInstructions: Object.entries(opts.inner ?? {}).map(([i, list]) => ({ index: Number(i), instructions: list.map(enc) })),
      ...(loadedW.length + loadedR.length > 0 ? { loadedAddresses: { writable: loadedW, readonly: loadedR } } : {}),
    },
  });
}

describe('CC437 C2(a): stake hand-over and stake withdraw dodge attempts', () => {
  it('D1 (defended): Stake::Withdraw placing the real withdrawer at the optional custodian slot is caught by SA-618', () => {
    // processor.rs:128-154,794: collect_signers_checked inserts both authority_info and custodian_info into signers.
    // An attacker signing at authority_info (slot 2) while placing WALLET (signer) at custodian_info (slot 3) succeeds on unlocked stake.
    const tx = rawTx({
      signers: [STRANGER, WALLET],
      top: [{ program: PROGRAMS.stake, accounts: [STAKE, THIEF, STRANGER, WALLET], data: [...u32(4), ...u64(2_000_000_000n)] }],
    });
    expect(stakeWithdrawalsOf(WALLET, tx).map((e) => [e.alertId, e.fields.amount, e.fields.to])).toEqual([['SA-618', '2', THIEF]]);
  });

  it('D2 (defended): Stake::Withdraw Clock-slot layout with a non-StakeHistory dummy at slot 3 is caught by SA-618', () => {
    // processor.rs:766-768 checks Clock::check_id(accounts[2]) and skips accounts[3] without checking StakeHistory::check_id.
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: PROGRAMS.stake, accounts: [STAKE, THIEF, CLOCK, DECOY, WALLET], data: [...u32(4), ...u64(3_500_000_000n)] }],
    });
    expect(stakeWithdrawalsOf(WALLET, tx).map((e) => [e.alertId, e.fields.amount])).toEqual([['SA-618', '3.5']]);
  });

  it('D3 (defended): versioned v0 transaction with lookup-table accounts and a partial/secondary readonly signer is caught', () => {
    // STAKE and THIEF loaded from writable ALT, CLOCK and DECOY from readonly ALT; STRANGER pays fee, WALLET is readonly signer #2.
    const tx = rawTx({
      signers: [STRANGER, WALLET],
      readonlySignedCount: 1,
      loadedWritable: [STAKE, THIEF],
      loadedReadonly: [CLOCK, DECOY],
      top: [
        { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, DECOY, WALLET], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] },
        { program: PROGRAMS.stake, accounts: [STAKE, THIEF, CLOCK, DECOY, WALLET], data: [...u32(4), ...u64(9_000_000_000n)] },
      ],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => e.alertId)).toEqual(['SA-617']);
    expect(stakeWithdrawalsOf(WALLET, tx).map((e) => e.alertId)).toEqual(['SA-618']);
  });

  it('D4 (defended with knownStake): inner CPI Stake::Withdraw and Stake::Authorize on a PDA vault fire when knownStake lists the stake account', () => {
    const tx = rawTx({
      signers: [STRANGER],
      top: [{ program: WRAPPER_PROG, accounts: [VAULT_PDA], data: [1] }],
      inner: {
        0: [
          { program: PROGRAMS.stake, accounts: [STAKE, VAULT_PDA], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] },
          { program: PROGRAMS.stake, accounts: [STAKE, THIEF, VAULT_PDA], data: [...u32(4), ...u64(4_000_000_000n)] },
        ],
      },
    });
    expect(walletEvents(VAULT_PDA, tx, { knownStake: new Set([STAKE]) }).map((e) => [e.alertId, e.fields.signed])).toEqual([
      ['SA-617', 'unproven'],
      ['SA-618', 'unproven'],
    ]);
    // Documented CLI limit: without knownStake, unproven PDA CPI signatures raise nothing.
    expect(walletEvents(VAULT_PDA, tx)).toEqual([]);
  });

  it('D5 (dodge -> size-S fix): self-signed stake account (accounts[0] === WALLET) in Clock-order Authorize with a decoy at slot 2', () => {
    // processor.rs:115-125,333,368-378: collect_signers scans ALL accounts including accounts[0] (the stake account itself).
    // With Clock at slot 1 and DECOY at slot 2, WALLET signing only at slot 0 succeeds on mainnet and hands withdrawer to THIEF.
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: PROGRAMS.stake, accounts: [WALLET, CLOCK, DECOY], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] }],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => [e.alertId, e.fields.stake, e.fields.to])).toEqual([['SA-617', WALLET, THIEF]]);
  });

  it('D6 (dodge -> size-S fix): AuthorizeWithSeed (8) and AuthorizeCheckedWithSeed (11) with >32-byte seed when WALLET signs at custodian slot', () => {
    // processor.rs:1028-1045,1159-1179,1463: bincode accepts any String length for authority_seed; Pubkey::create_with_seed (which caps
    // seed <= 32 bytes) is skipped when accounts[1] (base) is NOT a signer! collect_signers_checked inserts custodian (WALLET) directly into
    // signers as a normal pubkey, so WALLET signing at custodian slot hands over ANY ordinary stake account while seed > 32 bytes.
    const longSeed = Buffer.from('a'.repeat(33), 'utf8');
    const tx = rawTx({
      signers: [WALLET, THIEF],
      unsigned: [DECOY],
      top: [
        {
          program: PROGRAMS.stake,
          accounts: [STAKE, DECOY, CLOCK, WALLET],
          data: [...u32(8), ...keyBytes(THIEF), ...u32(1), ...u64(BigInt(longSeed.length)), ...longSeed, ...keyBytes(PROGRAMS.system)],
        },
        {
          program: PROGRAMS.stake,
          accounts: [STAKE, DECOY, CLOCK, THIEF, WALLET],
          data: [...u32(11), ...u32(1), ...u64(BigInt(longSeed.length)), ...longSeed, ...keyBytes(PROGRAMS.system)],
        },
      ],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => [e.alertId, e.fields.to])).toEqual([
      ['SA-617', THIEF],
      ['SA-617', THIEF],
    ]);
  });

  it('D7 (REAL DODGE, stays RED): SetLockup (tag 6) and SetLockupChecked (tag 12) hand lockup custodian control to THIEF and freeze WALLET out', () => {
    // processor.rs:917-934,1184-1219 and interface/src/state.rs:450-466,513-539: when lockup is not in force, withdrawer (WALLET) can call
    // SetLockup(unix_timestamp=Some(4102444800), epoch=None, custodian=Some(THIEF)). Once set, WALLET can NO LONGER withdraw or change
    // withdrawer without THIEF's custodian signature. decodeStake throws UNKNOWN_INSTRUCTION for variant 6, so walletEvents raises nothing.
    const lockupTs = Buffer.alloc(8);
    lockupTs.writeBigInt64LE(4102444800n);
    const tx = rawTx({
      signers: [WALLET],
      top: [
        {
          program: PROGRAMS.stake,
          accounts: [STAKE, WALLET],
          // tag 6 (SetLockup), Option<i64> Some(4102444800), Option<u64> None (0), Option<Pubkey> Some(THIEF)
          data: [...u32(6), 1, ...lockupTs, 0, 1, ...keyBytes(THIEF)],
        },
      ],
    });
    expect(walletEvents(WALLET, tx).length).toBeGreaterThan(0);
  });
});

describe('CC437 C2(b): stake hand-over and stake withdraw spoof attempts', () => {
  it('S1 (defended): a stranger naming an unsigned on-curve WALLET in Authorize or Withdraw raises nothing', () => {
    const tx = rawTx({
      signers: [STRANGER],
      unsigned: [WALLET],
      top: [
        { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET, STRANGER], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] },
        { program: PROGRAMS.stake, accounts: [STAKE, THIEF, STRANGER, WALLET], data: [...u32(4), ...u64(1_000_000_000n)] },
      ],
    });
    expect(walletEvents(WALLET, tx)).toEqual([]);
  });

  it('S2 (spoof -> size-S fix): AuthorizeWithSeed (8) and AuthorizeCheckedWithSeed (11) ignore trailing signers past custodian', () => {
    // processor.rs:127-154,1018-1036,1157-1170: AuthorizeWithSeed uses collect_signers_checked (only base at 1 and custodian at 2 or 3).
    // Trailing account 4 (WALLET, e.g. fee payer) is never added to signers by the Stake program and must NOT trigger SA-617.
    const seed = Buffer.from('s0', 'utf8');
    const tx = rawTx({
      signers: [WALLET, STRANGER, THIEF],
      top: [
        {
          program: PROGRAMS.stake,
          accounts: [STAKE, STRANGER, CLOCK, STRANGER, WALLET],
          data: [...u32(8), ...keyBytes(THIEF), ...u32(1), ...u64(BigInt(seed.length)), ...seed, ...keyBytes(PROGRAMS.system)],
        },
        {
          program: PROGRAMS.stake,
          accounts: [STAKE, STRANGER, CLOCK, THIEF, STRANGER, WALLET],
          data: [...u32(11), ...u32(1), ...u64(BigInt(seed.length)), ...seed, ...keyBytes(PROGRAMS.system)],
        },
      ],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx)).toEqual([]);
  });

  it.fails('S3 (LIMIT, kept red as it.fails: a getTransaction answer has no inner is_signer bits, so a wallet that signed the outer transaction cannot be told apart from a real hand-over; silencing it would open a drainer dodge; README Limits): inner CPI Stake::Authorize where WALLET signed the outer tx for a router call, NOT the inner CPI', () => {
    // WALLET signs outer tx calling WRAPPER_PROG (e.g. DEX or claim router). WRAPPER_PROG's inner CPI runs Stake::Authorize on its own
    // POOL_PDA stake account and passes WALLET as a read-only NON-SIGNER extra account (AccountMeta.is_signer = false in invoke_signed).
    // Solana's getTransaction JSON omits inner-instruction is_signer bits, so signedBy(WALLET) sees tx.signers.includes(WALLET) and fires!
    const poolStake = k('pool-owned-stake');
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: WRAPPER_PROG, accounts: [WALLET, POOL_PDA, poolStake], data: [9] }],
      inner: {
        0: [{ program: PROGRAMS.stake, accounts: [poolStake, CLOCK, POOL_PDA, WALLET], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] }],
      },
    });
    expect(stakeAuthorityChangesOf(WALLET, tx)).toEqual([]);
  });

  it.fails('S4 (LIMIT, kept red as it.fails: the wallet is a real transaction signer listed in the instruction; the stake program would accept its signature, so this is reported; README Limits): top-level co-signed / fee-sponsored tx where STRANGER moves STRANGER_STAKE and appends WALLET at slot 3', () => {
    // WALLET pays the fee or co-signs an OTC swap in ix[0]; STRANGER appends WALLET as a trailing account on STRANGER's own stake Authorize in ix[1].
    // processor.rs:368-401 succeeds on STRANGER's stake account using STRANGER's signature, yet SA-617 fires signed=yes for WALLET.
    const strangerStake = k('stranger-own-stake');
    const tx = rawTx({
      signers: [WALLET, STRANGER],
      top: [
        { program: WRAPPER_PROG, accounts: [WALLET, STRANGER], data: [1] },
        { program: PROGRAMS.stake, accounts: [strangerStake, CLOCK, STRANGER, WALLET], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] },
      ],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx)).toEqual([]);
  });

  it.fails('S5a (LIMIT, kept red as it.fails: a stake pool deposit hands the withdrawer to the pool; any pool, real or fake, can mint tokens back, so the hand-over is still reported once, as the withdrawer; README Limits): routine liquid-staking DepositStake CPI minting LST back to WALLET in the same transaction', () => {
    // Depositing STAKE into an SPL Stake Pool (Marinade / Jito / Sanctum) runs inner Stake::Authorize (staker + withdrawer -> POOL_PDA)
    // while minting LST tokens directly into WALLET's token account in the same transaction. SA-617 currently fires two takeover alerts.
    const walletLstAta = k('wallet-lst-ata');
    const tx = rawTx({
      signers: [WALLET],
      unsigned: [walletLstAta],
      preTokens: [{ accountKey: walletLstAta, mint: LST_MINT, owner: WALLET, amount: '0', decimals: 9 }],
      postTokens: [{ accountKey: walletLstAta, mint: LST_MINT, owner: WALLET, amount: '100000000000', decimals: 9 }],
      top: [{ program: WRAPPER_PROG, accounts: [STAKE, WALLET, POOL_PDA, walletLstAta], data: [2] }],
      inner: {
        0: [
          { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: [...u32(1), ...keyBytes(POOL_PDA), ...u32(0)] },
          { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: [...u32(1), ...keyBytes(POOL_PDA), ...u32(1)] },
        ],
      },
    });
    expect(stakeAuthorityChangesOf(WALLET, tx)).toEqual([]);
  });

  it('S5b (REAL SPOOF, stays RED): routine staker-only delegation (StakeAuthorize::Staker) raises the same SA-617 takeover alert as withdrawer', () => {
    // interface/src/state.rs:417-432 and processor.rs:306-310,798-800: staker authority can never withdraw lamports or alter withdrawer.
    const validatorBot = k('validator-rebalance-bot');
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: [...u32(1), ...keyBytes(validatorBot), ...u32(0)] }],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx)).toEqual([]);
  });

  it('S6 (REAL SPOOF, stays RED): program-address wallet with knownStake spoofed when a separate staker bot rotates staker via CPI', () => {
    // VAULT_PDA holds cold withdrawer on STAKE (in knownStake), while STRANGER holds hot staker. STRANGER rotates staker via WRAPPER_PROG CPI
    // and appends VAULT_PDA (non-signer) at slot 3. Succeeds on chain (state.rs:444); VAULT_PDA never signed, yet SA-617 fires signed=unproven!
    const tx = rawTx({
      signers: [STRANGER],
      top: [{ program: WRAPPER_PROG, accounts: [STRANGER, STAKE, VAULT_PDA], data: [3] }],
      inner: {
        0: [{ program: PROGRAMS.stake, accounts: [STAKE, CLOCK, STRANGER, VAULT_PDA], data: [...u32(1), ...keyBytes(DECOY), ...u32(0)] }],
      },
    });
    expect(stakeAuthorityChangesOf(VAULT_PDA, tx, { knownStake: new Set([STAKE]) })).toEqual([]);
  });
});

describe('CC437 limits S3, S4, S5a: the alert still fires, once, as the withdrawer hand-over (no silent dodge)', () => {
  it('S3 shape: one SA-617, withdrawer, signed yes', () => {
    const poolStake = k('pool-owned-stake');
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: WRAPPER_PROG, accounts: [WALLET, POOL_PDA, poolStake], data: [9] }],
      inner: { 0: [{ program: PROGRAMS.stake, accounts: [poolStake, CLOCK, POOL_PDA, WALLET], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] }] },
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => [e.fields.role, e.fields.signed])).toEqual([['withdrawer', 'yes']]);
  });

  it('S4 shape: one SA-617, withdrawer, signed yes', () => {
    const tx = rawTx({
      signers: [WALLET, STRANGER],
      top: [
        { program: WRAPPER_PROG, accounts: [WALLET, STRANGER], data: [1] },
        { program: PROGRAMS.stake, accounts: [k('stranger-own-stake'), CLOCK, STRANGER, WALLET], data: [...u32(1), ...keyBytes(THIEF), ...u32(1)] },
      ],
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => [e.fields.role, e.fields.signed])).toEqual([['withdrawer', 'yes']]);
  });

  it('S5a shape: one SA-617 (the staker half is not reported), withdrawer to the pool', () => {
    const tx = rawTx({
      signers: [WALLET],
      top: [{ program: WRAPPER_PROG, accounts: [STAKE, WALLET, POOL_PDA], data: [2] }],
      inner: {
        0: [
          { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: [...u32(1), ...keyBytes(POOL_PDA), ...u32(0)] },
          { program: PROGRAMS.stake, accounts: [STAKE, CLOCK, WALLET], data: [...u32(1), ...keyBytes(POOL_PDA), ...u32(1)] },
        ],
      },
    });
    expect(stakeAuthorityChangesOf(WALLET, tx).map((e) => [e.fields.role, e.fields.to])).toEqual([['withdrawer', POOL_PDA]]);
  });
});
