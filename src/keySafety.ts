// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { isOnCurve } from './curve';

/**
 * WHO CAN TAKE CONTROL, as a grade. Pure: a control path in, data codes out.
 *
 * Every Solana address is an ed25519 public key (on the curve, someone can hold its private key) or a program derived
 * address (off the curve, no key exists; only its program can sign for it). A program derived address is NEVER graded
 * as a key.
 *
 * Grades:
 *   immutable             no upgrade authority; nobody can change the program
 *   one_key_no_window     one key can take control at once
 *   one_key               one key can take control, after a waiting window
 *   few_keys_no_window    2 or 3 keys can take control at once
 *   few_keys_with_window  2 or 3 keys, after a waiting window
 *   council_no_window     4 or more keys, at once
 *   council_with_window   4 or more keys, after a waiting window
 *   dao_pda               a DAO treasury proven by its seeds on an allow-listed governance program; acts after a vote
 *   pda_other             a program derived address this tool could not prove
 *   unknown               not an address, or a state that did not read (never read as safe)
 *
 * UNPROVEN: a multisig's grade comes from its threshold, but its config authority can change the threshold and the
 * members. When that authority is a program derived address nobody proved, or did not read, the threshold is only an
 * upper bound on the cost of a takeover, so `unproven` is true. It is never dropped.
 *
 * THE ZERO KEY: 11111111111111111111111111111111 (the system program id) is the all-zero point, which IS on the curve.
 * Nobody holds a key for it, and Squads writes it to mean "no config authority". It is read as no authority, never as
 * one key.
 */

export const ZERO_KEY = '11111111111111111111111111111111';

export type ControlPath =
  | { readonly kind: 'immutable' }
  | { readonly kind: 'one_key'; readonly address: string }
  | { readonly kind: 'multisig'; readonly threshold: number; readonly voters: number; readonly timeLockSeconds: number; readonly configAuthority?: ControlPath | null }
  | { readonly kind: 'dao_pda'; readonly address: string; readonly holdUpSeconds?: number | null; readonly votingSeconds?: number | null }
  | { readonly kind: 'pda_other'; readonly address: string }
  | { readonly kind: 'unknown' };

export type Grade =
  | 'immutable'
  | 'one_key_no_window'
  | 'one_key'
  | 'few_keys_no_window'
  | 'few_keys_with_window'
  | 'council_no_window'
  | 'council_with_window'
  | 'dao_pda'
  | 'pda_other'
  | 'unknown';

export interface GradeResult {
  readonly keysToTake: number | null;
  readonly windowSeconds: number | null;
  readonly grade: Grade;
  readonly unproven: boolean;
}

/** The cut between few keys (2 to 3) and a council (4 or more). */
export const FEW_KEYS_MAX = 3;

/** An authority address as a path: no authority, one key, a proven DAO treasury, or an unproven derived address. */
export function classifyAuthorityAddress(address: string | null, opts?: { readonly daoProven?: boolean; readonly holdUpSeconds?: number | null }): ControlPath {
  if (address === null || address === ZERO_KEY) return { kind: 'immutable' };
  const onCurve = isOnCurve(address);
  if (onCurve === undefined) return { kind: 'unknown' };
  if (onCurve) return { kind: 'one_key', address };
  if (opts?.daoProven) return { kind: 'dao_pda', address, ...(opts.holdUpSeconds !== undefined ? { holdUpSeconds: opts.holdUpSeconds } : {}) };
  return { kind: 'pda_other', address };
}

function gradeForKeys(keys: number, windowSeconds: number): Grade {
  const hasWindow = windowSeconds > 0;
  if (keys <= 1) return hasWindow ? 'one_key' : 'one_key_no_window';
  if (keys <= FEW_KEYS_MAX) return hasWindow ? 'few_keys_with_window' : 'few_keys_no_window';
  return hasWindow ? 'council_with_window' : 'council_no_window';
}

const none = (grade: Grade, unproven = false): GradeResult => ({ keysToTake: null, windowSeconds: null, grade, unproven });

function evalPath(path: ControlPath, depth: number): GradeResult {
  if (depth > 8) return none('unknown', true);
  switch (path.kind) {
    case 'immutable':
      return none('immutable');
    case 'one_key': {
      if (path.address === ZERO_KEY) return none('immutable');
      const onCurve = isOnCurve(path.address);
      if (onCurve === undefined) return none('unknown');
      if (!onCurve) return none('pda_other');
      return { keysToTake: 1, windowSeconds: 0, grade: 'one_key_no_window', unproven: false };
    }
    case 'dao_pda': {
      const w = typeof path.holdUpSeconds === 'number' && Number.isFinite(path.holdUpSeconds) && path.holdUpSeconds >= 0 ? path.holdUpSeconds : null;
      return { keysToTake: null, windowSeconds: w, grade: 'dao_pda', unproven: false };
    }
    case 'pda_other':
      return none('pda_other');
    case 'unknown':
      return none('unknown');
    case 'multisig': {
      if (!Number.isInteger(path.threshold) || path.threshold < 1 || !Number.isInteger(path.voters) || path.voters < 1) return none('unknown');
      const win = typeof path.timeLockSeconds === 'number' && Number.isFinite(path.timeLockSeconds) && path.timeLockSeconds >= 0 ? path.timeLockSeconds : 0;
      let keys = Math.min(path.threshold, path.voters);
      let windowSeconds = win;
      let unproven = false;
      if (path.configAuthority && path.configAuthority.kind !== 'immutable') {
        const sub = evalPath(path.configAuthority, depth + 1);
        if (sub.grade === 'pda_other' || sub.grade === 'unknown' || sub.unproven) unproven = true;
        if (sub.keysToTake !== null && (sub.keysToTake < keys || (sub.keysToTake === keys && (sub.windowSeconds ?? 0) < windowSeconds))) {
          keys = sub.keysToTake;
          windowSeconds = sub.windowSeconds ?? 0;
        }
      }
      return { keysToTake: keys, windowSeconds, grade: gradeForKeys(keys, windowSeconds), unproven };
    }
  }
}

export function gradeOf(path: ControlPath): GradeResult {
  return evalPath(path, 0);
}

const WEAK_GRADES: ReadonlySet<Grade> = new Set(['one_key_no_window', 'one_key', 'few_keys_no_window', 'pda_other', 'unknown']);

/**
 * True when control is weak (one key, few keys with no wait, unproven controller, or unknown). `waitFloor` (seconds,
 * `--wait-floor`, default 0): few keys with a wait under it are weak too, as few keys with no wait are. The grade and its
 * reason are unchanged, so the line still names the real wait.
 */
export function isWeakControl(g: GradeResult, waitFloor = 0): boolean {
  if (g.unproven || WEAK_GRADES.has(g.grade)) return true;
  return g.grade === 'few_keys_with_window' && waitFloor > 0 && (g.windowSeconds ?? 0) < waitFloor;
}
