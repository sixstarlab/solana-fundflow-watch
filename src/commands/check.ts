// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { isOnCurve } from '../curve';
import { type SquadsMultisigConfig, squadsMultisigConfig } from '../decode';
import { countProgramVoters, gradeOf, isWeakControl } from '../keySafety';
import { type Rpc, accountBytes } from '../rpc';
import { weakCouncilReasons } from '../rules';
import { parseMultisig } from './drift';
import { SQUADS_V3_PROGRAM, parseSquadsV3Ms, readControl } from './program';

/**
 * A v4 config authority that is a program address is followed the way `check program` follows it (readControl): to another
 * Squads multisig, a DAO, or nothing it can prove. It is weak when check program would call that path weak or unproven.
 */
async function programAddressAuthorityWeak(rpc: Rpc, multisig: string, waitFloor: number): Promise<boolean> {
  const r = await readControl(rpc, multisig);
  const cfg = r && r.root.kind === 'multisig' ? r.root.configAuthority ?? null : null;
  return cfg === null ? true : isWeakControl(gradeOf(cfg), waitFloor);
}

/** A Squads v3 multisig as settings: every member votes, there is no time lock and no config authority. */
function squadsV3Config(owner: unknown, bytes: Uint8Array): SquadsMultisigConfig | null {
  if (owner !== SQUADS_V3_PROGRAM) return null;
  const v3 = parseSquadsV3Ms(bytes);
  return v3 ? { threshold: v3.threshold, voters: v3.members.length, members: v3.members.length, timeLock: 0, configAuthority: null } : null;
}

/** How many voters of a v4 or v3 multisig are program addresses (keySafety.ts `countProgramVoters`). */
function programVotersOf(bytes: Buffer, v3: boolean): number {
  if (v3) return countProgramVoters(parseSquadsV3Ms(bytes)?.members ?? []);
  const ms = parseMultisig(bytes);
  return ms === null ? 0 : countProgramVoters(ms.members.filter((_, i) => ms.votes[i] === true));
}

export type Weakness = 'few' | 'authority' | 'program-voters';

export interface MultisigRead {
  readonly config: SquadsMultisigConfig;
  readonly v3: boolean;
  readonly weak: readonly Weakness[];
}

/** One multisig account's settings and why they are weak, [] when they are not; null when the account is not a Squads multisig. */
export async function readMultisig(rpc: Rpc, address: string, acct: { readonly owner: string; readonly bytes: Uint8Array }, waitFloor: number): Promise<MultisigRead | null> {
  const bytes = Buffer.from(acct.bytes);
  const v4 = squadsMultisigConfig(acct.owner, Uint8Array.from(bytes));
  const c = v4 ?? squadsV3Config(acct.owner, Uint8Array.from(bytes));
  if (c === null) return null;
  const weak: Weakness[] = weakCouncilReasons(c, waitFloor);
  // One rule with `check program` (AG CC439, 2026-12-20): the settings are also weak when check program would grade
  // them weak, so one key behind a time lock, two or three keys with no wait (or a wait under the floor), and a council
  // where fewer than half of the voters can act are flagged by both commands. The weak council rule alone missed the first two.
  if (!weak.includes('few') && isWeakControl(gradeOf({ kind: 'multisig', threshold: c.threshold, voters: c.voters, timeLockSeconds: c.timeLock, configAuthority: null }), waitFloor)) weak.unshift('few');
  if (v4 && c.configAuthority !== null && isOnCurve(c.configAuthority) === false && (await programAddressAuthorityWeak(rpc, address, waitFloor))) weak.push('authority');
  // A voter that is a program address is not a separate key, so the count is not proven, as `check program` says (S4-1).
  if (programVotersOf(bytes, v4 === null) > 0) weak.push('program-voters');
  return { config: c, v3: v4 === null, weak };
}

/** The settings of one multisig as both commands print them. */
export const multisigLine = (address: string, m: MultisigRead): string =>
  `MULTISIG ${address} threshold=${m.config.threshold} voters=${m.config.voters} members=${m.config.members} time-lock=${m.config.timeLock}s config-authority=${m.config.configAuthority ?? 'none'} weak=${m.weak.length > 0 ? m.weak.join(',') : 'no'}${m.v3 ? ' squads=v3' : ''}`;

/**
 * `check multisig <address...>`: each Squads multisig's settings as they are NOW (v4, or v3 marked `squads=v3`), judged by the weak council rule
 * (rules.ts `weakCouncilReasons`) and by the grade `check program` gives the same settings (keySafety.ts `isWeakControl`). Result: 0 when every multisig read and none is weak, 1 when one is weak, 2 when one
 * could not be read (a read failure is never reported as healthy).
 */
export async function checkMultisigs(addresses: readonly string[], io: { rpc: Rpc; say: (l: string) => void; waitFloor?: number }): Promise<0 | 1 | 2> {
  let weak = 0;
  let unread = 0;
  for (const a of addresses) {
    try {
      const acct = await accountBytes(io.rpc, a);
      const m = acct ? await readMultisig(io.rpc, a, acct, io.waitFloor ?? 0) : null;
      if (m === null) {
        unread += 1;
        io.say(`MULTISIG ${a} NOT-READ (${acct ? `owner ${acct.owner}, not a Squads v4 or v3 multisig` : 'no account'})`);
        continue;
      }
      if (m.weak.length > 0) weak += 1;
      io.say(multisigLine(a, m));
    } catch (e) {
      unread += 1;
      io.say(`MULTISIG ${a} NOT-READ (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  io.say(`CHECK multisig: ${addresses.length} asked, ${addresses.length - unread} read, ${weak} weak, ${unread} not read`);
  return unread > 0 ? 2 : weak > 0 ? 1 : 0;
}
