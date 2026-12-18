// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Decode, base58Encode } from './base58';

/**
 * SOLANA INSTRUCTION DECODERS. Pure: bytes in, typed fields out. Nothing here reads a chain.
 *
 * Layouts, each read from public source at the commit named:
 *   BPF Upgradeable Loader   solana-program/loader-v3 @ b9c8ab343229851ebaa1607ec64b1d9a9a3ffc41
 *     upgrade.rs (u32 tag 3; accounts programdata, program, buffer, spill, rent, clock, authority), set_authority.rs
 *     (tag 4; target, current authority, then the new authority when there is one), set_authority_checked.rs (tag 7).
 *   SPL Token                solana-program/token @ 57bd873fdec3f6c7585068b190f6122e998cd4df
 *     instruction.rs: Approve 4, Revoke 5, SetAuthority 6 (u8 authority type, COption<Pubkey>), ApproveChecked 13.
 *   Token-2022               solana-program/token-2022 @ 3f85f9cf0764a15869d4c11411cfe022eaa1d6ee
 *     the same tags; AuthorityType 0 to 17.
 *   System program           solana-program/system @ 6dd577446aeefd75ca97100a5b1ffe11bf8b38e0
 *     Assign 1, AdvanceNonceAccount 4, InitializeNonceAccount 6, AuthorizeNonceAccount 7 (u32 tag).
 *   Stake program            solana-program/stake @ 76fd2b917fe2ef46c467fd52fe1d6d717eddea9b
 *     Authorize 1, AuthorizeChecked 10 (u32 variant; StakeAuthorize 0 staker, 1 withdrawer).
 *   Squads v4                Squads-Protocol/v4 @ af94153ff77a28b6effe46b9c94baaa93742b48c
 *     lib.rs and instructions/: the six multisig config functions, config_transaction_execute, and (with
 *     `squadsProposals`) config_transaction_create, vault_transaction_create, proposal_create, proposal_approve.
 *     Anchor discriminators are the first 8 bytes of sha256("global:" + name), computed here, never typed.
 *
 * Trailing bytes are ignored, as the programs ignore them; a SHORT instruction is MALFORMED. An unknown program, or an
 * instruction of a known program that is not decoded here, throws a typed error and is never given a default result.
 */

export const PROGRAMS = {
  loaderV3: 'BPFLoaderUpgradeab1e11111111111111111111111',
  splToken: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  system: '11111111111111111111111111111111',
  stake: 'Stake11111111111111111111111111111111111111',
  squadsV4: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf',
} as const;

export type SolDecodeErrorCode = 'UNKNOWN_PROGRAM' | 'UNKNOWN_INSTRUCTION' | 'MALFORMED';

export class SolDecodeError extends Error {
  constructor(
    readonly code: SolDecodeErrorCode,
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'SolDecodeError';
  }
}

/** One instruction once account indexes are resolved to keys. Keys are base58. */
export interface RawInstruction {
  readonly programId: string;
  readonly accounts: readonly string[];
  readonly data: Uint8Array;
}

export const TOKEN_2022_AUTHORITY_TYPES = [
  'MintTokens',
  'FreezeAccount',
  'AccountOwner',
  'CloseAccount',
  'TransferFeeConfig',
  'WithheldWithdraw',
  'CloseMint',
  'InterestRate',
  'PermanentDelegate',
  'ConfidentialTransferMint',
  'TransferHookProgramId',
  'ConfidentialTransferFeeConfig',
  'MetadataPointer',
  'GroupPointer',
  'GroupMemberPointer',
  'ScaledUiAmount',
  'Pause',
  'PermissionedBurn',
] as const;
export type TokenAuthorityType = (typeof TOKEN_2022_AUTHORITY_TYPES)[number];
const SPL_TOKEN_AUTHORITY_TYPES = 4;

export type SquadsChange =
  | { readonly what: 'AddMember'; readonly member: string; readonly permissions: number }
  | { readonly what: 'RemoveMember'; readonly member: string }
  | { readonly what: 'ChangeThreshold'; readonly threshold: number }
  | { readonly what: 'SetTimeLock'; readonly timeLock: number }
  | { readonly what: 'SetConfigAuthority'; readonly configAuthority: string }
  | { readonly what: 'SetRentCollector'; readonly rentCollector: string | null };

export type SquadsAction =
  | SquadsChange
  | { readonly what: 'AddSpendingLimit'; readonly vaultIndex: number; readonly mint: string; readonly amount: bigint; readonly period: 'OneTime' | 'Day' | 'Week' | 'Month'; readonly members: readonly string[]; readonly destinations: readonly string[] }
  | { readonly what: 'RemoveSpendingLimit'; readonly spendingLimit: string };

/** An account a vault message loads through a lookup table that was not read is written `lookup:<table>:<kind>:<n>`. */
export type SquadsInnerInstruction = RawInstruction;

export type Decoded =
  | { readonly kind: 'LoaderUpgrade'; readonly programData: string; readonly program: string; readonly buffer: string; readonly spill: string; readonly authority: string }
  | { readonly kind: 'LoaderSetAuthority'; readonly checked: boolean; readonly target: string; readonly currentAuthority: string; readonly newAuthority: string | null }
  | { readonly kind: 'TokenSetAuthority'; readonly program: 'spl-token' | 'token-2022'; readonly account: string; readonly authorityType: TokenAuthorityType; readonly currentAuthority: string; readonly newAuthority: string | null }
  | { readonly kind: 'TokenApprove'; readonly program: 'spl-token' | 'token-2022'; readonly source: string; readonly mint: string | null; readonly delegate: string; readonly owner: string; readonly amount: bigint; readonly decimals: number | null }
  | { readonly kind: 'TokenRevoke'; readonly program: 'spl-token' | 'token-2022'; readonly source: string; readonly owner: string }
  | { readonly kind: 'NonceInitialize'; readonly nonceAccount: string; readonly newAuthority: string }
  | { readonly kind: 'NonceAuthorize'; readonly nonceAccount: string; readonly currentAuthority: string; readonly newAuthority: string }
  | { readonly kind: 'NonceAdvance'; readonly nonceAccount: string; readonly authority: string }
  | { readonly kind: 'SystemAssign'; readonly account: string; readonly owner: string }
  | {
      readonly kind: 'StakeAuthorize';
      readonly checked: boolean;
      readonly stakeAccount: string;
      /** The account at the authority slot (for the seed variants, the base). The program does not check this slot is the authority. */
      readonly currentAuthority: string;
      readonly newAuthority: string;
      readonly role: 'staker' | 'withdrawer';
      /** Every account of the instruction that can carry the authority's signature: all but the stake account, the Clock sysvar and the new authority. */
      readonly signerSlots: readonly string[];
      /** AuthorizeWithSeed (8) and AuthorizeCheckedWithSeed (11): the authority is the address made from `base`, which must sign. */
      readonly seed?: { readonly base: string; readonly address: string };
    }
  | {
      readonly kind: 'StakeSetLockup';
      readonly checked: boolean;
      readonly stakeAccount: string;
      /** Null when the instruction leaves that part of the lockup as it was. */
      readonly unixTimestamp: bigint | null;
      readonly epoch: bigint | null;
      readonly custodian: string | null;
      /** Account 1, where clients put the withdrawer (or the current custodian). The program does not check this slot. */
      readonly currentAuthority: string | null;
      /** Every account that can carry the withdrawer's (or the current custodian's) signature: the program collects them all. */
      readonly signerSlots: readonly string[];
    }
  | { readonly kind: 'StakeWithdraw'; readonly stakeAccount: string; readonly to: string; readonly authority: string; readonly custodian: string | null; readonly lamports: bigint }
  | { readonly kind: 'SquadsConfig'; readonly multisig: string; readonly configAuthority: string; readonly change: SquadsChange; readonly memo: string | null }
  | { readonly kind: 'SquadsConfigTransactionExecute'; readonly multisig: string; readonly member: string; readonly proposal: string; readonly transaction: string }
  | { readonly kind: 'SquadsConfigProposal'; readonly multisig: string; readonly transaction: string; readonly creator: string; readonly actions: readonly SquadsAction[]; readonly memo: string | null }
  | { readonly kind: 'SquadsVaultProposal'; readonly multisig: string; readonly transaction: string; readonly creator: string; readonly vaultIndex: number; readonly instructions: readonly SquadsInnerInstruction[]; readonly lookupAccounts: number; readonly memo: string | null }
  | { readonly kind: 'SquadsProposalCreate'; readonly multisig: string; readonly proposal: string; readonly creator: string; readonly transactionIndex: bigint; readonly draft: boolean }
  | { readonly kind: 'SquadsProposalApprove'; readonly multisig: string; readonly member: string; readonly proposal: string; readonly memo: string | null };

export interface DecodeOptions {
  /** Decode the four Squads v4 proposal instructions; without it they throw UNKNOWN_INSTRUCTION. */
  readonly squadsProposals?: boolean;
  /** Lookup tables read by the caller, table address to its addresses in order, for Squads vault messages. */
  readonly lookupTables?: ReadonlyMap<string, readonly string[]>;
}

export const ADDRESS_LOOKUP_TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';

/** The addresses a lookup table account holds (owner check, state tag 1, 56 byte meta, then 32 byte keys), or null. */
export function lookupTableAddresses(owner: unknown, bytes: Uint8Array): string[] | null {
  if (owner !== ADDRESS_LOOKUP_TABLE_PROGRAM || bytes.length < 56 || (bytes.length - 56) % 32 !== 0) return null;
  if (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) !== 1) return null;
  const out: string[] = [];
  for (let at = 56; at < bytes.length; at += 32) out.push(base58Encode(bytes.subarray(at, at + 32)));
  return out;
}

/** The lookup tables a Squads v4 vault_transaction_create names in its message; [] for anything else. */
export function squadsLookupTables(ix: RawInstruction): string[] {
  if (ix.programId !== PROGRAMS.squadsV4 || ix.data.length < 8) return [];
  if (SQUADS_PROPOSAL_DISCRIMINATORS.get(hex8(ix.data)) !== 'vault_transaction_create') return [];
  try {
    const c = new Cursor(ix.data.subarray(8), 'squads-v4');
    c.u8('vault index');
    c.u8('ephemeral signers');
    return [...new Set(parseVaultMessage(c.take(c.u32('transaction message length'), 'transaction message')).lookups.map((l) => l.table))];
  } catch {
    return [];
  }
}

/** A Squads v4 multisig's settings. `voters` counts members holding the Vote permission (1 << 1). */
export interface SquadsMultisigConfig {
  readonly threshold: number;
  readonly timeLock: number;
  readonly voters: number;
  readonly members: number;
  /** The key that can change the settings alone, or null for an autonomous multisig. */
  readonly configAuthority: string | null;
}

const hex8 = (b: Uint8Array): string => Buffer.from(b.subarray(0, 8)).toString('hex');
const SQUADS_MULTISIG_ACCOUNT = createHash('sha256').update('account:Multisig').digest().subarray(0, 8).toString('hex');
const DEFAULT_KEY = base58Encode(new Uint8Array(32));

/**
 * A Squads v4 Multisig account (state/multisig.rs): discriminator, create_key, config_authority, threshold u16,
 * time_lock u32, transaction_index u64, stale_transaction_index u64, rent_collector Option<Pubkey>, bump u8,
 * members Vec<{key, u8 permissions}>. Null when the owner, discriminator or bytes do not fit.
 */
export function squadsMultisigConfig(owner: unknown, bytes: Uint8Array): SquadsMultisigConfig | null {
  if (owner !== PROGRAMS.squadsV4 || bytes.length < 8 || hex8(bytes) !== SQUADS_MULTISIG_ACCOUNT) return null;
  try {
    const c = new Cursor(bytes.subarray(8), 'squads-v4 multisig');
    c.key('create key');
    const authority = c.key('config authority');
    const threshold = c.u16('threshold');
    const timeLock = c.u32('time lock');
    c.u64('transaction index');
    c.u64('stale transaction index');
    if (c.bool('rent collector set')) c.key('rent collector');
    c.u8('bump');
    const members = c.u32('members');
    let voters = 0;
    for (let i = 0; i < members; i += 1) {
      c.key('member');
      if ((c.u8('permissions') & 2) !== 0) voters += 1;
    }
    return { threshold, timeLock, voters, members, configAuthority: authority === DEFAULT_KEY ? null : authority };
  } catch {
    return null;
  }
}

/** A forward reader over instruction data; every read past the end is MALFORMED. */
class Cursor {
  private at = 0;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly who: string,
  ) {}
  private need(n: number, what: string): Uint8Array {
    if (this.bytes.length - this.at < n) throw new SolDecodeError('MALFORMED', `${this.who}: ${what} needs ${n} byte(s) at offset ${this.at}, data has ${this.bytes.length}`);
    const out = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  u8(what: string): number {
    return this.need(1, what)[0]!;
  }
  u16(what: string): number {
    const b = this.need(2, what);
    return b[0]! | (b[1]! << 8);
  }
  u32(what: string): number {
    const b = this.need(4, what);
    return (b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0;
  }
  u64(what: string): bigint {
    const b = this.need(8, what);
    let v = 0n;
    for (let i = 7; i >= 0; i -= 1) v = (v << 8n) | BigInt(b[i]!);
    return v;
  }
  key(what: string): string {
    return base58Encode(this.need(32, what));
  }
  bool(what: string): boolean {
    const b = this.u8(what);
    if (b > 1) throw new SolDecodeError('MALFORMED', `${this.who}: ${what} is ${b}, not 0 or 1`);
    return b === 1;
  }
  take(n: number, what: string): Uint8Array {
    return Uint8Array.from(this.need(n, what));
  }
  list<T>(length: number, read: (i: number) => T): T[] {
    const out: T[] = [];
    for (let i = 0; i < length; i += 1) out.push(read(i));
    return out;
  }
  done(): boolean {
    return this.at === this.bytes.length;
  }
  optionKey(what: string): string | null {
    const tag = this.u8(`${what} tag`);
    if (tag === 0) return null;
    if (tag === 1) return this.key(what);
    throw new SolDecodeError('MALFORMED', `${this.who}: ${what} tag is ${tag}, not 0 or 1`);
  }
  memo(): string | null {
    const tag = this.u8('memo tag');
    if (tag === 0) return null;
    if (tag !== 1) throw new SolDecodeError('MALFORMED', `${this.who}: memo tag is ${tag}, not 0 or 1`);
    const raw = this.need(this.u32('memo length'), 'memo');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new SolDecodeError('MALFORMED', `${this.who}: memo is not UTF-8`);
    }
  }
}

function account(ix: RawInstruction, i: number, who: string, name: string): string {
  const k = ix.accounts[i];
  if (k === undefined) throw new SolDecodeError('MALFORMED', `${who}: account ${i} (${name}) is missing, the instruction has ${ix.accounts.length}`);
  return k;
}

function decodeLoader(ix: RawInstruction): Decoded {
  const who = 'loader-v3';
  const tag = new Cursor(ix.data, who).u32('tag');
  if (tag === 3) {
    return { kind: 'LoaderUpgrade', programData: account(ix, 0, who, 'programdata'), program: account(ix, 1, who, 'program'), buffer: account(ix, 2, who, 'buffer'), spill: account(ix, 3, who, 'spill'), authority: account(ix, 6, who, 'authority') };
  }
  if (tag === 4) {
    const next = ix.accounts[2];
    return { kind: 'LoaderSetAuthority', checked: false, target: account(ix, 0, who, 'buffer or programdata'), currentAuthority: account(ix, 1, who, 'current authority'), newAuthority: next === undefined || next === PROGRAMS.loaderV3 ? null : next };
  }
  if (tag === 7) {
    return { kind: 'LoaderSetAuthority', checked: true, target: account(ix, 0, who, 'buffer or programdata'), currentAuthority: account(ix, 1, who, 'current authority'), newAuthority: account(ix, 2, who, 'new authority') };
  }
  throw new SolDecodeError('UNKNOWN_INSTRUCTION', `${who} tag ${tag}`);
}

function decodeToken(ix: RawInstruction, program: 'spl-token' | 'token-2022'): Decoded {
  const c = new Cursor(ix.data, program);
  const tag = c.u8('tag');
  if (tag === 4 || tag === 13) {
    const amount = c.u64('amount');
    const decimals = tag === 13 ? c.u8('decimals') : null;
    const d = tag === 4 ? 1 : 2;
    return { kind: 'TokenApprove', program, source: account(ix, 0, program, 'source'), mint: tag === 13 ? account(ix, 1, program, 'mint') : null, delegate: account(ix, d, program, 'delegate'), owner: account(ix, d + 1, program, 'owner'), amount, decimals };
  }
  if (tag === 5) return { kind: 'TokenRevoke', program, source: account(ix, 0, program, 'source'), owner: account(ix, 1, program, 'owner') };
  if (tag !== 6) throw new SolDecodeError('UNKNOWN_INSTRUCTION', `${program} tag ${tag}`);
  const byte = c.u8('authority type');
  const limit = program === 'spl-token' ? SPL_TOKEN_AUTHORITY_TYPES : TOKEN_2022_AUTHORITY_TYPES.length;
  const authorityType = byte < limit ? TOKEN_2022_AUTHORITY_TYPES[byte] : undefined;
  if (authorityType === undefined) throw new SolDecodeError('MALFORMED', `${program}: authority type ${byte} is not one the program has`);
  const newAuthority = c.optionKey('new authority');
  return { kind: 'TokenSetAuthority', program, account: account(ix, 0, program, 'mint or account'), authorityType, currentAuthority: account(ix, 1, program, 'current authority'), newAuthority };
}

function decodeSystem(ix: RawInstruction): Decoded {
  const who = 'system';
  const c = new Cursor(ix.data, who);
  const tag = c.u32('tag');
  if (tag === 6) return { kind: 'NonceInitialize', newAuthority: c.key('nonce authority'), nonceAccount: account(ix, 0, who, 'nonce') };
  if (tag === 7) return { kind: 'NonceAuthorize', newAuthority: c.key('new nonce authority'), nonceAccount: account(ix, 0, who, 'nonce'), currentAuthority: account(ix, 1, who, 'current authority') };
  if (tag === 4) return { kind: 'NonceAdvance', nonceAccount: account(ix, 0, who, 'nonce'), authority: account(ix, 2, who, 'authority') };
  if (tag === 1) return { kind: 'SystemAssign', owner: c.key('new owner program'), account: account(ix, 0, who, 'assigned account') };
  throw new SolDecodeError('UNKNOWN_INSTRUCTION', `${who} tag ${tag}`);
}

/**
 * The Clock sysvar. The stake program takes Authorize and AuthorizeChecked in TWO account orders: when account 1 is this
 * sysvar (the order @solana/web3.js v1 builds), the authority is account 2 and, for AuthorizeChecked, the new authority is
 * account 3; otherwise they are accounts 1 and 2. Read from solana-program/stake program/src/processor.rs,
 * process_authorize and process_authorize_checked, at 76fd2b91, on 2026-12-16. Neither order makes the program check that
 * slot: it collects every signer of the instruction and checks the current authority is among them, so `signerSlots`
 * lists every account that can carry it (re-read at main 5df06a81 on 2026-12-17, with the seed variants 8 and 11).
 */
const CLOCK_SYSVAR = 'SysvarC1ock11111111111111111111111111111111';

function decodeStake(ix: RawInstruction): Decoded {
  const who = 'stake';
  const c = new Cursor(ix.data, who);
  const tag = c.u32('tag');
  const at = ix.accounts[1] === CLOCK_SYSVAR ? 2 : 1;
  const role = (n: number): 'staker' | 'withdrawer' => {
    if (n === 0) return 'staker';
    if (n === 1) return 'withdrawer';
    throw new SolDecodeError('MALFORMED', `stake: StakeAuthorize is ${n}, not 0 or 1`);
  };
  const slots = (newAuthority: string): string[] => ix.accounts.slice(1).filter((a, i, all) => a !== CLOCK_SYSVAR && a !== newAuthority && all.indexOf(a) === i);
  const seedBytes = (): string | null => {
    const n = c.u64('authority seed length');
    if (n > BigInt(ix.data.length)) throw new SolDecodeError('MALFORMED', `stake: authority seed is ${n} bytes`);
    const raw = c.take(Number(n), 'authority seed');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new SolDecodeError('MALFORMED', 'stake: authority seed is not UTF-8');
    }
    return raw.length <= 32 ? text : null;
  };
  const seedSlots = (base: string, custodian: string | undefined, newAuthority: string): string[] => [
    base,
    ...(custodian !== undefined && custodian !== CLOCK_SYSVAR && custodian !== newAuthority && custodian !== base ? [custodian] : []),
  ];
  const derived = (base: string, seed: string, owner: string): string => {
    const b = base58Decode(base);
    const o = base58Decode(owner);
    if (b === undefined || b.length !== 32 || o === undefined || o.length !== 32) throw new SolDecodeError('MALFORMED', 'stake: seed base or owner is not a 32 byte address');
    return base58Encode(createHash('sha256').update(b).update(Buffer.from(seed, 'utf8')).update(o).digest());
  };
  if (tag === 1) {
    const newAuthority = c.key('new authority');
    return { kind: 'StakeAuthorize', checked: false, newAuthority, role: role(c.u32('stake authorize')), stakeAccount: account(ix, 0, who, 'stake'), currentAuthority: account(ix, at, who, 'authority'), signerSlots: slots(newAuthority) };
  }
  if (tag === 10) {
    const newAuthority = account(ix, at + 1, who, 'new authority');
    return { kind: 'StakeAuthorize', checked: true, role: role(c.u32('stake authorize')), stakeAccount: account(ix, 0, who, 'stake'), currentAuthority: account(ix, at, who, 'authority'), newAuthority, signerSlots: slots(newAuthority) };
  }
  if (tag === 8) {
    const newAuthority = c.key('new authority');
    const r = role(c.u32('stake authorize'));
    const seed = seedBytes();
    const owner = c.key('authority owner');
    const base = account(ix, 1, who, 'authority base');
    const custodian = ix.accounts[2] === CLOCK_SYSVAR ? ix.accounts[3] : ix.accounts[2];
    return { kind: 'StakeAuthorize', checked: false, newAuthority, role: r, stakeAccount: account(ix, 0, who, 'stake'), currentAuthority: base, signerSlots: seedSlots(base, custodian, newAuthority), ...(seed !== null ? { seed: { base, address: derived(base, seed, owner) } } : {}) };
  }
  if (tag === 11) {
    const r = role(c.u32('stake authorize'));
    const seed = seedBytes();
    const owner = c.key('authority owner');
    const base = account(ix, 1, who, 'authority base');
    const newAt = ix.accounts[2] === CLOCK_SYSVAR ? 3 : 2;
    const newAuthority = account(ix, newAt, who, 'new authority');
    const custodian = ix.accounts[newAt + 1];
    return { kind: 'StakeAuthorize', checked: true, newAuthority, role: r, stakeAccount: account(ix, 0, who, 'stake'), currentAuthority: base, signerSlots: seedSlots(base, custodian, newAuthority), ...(seed !== null ? { seed: { base, address: derived(base, seed, owner) } } : {}) };
  }
  if (tag === 6 || tag === 12) {
    // SetLockup (6): Option<i64> unix timestamp, Option<u64> epoch, Option<Pubkey> custodian. SetLockupChecked (12): the
    // first two only; the new custodian is account 2 and must sign. Both collect every signer of the instruction
    // (process_set_lockup, process_set_lockup_checked), and Meta::set_lockup lets the withdrawer set a lockup and a new
    // custodian when none is in force, or the custodian while one is.
    const opt = (what: string): bigint | null => {
      const flag = c.u8(`${what} option`);
      if (flag === 0) return null;
      if (flag !== 1) throw new SolDecodeError('MALFORMED', `stake: ${what} option is ${flag}, not 0 or 1`);
      return c.u64(what);
    };
    const rawTime = opt('lockup unix timestamp');
    const unixTimestamp = rawTime === null ? null : BigInt.asIntN(64, rawTime);
    const epoch = opt('lockup epoch');
    let custodian: string | null;
    if (tag === 6) custodian = c.optionKey('lockup custodian');
    else custodian = ix.accounts[2] ?? null;
    const stakeAccount = account(ix, 0, who, 'stake');
    const signerSlots = ix.accounts.filter((a, i, all) => a !== custodian && all.indexOf(a) === i);
    return { kind: 'StakeSetLockup', checked: tag === 12, stakeAccount, unixTimestamp, epoch, custodian, currentAuthority: ix.accounts[1] ?? null, signerSlots };
  }
  if (tag === 4) {
    // Withdraw: stake, destination, then the withdraw authority at 2 (or at 4 after the Clock and stake history
    // sysvars), then an optional custodian. The program checks only those two slots (process_withdraw).
    const lamports = c.u64('lamports');
    const w = ix.accounts[2] === CLOCK_SYSVAR ? 4 : 2;
    return { kind: 'StakeWithdraw', stakeAccount: account(ix, 0, who, 'stake'), to: account(ix, 1, who, 'destination'), authority: account(ix, w, who, 'withdraw authority'), custodian: ix.accounts[w + 1] ?? null, lamports };
  }
  throw new SolDecodeError('UNKNOWN_INSTRUCTION', `${who} variant ${tag}`);
}

const anchor = (name: string): string => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8).toString('hex');

const SQUADS_DISCRIMINATORS = new Map<string, string>(
  ['multisig_add_member', 'multisig_remove_member', 'multisig_set_time_lock', 'multisig_change_threshold', 'multisig_set_config_authority', 'multisig_set_rent_collector', 'config_transaction_execute'].map((n) => [anchor(n), n]),
);
const SQUADS_PROPOSAL_DISCRIMINATORS = new Map<string, string>(['config_transaction_create', 'vault_transaction_create', 'proposal_create', 'proposal_approve'].map((n) => [anchor(n), n]));
const PERIODS = ['OneTime', 'Day', 'Week', 'Month'] as const;

function configAction(c: Cursor): SquadsAction {
  const variant = c.u8('config action');
  switch (variant) {
    case 0: {
      const member = c.key('new member');
      return { what: 'AddMember', member, permissions: c.u8('permissions') };
    }
    case 1:
      return { what: 'RemoveMember', member: c.key('old member') };
    case 2:
      return { what: 'ChangeThreshold', threshold: c.u16('threshold') };
    case 3:
      return { what: 'SetTimeLock', timeLock: c.u32('time lock') };
    case 4: {
      c.key('spending limit create key');
      const vaultIndex = c.u8('vault index');
      const mint = c.key('mint');
      const amount = c.u64('amount');
      const p = c.u8('period');
      const period = PERIODS[p];
      if (period === undefined) throw new SolDecodeError('MALFORMED', `squads-v4: period ${p} is not 0 to 3`);
      const members = c.list(c.u32('members length'), () => c.key('spending limit member'));
      const destinations = c.list(c.u32('destinations length'), () => c.key('spending limit destination'));
      return { what: 'AddSpendingLimit', vaultIndex, mint, amount, period, members, destinations };
    }
    case 5:
      return { what: 'RemoveSpendingLimit', spendingLimit: c.key('spending limit') };
    case 6:
      return { what: 'SetRentCollector', rentCollector: c.optionKey('rent collector') };
    default:
      throw new SolDecodeError('MALFORMED', `squads-v4: config action ${variant} is not 0 to 6`);
  }
}

/** A vault message (vault_transaction_create.rs): signer counts, keys, compiled instructions, lookups. */
function parseVaultMessage(bytes: Uint8Array) {
  const c = new Cursor(bytes, 'squads-v4 message');
  c.u8('signers');
  c.u8('writable signers');
  c.u8('writable non-signers');
  const keys = c.list(c.u8('keys length'), () => c.key('account key'));
  const compiled = c.list(c.u8('instructions length'), () => {
    const programIndex = c.u8('program index');
    const accountIndexes = c.list(c.u8('account indexes length'), () => c.u8('account index'));
    const data = c.take(c.u16('data length'), 'data');
    return { programIndex, accountIndexes, data };
  });
  const lookups = c.list(c.u8('lookups length'), () => {
    const table = c.key('lookup table');
    const writable = c.list(c.u8('writable length'), () => c.u8('writable index'));
    const readonly = c.list(c.u8('readonly length'), () => c.u8('readonly index'));
    return { table, writable, readonly };
  });
  // Bytes after the message are left, as the program leaves them: Squads v4 reads it with Borsh `deserialize` on a slice
  // (vault_transaction_create.rs and VaultTransaction::size, Squads-Protocol/v4 main, read 2026-12-18), which does not
  // refuse them. Refusing them here turned a proposal into a MALFORMED line, so SA-204 did not fire (grant bug hunt H4).
  return { keys, compiled, lookups };
}

/** A program index, like an account index, may point past the message's own keys into its loaded accounts. */
function vaultMessage(bytes: Uint8Array, tables?: ReadonlyMap<string, readonly string[]>): { instructions: RawInstruction[]; lookupAccounts: number } {
  const who = 'squads-v4 message';
  const { keys, compiled, lookups } = parseVaultMessage(bytes);
  const name = (table: string, kind: 'writable' | 'readonly', n: number): string => tables?.get(table)?.[n] ?? `lookup:${table}:${kind}:${n}`;
  const loaded = [...lookups.flatMap((l) => l.writable.map((n) => name(l.table, 'writable', n))), ...lookups.flatMap((l) => l.readonly.map((n) => name(l.table, 'readonly', n)))];
  const all = [...keys, ...loaded];
  const instructions = compiled.map((ci, i) => {
    const programId = all[ci.programIndex];
    if (programId === undefined) throw new SolDecodeError('MALFORMED', `${who}: instruction ${i} program index ${ci.programIndex} is past the ${all.length} account(s)`);
    const accounts = ci.accountIndexes.map((n) => {
      const k = all[n];
      if (k === undefined) throw new SolDecodeError('MALFORMED', `${who}: instruction ${i} account index ${n} is past the ${all.length} account(s)`);
      return k;
    });
    return { programId, accounts, data: ci.data };
  });
  return { instructions, lookupAccounts: loaded.filter((k) => k.startsWith('lookup:')).length };
}

function decodeSquadsProposal(ix: RawInstruction, name: string, tables?: ReadonlyMap<string, readonly string[]>): Decoded {
  const who = 'squads-v4';
  const c = new Cursor(ix.data.subarray(8), who);
  switch (name) {
    case 'config_transaction_create': {
      const actions = c.list(c.u32('actions length'), () => configAction(c));
      const memo = c.memo();
      return { kind: 'SquadsConfigProposal', multisig: account(ix, 0, who, 'multisig'), transaction: account(ix, 1, who, 'transaction'), creator: account(ix, 2, who, 'creator'), actions, memo };
    }
    case 'vault_transaction_create': {
      const vaultIndex = c.u8('vault index');
      c.u8('ephemeral signers');
      const message = c.take(c.u32('transaction message length'), 'transaction message');
      const memo = c.memo();
      const m = vaultMessage(message, tables);
      return { kind: 'SquadsVaultProposal', multisig: account(ix, 0, who, 'multisig'), transaction: account(ix, 1, who, 'transaction'), creator: account(ix, 2, who, 'creator'), vaultIndex, instructions: m.instructions, lookupAccounts: m.lookupAccounts, memo };
    }
    case 'proposal_create': {
      const transactionIndex = c.u64('transaction index');
      const draft = c.bool('draft');
      return { kind: 'SquadsProposalCreate', multisig: account(ix, 0, who, 'multisig'), proposal: account(ix, 1, who, 'proposal'), creator: account(ix, 2, who, 'creator'), transactionIndex, draft };
    }
    default: {
      const memo = c.memo();
      return { kind: 'SquadsProposalApprove', multisig: account(ix, 0, who, 'multisig'), member: account(ix, 1, who, 'member'), proposal: account(ix, 2, who, 'proposal'), memo };
    }
  }
}

function decodeSquads(ix: RawInstruction, options: DecodeOptions): Decoded {
  const who = 'squads-v4';
  if (ix.data.length < 8) throw new SolDecodeError('MALFORMED', `${who}: ${ix.data.length} byte(s) cannot hold the 8 byte discriminator`);
  const hex = hex8(ix.data);
  const proposal = options.squadsProposals === true ? SQUADS_PROPOSAL_DISCRIMINATORS.get(hex) : undefined;
  if (proposal !== undefined) return decodeSquadsProposal(ix, proposal, options.lookupTables);
  const name = SQUADS_DISCRIMINATORS.get(hex);
  if (name === undefined) throw new SolDecodeError('UNKNOWN_INSTRUCTION', `${who} discriminator not in the decoded set`);
  if (name === 'config_transaction_execute') {
    return { kind: 'SquadsConfigTransactionExecute', multisig: account(ix, 0, who, 'multisig'), member: account(ix, 1, who, 'member'), proposal: account(ix, 2, who, 'proposal'), transaction: account(ix, 3, who, 'transaction') };
  }
  const c = new Cursor(ix.data.subarray(8), who);
  let change: SquadsChange;
  switch (name) {
    case 'multisig_add_member': {
      const member = c.key('new member');
      change = { what: 'AddMember', member, permissions: c.u8('permissions') };
      break;
    }
    case 'multisig_remove_member':
      change = { what: 'RemoveMember', member: c.key('old member') };
      break;
    case 'multisig_set_time_lock':
      change = { what: 'SetTimeLock', timeLock: c.u32('time lock') };
      break;
    case 'multisig_change_threshold':
      change = { what: 'ChangeThreshold', threshold: c.u16('threshold') };
      break;
    case 'multisig_set_config_authority':
      change = { what: 'SetConfigAuthority', configAuthority: c.key('config authority') };
      break;
    default:
      change = { what: 'SetRentCollector', rentCollector: c.optionKey('rent collector') };
  }
  const memo = c.memo();
  return { kind: 'SquadsConfig', multisig: account(ix, 0, who, 'multisig'), configAuthority: account(ix, 1, who, 'config authority'), change, memo };
}

/** The fields of one instruction, or a SolDecodeError. */
export function decodeInstruction(ix: RawInstruction, options: DecodeOptions = {}): Decoded {
  switch (ix.programId) {
    case PROGRAMS.loaderV3:
      return decodeLoader(ix);
    case PROGRAMS.splToken:
      return decodeToken(ix, 'spl-token');
    case PROGRAMS.token2022:
      return decodeToken(ix, 'token-2022');
    case PROGRAMS.system:
      return decodeSystem(ix);
    case PROGRAMS.stake:
      return decodeStake(ix);
    case PROGRAMS.squadsV4:
      return decodeSquads(ix, options);
    default:
      throw new SolDecodeError('UNKNOWN_PROGRAM', ix.programId);
  }
}
