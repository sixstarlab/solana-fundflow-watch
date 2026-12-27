// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Encode } from './base58';
import { PROGRAMS } from './decode';
import { ZERO_KEY } from './keySafety';

/**
 * WHO HAS POWER OVER A TOKEN, as the mint account names them. Pure: bytes in, typed fields out.
 *
 *   SPL Token     solana-program/token interface/src/state.rs: Mint (82 bytes) and Multisig (355 bytes)
 *   Token-2022    solana-program/token-2022 interface/src/extension: after byte 165 an account type (1 is a mint), then
 *                 entries of u16 type, u16 length, value. The offsets below are where each value keeps a key.
 * An extension this file does not know is named by its number and `unknownExtensions` is true, because it can hold a key.
 */

export type MintRole =
  | 'mint'
  | 'freeze'
  | 'permanent-delegate'
  | 'pause'
  | 'transfer-hook'
  | 'transfer-hook-program'
  | 'transfer-fee'
  | 'withheld-fees'
  | 'close-mint'
  | 'interest-rate'
  | 'scaled-amount'
  | 'permissioned-burn'
  | 'confidential-transfer'
  | 'confidential-transfer-fee'
  | 'metadata'
  | 'metadata-pointer'
  | 'group'
  | 'group-pointer'
  | 'group-member-pointer';

/** What each role lets its holder do. */
export const ROLE_WORDS: Readonly<Record<MintRole, string>> = {
  mint: 'Can make more tokens',
  freeze: "Can freeze any holder's tokens",
  'permanent-delegate': 'Can move or burn tokens from any holder',
  pause: 'Can pause all transfers',
  'transfer-hook': 'Can change the program that runs on every transfer',
  'transfer-hook-program': 'The program that runs on every transfer',
  'transfer-fee': 'Can change the transfer fee',
  'withheld-fees': 'Can collect fees held back from transfers',
  'close-mint': 'Can close the token',
  'interest-rate': 'Can change the interest rate',
  'scaled-amount': 'Can change how balances are shown',
  'permissioned-burn': 'Has a say over burning',
  'confidential-transfer': 'Can change private transfer settings',
  'confidential-transfer-fee': 'Can change private transfer fee settings',
  metadata: "Can change the token's name, symbol and details",
  'metadata-pointer': "Can change where the token's name and details are read from",
  group: "Can change the token's group record",
  'group-pointer': "Can change the token's group record",
  'group-member-pointer': "Can change the token's group record",
};

/** Extensions of a mint that hold keys: number, name, and each key's place in the value. */
const WITH_KEYS: Readonly<Record<number, { readonly name: string; readonly keys: readonly (readonly [MintRole, number])[] }>> = {
  1: { name: 'transfer-fee-config', keys: [['transfer-fee', 0], ['withheld-fees', 32]] },
  3: { name: 'mint-close-authority', keys: [['close-mint', 0]] },
  4: { name: 'confidential-transfer-mint', keys: [['confidential-transfer', 0]] },
  10: { name: 'interest-bearing-config', keys: [['interest-rate', 0]] },
  12: { name: 'permanent-delegate', keys: [['permanent-delegate', 0]] },
  14: { name: 'transfer-hook', keys: [['transfer-hook', 0], ['transfer-hook-program', 32]] },
  16: { name: 'confidential-transfer-fee-config', keys: [['confidential-transfer-fee', 0]] },
  18: { name: 'metadata-pointer', keys: [['metadata-pointer', 0]] },
  19: { name: 'token-metadata', keys: [['metadata', 0]] },
  20: { name: 'group-pointer', keys: [['group-pointer', 0]] },
  21: { name: 'token-group', keys: [['group', 0]] },
  22: { name: 'group-member-pointer', keys: [['group-member-pointer', 0]] },
  25: { name: 'scaled-ui-amount', keys: [['scaled-amount', 0]] },
  26: { name: 'pausable', keys: [['pause', 0]] },
  28: { name: 'permissioned-burn', keys: [['permissioned-burn', 0]] },
};
/** Extensions of a mint that hold no key that can act. */
const WITHOUT_KEYS: Readonly<Record<number, string>> = { 6: 'default-account-state', 9: 'non-transferable', 23: 'token-group-member', 24: 'confidential-mint-burn' };

export interface Mint {
  readonly program: 'token' | 'token-2022';
  readonly supply: bigint;
  readonly decimals: number;
  readonly authorities: readonly { readonly role: MintRole; readonly address: string }[];
  readonly extensions: readonly string[];
  readonly unknownExtensions: boolean;
}

const programOf = (owner: string): Mint['program'] | null => (owner === PROGRAMS.splToken ? 'token' : owner === PROGRAMS.token2022 ? 'token-2022' : null);
const zero = (b: Uint8Array): boolean => b.every((x) => x === 0);
const keyAt = (b: Buffer, at: number): string => base58Encode(Uint8Array.from(b.subarray(at, at + 32)));
/** COption<Pubkey>: u32 tag then 32 bytes. Undefined for a tag the program never writes. */
const optionAt = (b: Buffer, at: number): string | null | undefined => (b.readUInt32LE(at) === 0 ? null : b.readUInt32LE(at) === 1 ? keyAt(b, at + 4) : undefined);

const MINT_BYTES = 82;
const TYPE_AT = 165;

export function parseMint(owner: string, bytes: Uint8Array): Mint | null {
  const program = programOf(owner);
  const b = Buffer.from(bytes);
  if (program === null || (b.length !== MINT_BYTES && (program === 'token' || b.length <= TYPE_AT))) return null;
  const mint = optionAt(b, 0);
  const freeze = optionAt(b, 46);
  if (mint === undefined || freeze === undefined || b[45] !== 1) return null;
  const authorities: { role: MintRole; address: string }[] = [];
  if (mint !== null) authorities.push({ role: 'mint', address: mint });
  if (freeze !== null) authorities.push({ role: 'freeze', address: freeze });
  const extensions: string[] = [];
  let unknownExtensions = false;
  if (b.length > MINT_BYTES) {
    if (!zero(b.subarray(MINT_BYTES, TYPE_AT)) || b[TYPE_AT] !== 1) return null;
    let at = TYPE_AT + 1;
    while (b.length - at >= 4) {
      const type = b.readUInt16LE(at);
      // Type 0 is the unused room at the end. Anything after it would be a key nobody was told about.
      if (type === 0) break;
      const length = b.readUInt16LE(at + 2);
      const value = b.subarray(at + 4, at + 4 + length);
      if (value.length !== length) return null;
      at += 4 + length;
      const known = WITH_KEYS[type];
      if (known !== undefined) {
        extensions.push(known.name);
        for (const [role, off] of known.keys) {
          if (length < off + 32) return null;
          // Here an all-zero key means nobody (OptionalNonZeroPubkey).
          if (!zero(value.subarray(off, off + 32))) authorities.push({ role, address: keyAt(value, off) });
        }
      } else if (WITHOUT_KEYS[type] !== undefined) extensions.push(WITHOUT_KEYS[type]!);
      else {
        extensions.push(`unknown-${type}`);
        unknownExtensions = true;
      }
    }
    if (!zero(b.subarray(at))) return null;
  }
  return { program, supply: b.readBigUInt64LE(36), decimals: b[44]!, authorities, extensions, unknownExtensions };
}

const MULTISIG_BYTES = 355;
const MULTISIG_MAX = 11;

/**
 * Whether the token program of a mint reads this account as a multisig and asks for its signers, not for the address itself
 * (`validate_owner`): exactly 355 bytes, owned by the program that runs the mint. Token-2022 takes one of the original
 * program too.
 */
export const isTokenMultisigFor = (mintProgram: string, owner: string, bytes: Uint8Array): boolean =>
  bytes.length === MULTISIG_BYTES && (owner === mintProgram || (mintProgram === PROGRAMS.token2022 && owner === PROGRAMS.splToken));

/** A token program's own multisig: u8 m, u8 n, u8 initialized, then 11 key places. It has no waiting time and its keys never change. */
export function parseTokenMultisig(owner: string, bytes: Uint8Array): { readonly m: number; readonly signers: readonly string[] } | null {
  const b = Buffer.from(bytes);
  if (programOf(owner) === null || b.length !== MULTISIG_BYTES || b[2] !== 1) return null;
  const m = b[0]!;
  const n = b[1]!;
  if (m < 1 || n > MULTISIG_MAX || m > n) return null;
  return { m, signers: Array.from({ length: n }, (_, i) => keyAt(b, 3 + i * 32)) };
}

/**
 * The fewest different keys that fill m places. The program counts a signature once for every place its key sits in, so a key
 * listed twice counts twice (process_token `validate_owner`). Null when the keys that `isKey` accepts cannot fill them.
 */
export function fewestKeys(ms: { readonly m: number; readonly signers: readonly string[] }, isKey: (a: string) => boolean): number | null {
  const places = new Map<string, number>();
  for (const s of ms.signers) if (s !== ZERO_KEY && isKey(s)) places.set(s, (places.get(s) ?? 0) + 1);
  let filled = 0;
  let keys = 0;
  for (const n of [...places.values()].sort((a, b) => b - a)) {
    if (filled >= ms.m) break;
    filled += n;
    keys += 1;
  }
  return filled >= ms.m ? keys : null;
}
