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
  /** `programVoters`: how many of the voters are program addresses, not keys (countProgramVoters). */
  | { readonly kind: 'multisig'; readonly threshold: number; readonly voters: number; readonly timeLockSeconds: number; readonly configAuthority?: ControlPath | null; readonly programVoters?: number }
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
  /**
   * Every way through the path that keys can take control (a multisig, and each config authority under it): keys and wait.
   * The grade above is the WEAKEST of them (see evalPath); `isWeakControl` asks about every one (the grant thread's break
   * pass on --wait-floor, x1, x2, y1, y2, 2026-12-17). Absent on a result with no keys.
   */
  readonly paths?: readonly { readonly keys: number; readonly windowSeconds: number; readonly voters?: number }[];
  /**
   * The hold-up (seconds, null when it did not read) of every DAO met as a config authority under a multisig on this path.
   * A DAO has no keys to count, so it is not in `paths`; `isWeakControl` judges each one as `check multisig` does (AG CC440
   * A10, A11, 2026-12-20: a council whose config authority was a DAO with no hold-up passed `check program`).
   */
  readonly daoHoldUps?: readonly (number | null)[];
  /** How many voters of the multisig itself are program addresses. Present only when there is one, and then `unproven` is true. */
  readonly programVoters?: number;
  /** Set with `programVoters`: whether a config authority is ALSO unproven, so the reason can say which of the two it is. */
  readonly settingsUnproven?: boolean;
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

/**
 * How many of these voters are not plain keys. Only a program can sign for an address off the curve, and one program (or one
 * key behind it) can hold several such seats, so each seat is not a separate key: a 4 of 6 with four of them can be one key.
 * Who controls such a seat is not read, so the key count of the multisig is not proven (break pass round 4, S4-1, 2026-12-23).
 */
export function countProgramVoters(voters: readonly string[]): number {
  return voters.filter((v) => isOnCurve(v) !== true).length;
}

function gradeForKeys(keys: number, windowSeconds: number): Grade {
  const hasWindow = windowSeconds > 0;
  if (keys <= 1) return hasWindow ? 'one_key' : 'one_key_no_window';
  if (keys <= FEW_KEYS_MAX) return hasWindow ? 'few_keys_with_window' : 'few_keys_no_window';
  return hasWindow ? 'council_with_window' : 'council_no_window';
}

const none = (grade: Grade, unproven = false): GradeResult => ({ keysToTake: null, windowSeconds: null, grade, unproven });

/**
 * How weak one way through is, lowest first: one key at once, one key after a wait, few keys at once, few keys after a wait,
 * a council at once, a council after a wait. Before the break pass the path with the FEWEST keys was kept, so a 2 of 3 with
 * a day's wait hid a 3 of 5 with none beside it (y1, y2); within one class nothing changes.
 */
const WEAKNESS: readonly Grade[] = ['one_key_no_window', 'one_key', 'few_keys_no_window', 'few_keys_with_window', 'council_no_window', 'council_with_window'];
const weaker = (a: { keys: number; windowSeconds: number }, b: { keys: number; windowSeconds: number }): boolean => {
  const ra = WEAKNESS.indexOf(gradeForKeys(a.keys, a.windowSeconds));
  const rb = WEAKNESS.indexOf(gradeForKeys(b.keys, b.windowSeconds));
  // Within one class the SHORTER wait wins, then fewer keys, so the path a --wait-floor flags is the one the CONTROL line
  // prints (x1: a 3 of 5 with one second beside a 2 of 3 with a day is shown as the 3 of 5).
  return ra !== rb ? ra < rb : a.windowSeconds !== b.windowSeconds ? a.windowSeconds < b.windowSeconds : a.keys < b.keys;
};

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
      return { keysToTake: 1, windowSeconds: 0, grade: 'one_key_no_window', unproven: false, paths: [{ keys: 1, windowSeconds: 0 }] };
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
      // More approvals needed than there are voters (AG CC440 A4): no set of keys can act through it, and "N keys can take
      // control" would be false. Unknown, so it fails closed with the existing words.
      if (path.threshold > path.voters) return none('unknown');
      const win = typeof path.timeLockSeconds === 'number' && Number.isFinite(path.timeLockSeconds) && path.timeLockSeconds >= 0 ? path.timeLockSeconds : 0;
      const seats = path.programVoters ?? 0;
      const paths: { keys: number; windowSeconds: number; voters?: number }[] = [{ keys: Math.min(path.threshold, path.voters), windowSeconds: win, voters: path.voters }];
      let settingsUnproven = false;
      const daoHoldUps: (number | null)[] = [];
      if (path.configAuthority && path.configAuthority.kind !== 'immutable') {
        const sub = evalPath(path.configAuthority, depth + 1);
        if (sub.grade === 'pda_other' || sub.grade === 'unknown' || sub.unproven) settingsUnproven = true;
        // A10, A11: a DAO config authority carries its hold-up up, so isWeakControl can judge it.
        if (sub.grade === 'dao_pda') daoHoldUps.push(sub.windowSeconds);
        if (sub.daoHoldUps) daoHoldUps.push(...sub.daoHoldUps);
        if (sub.paths) paths.push(...sub.paths);
        else if (sub.keysToTake !== null) paths.push({ keys: sub.keysToTake, windowSeconds: sub.windowSeconds ?? 0 });
      }
      // A3: the CONTROL line names a way that is weak when there is one, before the ranking by keys and wait, so a weak
      // minority council with no wait is not hidden behind a stronger 2 of 3 with a day's wait.
      const weakWay = (p: { keys: number; windowSeconds: number; voters?: number }): boolean => WEAK_GRADES.has(gradeForKeys(p.keys, p.windowSeconds)) || isMinorityCouncil(p);
      const worst = paths.reduce((w, p) => (weakWay(p) !== weakWay(w) ? (weakWay(p) ? p : w) : weaker(p, w) ? p : w));
      return { keysToTake: worst.keys, windowSeconds: worst.windowSeconds, grade: gradeForKeys(worst.keys, worst.windowSeconds), unproven: settingsUnproven || seats > 0, paths, ...(daoHoldUps.length > 0 ? { daoHoldUps } : {}), ...(seats > 0 ? { programVoters: seats, settingsUnproven } : {}) };
    }
  }
}

export function gradeOf(path: ControlPath): GradeResult {
  return evalPath(path, 0);
}

const WEAK_GRADES: ReadonlySet<Grade> = new Set(['one_key_no_window', 'one_key', 'few_keys_no_window', 'pda_other', 'unknown']);

/** A council path (4 or more keys) where fewer than half of its voters can act, with no wait or a wait under the floor. */
export function isMinorityCouncil(p: { readonly keys: number; readonly windowSeconds: number; readonly voters?: number }, waitFloor = 0): boolean {
  if (p.keys <= FEW_KEYS_MAX || p.voters === undefined) return false;
  const noRealWait = p.windowSeconds === 0 || p.windowSeconds < waitFloor;
  return noRealWait && p.keys * 2 < p.voters;
}

/**
 * True when control is weak (one key, few keys with no wait, unproven controller, or unknown). `waitFloor` (seconds,
 * `--wait-floor`, default 0): few keys with a wait under it are weak too, as few keys with no wait are, and so is a DAO
 * whose hold-up is under it or did not read, and a council where fewer than half of the voters can act. The grade and its
 * reason are unchanged, so the line still names the real wait.
 */
export function isWeakControl(g: GradeResult, waitFloor = 0): boolean {
  if (g.unproven || WEAK_GRADES.has(g.grade)) return true;
  // A council where FEWER than half of the voters can act, with no wait (or a wait under the floor): weak, the same rule
  // `check multisig` applies (weakCouncilReasons 'few' in rules.ts). Before 0.1.9 a 4 of 9 with no wait passed here and
  // failed there (AG CC439, 2026-12-20).
  if ((g.paths ?? []).some((p) => isMinorityCouncil(p, waitFloor))) return true;
  // A DAO config authority under a multisig (AG CC440 A10, A11): weak with no hold-up or one that did not read, and under the
  // floor, as `check multisig` judges the same DAO ('authority').
  if ((g.daoHoldUps ?? []).some((h) => h === null || h <= 0 || h < waitFloor)) return true;
  // A DAO with no wait after the vote, or a wait that did not read: its voters are not read either, so nothing this tool
  // can see stands between a vote and the change. Weak at any floor (grant break g4, 2026-12-18; signed TO-3609).
  if (g.grade === 'dao_pda' && (g.windowSeconds === null || g.windowSeconds <= 0)) return true;
  if (waitFloor <= 0) return false;
  // A DAO: its voters and thresholds are not read, so its hold-up is the only brake this tool can see. Under the floor, or
  // not read, it is weak like few keys (grant bug hunt M4, 2026-12-18: a one-member realm with no hold-up passed a floor).
  if (g.grade === 'dao_pda') return g.windowSeconds === null || g.windowSeconds < waitFloor;
  // Every way through, not only the one the grade names (x1, x2): few keys with a wait under the floor on ANY of them.
  const paths = g.paths ?? (g.keysToTake !== null ? [{ keys: g.keysToTake, windowSeconds: g.windowSeconds ?? 0 }] : []);
  return paths.some((p) => p.keys <= FEW_KEYS_MAX && p.windowSeconds < waitFloor);
}
