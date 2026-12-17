// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Encode } from './base58';
import { SolDecodeError, type RawInstruction } from './decode';
import type { SolTransaction } from './tx';

/**
 * CCTP BURNS ON SOLANA. Pure: bytes in, typed fields out.
 *
 * Program ids, from Circle's pages developers.circle.com/cctp/v1/solana-programs and
 * developers.circle.com/cctp/references/solana-programs:
 *   TokenMessengerMinter V1  CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3
 *   TokenMessengerMinterV2   CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe
 *
 * V2 layout: circlefin/solana-cctp-contracts @ ec16e95d28ee47f7832df4203ae07b5981d146fc
 *   (programs/v2/token-messenger-minter-v2: deposit_for_burn.rs, deposit_for_burn_with_hook.rs).
 *   After the 8 byte Anchor discriminator: amount u64, destination_domain u32, mint_recipient Pubkey,
 *   destination_caller Pubkey, max_fee u64, min_finality_threshold u32. Account 0 is the owner, 3 the burned token
 *   account, 10 the mint. With hook: a u32 length and non-empty hook bytes follow.
 * V1 layout (Circle's V1 page): amount u64, destination_domain u32, mint_recipient Pubkey after the discriminator.
 *   Account 0 is read as the burner.
 *
 * The destination is read from the BURN itself, on Solana. Whether and when the funds arrived on the destination chain
 * is NOT read here.
 */

export const TMM_V1 = 'CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3';
export const TMM_V2 = 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe';
/** Circle: Solana is CCTP domain 5. */
export const SOLANA_DOMAIN = 5;
/** Circle: a V2 burn whose minFinalityThreshold is at most 1000 asks for the faster finality level. */
export const FAST_FINALITY_MAX = 1000;

/**
 * CCTP domain numbers named in Circle's docs ("Supported blockchains and domains", developers.circle.com, read
 * 2026-12-17; 4 Noble is on its CCTP V1 (Legacy) only list). Any other prints as its number.
 */
export const CCTP_DOMAINS: Readonly<Record<number, string>> = {
  0: 'Ethereum',
  1: 'Avalanche',
  2: 'OP Mainnet',
  3: 'Arbitrum',
  4: 'Noble',
  5: 'Solana',
  6: 'Base',
  7: 'Polygon PoS',
  8: 'Sui',
  9: 'Aptos',
  10: 'Unichain',
  11: 'Linea',
  12: 'Codex',
  13: 'Sonic',
  14: 'World Chain',
  15: 'Monad',
  16: 'Sei',
  17: 'BNB Smart Chain',
  18: 'XDC',
  19: 'HyperEVM',
  21: 'Ink',
  22: 'Plume',
  25: 'Starknet',
  26: 'Arc',
  27: 'Stellar',
  28: 'EDGE',
  29: 'Injective',
  30: 'Morph',
  31: 'Pharos',
  32: 'Cronos',
  33: 'Plasma',
  37: 'X Layer',
};
export const domainName = (d: number): string => CCTP_DOMAINS[d] ?? `CCTP domain ${d}`;

const disc = (preimage: string): Uint8Array => new Uint8Array(createHash('sha256').update(preimage).digest().subarray(0, 8));
export const DEPOSIT_FOR_BURN_DISC = disc('global:deposit_for_burn');
export const DEPOSIT_FOR_BURN_WITH_HOOK_DISC = disc('global:deposit_for_burn_with_hook');

const V2_END = 8 + 8 + 4 + 32 + 32 + 8 + 4;
const V2_MIN_ACCOUNTS = 18;
const V1_END = 8 + 8 + 4 + 32;

export interface Burn {
  readonly version: 'v1' | 'v2';
  readonly withHook: boolean;
  readonly burner: string;
  readonly mint: string | null;
  readonly amount: bigint;
  readonly domain: number;
  /** A 0x address (lowercase) when the 32 bytes are a left-padded 20 byte address, else the base58 key. */
  readonly recipient: string;
  /** V2 only; null for V1. */
  readonly minFinality: number | null;
  readonly anyoneMayRelay: boolean | null;
}

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) if (data[i] !== prefix[i]) return false;
  return true;
}

/** 32 bytes with 12 leading zeros as a lowercase 0x address, else null. */
export function evmAddressOf(bytes32: Uint8Array): string | null {
  if (bytes32.length !== 32) return null;
  for (let i = 0; i < 12; i += 1) if (bytes32[i] !== 0) return null;
  return `0x${Buffer.from(bytes32.subarray(12)).toString('hex')}`;
}

const recipientOf = (b: Uint8Array): string => evmAddressOf(b) ?? base58Encode(b);

/**
 * One instruction as a burn, or null when it is not a CCTP deposit_for_burn. A burn instruction too short to read
 * throws SolDecodeError MALFORMED.
 */
export function decodeBurn(ix: RawInstruction): Burn | null {
  const { data, accounts } = ix;
  if (ix.programId === TMM_V2) {
    const withHook = startsWith(data, DEPOSIT_FOR_BURN_WITH_HOOK_DISC);
    if (!withHook && !startsWith(data, DEPOSIT_FOR_BURN_DISC)) return null;
    if (accounts.length < V2_MIN_ACCOUNTS) throw new SolDecodeError('MALFORMED', `v2 deposit_for_burn needs ${V2_MIN_ACCOUNTS} accounts, got ${accounts.length}`);
    if (data.length < V2_END) throw new SolDecodeError('MALFORMED', `v2 deposit_for_burn needs ${V2_END} bytes, got ${data.length}`);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (withHook) {
      if (data.length < V2_END + 4) throw new SolDecodeError('MALFORMED', 'v2 deposit_for_burn_with_hook has no hook length');
      const hookLen = view.getUint32(V2_END, true);
      if (hookLen === 0 || V2_END + 4 + hookLen > data.length) throw new SolDecodeError('MALFORMED', `v2 deposit_for_burn_with_hook hook length ${hookLen} does not fit`);
    }
    const caller = data.subarray(52, 84);
    return {
      version: 'v2',
      withHook,
      burner: accounts[0]!,
      mint: accounts[10]!,
      amount: view.getBigUint64(8, true),
      domain: view.getUint32(16, true),
      recipient: recipientOf(data.subarray(20, 52)),
      minFinality: view.getUint32(92, true),
      anyoneMayRelay: caller.every((b) => b === 0),
    };
  }
  if (ix.programId === TMM_V1) {
    if (!startsWith(data, DEPOSIT_FOR_BURN_DISC)) return null;
    if (data.length < V1_END || accounts.length < 1) throw new SolDecodeError('MALFORMED', `v1 deposit_for_burn too short (${data.length} bytes, ${accounts.length} accounts)`);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { version: 'v1', withHook: false, burner: accounts[0]!, mint: null, amount: view.getBigUint64(8, true), domain: view.getUint32(16, true), recipient: recipientOf(data.subarray(20, 52)), minFinality: null, anyoneMayRelay: null };
  }
  return null;
}

/** Every burn in a successful transaction, top level and inner; a burn that does not read is returned in `bad`. */
export function burnsIn(tx: SolTransaction): { burns: Burn[]; bad: string[] } {
  const burns: Burn[] = [];
  const bad: string[] = [];
  if (!tx.success) return { burns, bad };
  for (const ix of tx.instructions) {
    try {
      const b = decodeBurn(ix);
      if (b) burns.push(b);
    } catch (e) {
      if (!(e instanceof SolDecodeError)) throw e;
      bad.push(e.detail);
    }
  }
  return { burns, bad };
}

/** USDC base units (6 decimals) as a plain decimal string. */
export function usdc(units: bigint): string {
  const whole = units / 1000000n;
  const frac = (units % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac === '' ? whole.toString() : `${whole}.${frac}`;
}

/**
 * One BURN line. `finality-asked` is what the V2 burn REQUESTED (fast or full), n/a for V1. It is not how the transfer
 * settled: Circle can settle a burn that asked for fast at full finality, and only its attestation says which.
 */
export function burnLine(utc: string, sig: string, b: Burn): string {
  const asked = b.minFinality === null ? 'n/a' : b.minFinality <= FAST_FINALITY_MAX ? 'fast' : 'full';
  return `BURN ${utc} ${b.version} sig=${sig} burner=${b.burner} amount=${usdc(b.amount)} domain=${b.domain} (${domainName(b.domain)}) recipient=${b.recipient} finality-asked=${asked}`;
}
