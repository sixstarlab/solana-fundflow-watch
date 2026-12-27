// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// Made-up account bytes in the real layouts. Every address here is made up (see helpers.key) unless it is a program id.
import { createHash } from 'node:crypto';
import { GOVERNANCE_AUTHORITIES, GOVERNANCE_CONTROLLERS } from '../../src/commands/program';
import { findProgramAddress, isOnCurve } from '../../src/curve';
import { disc, i64, key, keyBytes, u16, u32, u64 } from '../helpers';

export const SQUADS_V4 = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
export const SQUADS_V3 = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';
export const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const GOV = 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw';
export const ZERO = '11111111111111111111111111111111';

/** A Squads v4 Multisig account. `members` are [address, permissions]; 7 = initiate + vote + execute. */
export function squadsV4Multisig(o: { threshold: number; timeLock: number; configAuthority?: string; members: readonly (readonly [string, number])[] }): Buffer {
  return Buffer.concat([
    disc('account:Multisig'),
    keyBytes(key('create-key')),
    keyBytes(o.configAuthority ?? ZERO),
    u16(o.threshold),
    u32(o.timeLock),
    u64(9),
    u64(0),
    Buffer.from([0]),
    Buffer.from([255]),
    u32(o.members.length),
    ...o.members.map(([k, p]) => Buffer.concat([keyBytes(k), Buffer.from([p])])),
  ]);
}

/** A Squads v3 Ms account. */
export function squadsV3Ms(threshold: number, members: readonly string[]): Buffer {
  const d = createHash('sha256').update('account:Ms').digest().subarray(0, 8);
  return Buffer.concat([d, u16(threshold), u16(1), u32(3), u32(0), Buffer.from([254]), keyBytes(key('v3-create')), Buffer.from([0]), u32(members.length), ...members.map(keyBytes)]);
}

/** loader-v3 Program and ProgramData accounts. */
export const programAccount = (programData: string): Buffer => Buffer.concat([u32(2), keyBytes(programData)]);
export const programDataAccount = (authority: string | null): Buffer => Buffer.concat([u32(3), u64(123), authority === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), keyBytes(authority)])]);

/**
 * What `check program` reads about a listed governance program: its programdata, with the upgrade authority the list pins it
 * to unless another (or none, null) is given, and the governance account behind that pin, with a wait of `programWait`
 * seconds (a week, longer than any DAO in these tests, unless a test says otherwise). Spread it into a test's accounts.
 */
export const governanceProgram = (program: string, authority: string | null = GOVERNANCE_AUTHORITIES.get(program) ?? null, programWait = 604800): Record<string, readonly [string, Buffer]> => {
  const pin = GOVERNANCE_AUTHORITIES.get(program);
  const by = GOVERNANCE_CONTROLLERS.get(program) ?? { governance: pin!, program };
  const data = (p: string): string => findProgramAddress([keyBytes(p)], LOADER).address;
  return {
    [data(by.program)]: [LOADER, programDataAccount(pin ?? null)],
    [data(program)]: [LOADER, programDataAccount(authority)],
    ...(pin === undefined ? {} : { [by.governance]: [by.program, governanceAccount(programWait, 259200)] as const }),
  };
};

/** An SPL Governance GovernanceV2 account (type 18) with a vote threshold tag 0, hold-up and voting times. */
export const governanceAccount = (holdUp: number, voting: number): Buffer => Buffer.concat([Buffer.from([18]), keyBytes(key('realm')), keyBytes(key('gov-seed')), u32(0), Buffer.from([0, 60]), u64(1), u32(holdUp), u32(voting), Buffer.alloc(16)]);

export const v4Vault = (multisig: string, index: number): string => findProgramAddress([Buffer.from('multisig'), keyBytes(multisig), Buffer.from('vault'), Uint8Array.of(index)], SQUADS_V4).address;
export const nativeTreasury = (governance: string, program: string): string => findProgramAddress([Buffer.from('native-treasury'), keyBytes(governance)], program).address;
export const v3Authority = (multisig: string, index: number): string => findProgramAddress([Buffer.from('squad'), keyBytes(multisig), u32(index), Buffer.from('authority')], SQUADS_V3).address;

/** A made-up address OFF the curve, as a real multisig or treasury address is. */
export const offKey = (label: string): string => findProgramAddress([Buffer.from(label)], SQUADS_V4).address;

/** `n` made-up keys that a person could hold (on the curve). About half of all hashes are not, and those are program addresses. */
export const memberKeys = (label: string, n: number): string[] => {
  const out: string[] = [];
  for (let i = 0; out.length < n; i += 1) if (isOnCurve(key(`${label}-${i}`)) === true) out.push(key(`${label}-${i}`));
  return out;
};

export { i64 };
