// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { isOnCurve } from './curve';
import { type Decoded, type SquadsAction, type SquadsMultisigConfig, PROGRAMS, type RawInstruction, SolDecodeError, decodeInstruction } from './decode';
import type { SolTransaction } from './tx';

/**
 * THE SOLANA CONTROL RULES. A pure function from a watched set and transactions to events. It sends nothing.
 *
 *   SA-201 SOL_UPGRADE_AUTHORITY_CHANGED  SetAuthority(Checked) on a watched program's programdata.
 *   SA-202 SOL_PROGRAM_UPGRADED           Upgrade of a watched program.
 *   SA-203 SOL_MINT_AUTHORITY_CHANGED     SetAuthority on a watched mint (any mint authority type).
 *   SA-204 SOL_SQUADS_CONFIG_CHANGED      a direct config change, or an executed config transaction, on a watched multisig.
 *   SA-205 SOL_NONCE_ACCOUNT_BY_COUNCIL   a nonce account initialized for, or handed to, a council key. Once per account.
 * With `squadsProposals` (all SA-204):
 *   SOL_SQUADS_CONFIG_PROPOSED   a queued config transaction on a watched multisig.
 *   SOL_SQUADS_VAULT_PROPOSED    a queued vault transaction holding at least one instruction that moves a power.
 *   SOL_SQUADS_FLAGGED_APPROVED  an approval of a proposal flagged above, unless `onePerProposal`.
 * With `nonceAdvance`:
 *   SA-596 SOL_NONCE_TX_ON_WATCHED a transaction whose FIRST instruction advances a durable nonce and that names a watched
 *                                  multisig anywhere, or a watched program or programdata in an upgradeable-loader
 *                                  instruction of the same transaction. Once per signature.
 *
 * Only successful transactions count. A signature in `seen` is skipped. A malformed instruction of a known program is
 * returned in `malformed`, never dropped and never an event.
 */

export type SolEventKind =
  | 'SOL_UPGRADE_AUTHORITY_CHANGED'
  | 'SOL_PROGRAM_UPGRADED'
  | 'SOL_MINT_AUTHORITY_CHANGED'
  | 'SOL_SQUADS_CONFIG_CHANGED'
  | 'SOL_NONCE_ACCOUNT_BY_COUNCIL'
  | 'SOL_SQUADS_CONFIG_PROPOSED'
  | 'SOL_SQUADS_VAULT_PROPOSED'
  | 'SOL_SQUADS_FLAGGED_APPROVED'
  | 'SOL_NONCE_TX_ON_WATCHED';

export interface SolWatched {
  readonly programs: readonly { readonly program: string; readonly programData: string }[];
  readonly mints: readonly string[];
  readonly multisigs: readonly string[];
  readonly councilKeys: readonly string[];
}

export interface RuleOptions {
  readonly squadsProposals: boolean;
  readonly nonceAdvance: boolean;
  readonly onePerProposal: boolean;
  readonly lookupTables?: ReadonlyMap<string, readonly string[]>;
}

/** The rule set as the hosted watch ran it at the commit this repository was cut from. */
export const RULES_AS_BUILT: RuleOptions = { squadsProposals: true, nonceAdvance: true, onePerProposal: true };
/** The program, mint, multisig config and nonce setup rules only. */
export const RULES_BASE: RuleOptions = { squadsProposals: false, nonceAdvance: false, onePerProposal: true };

export interface SolRulesInput {
  readonly watched: SolWatched;
  readonly seen: ReadonlySet<string>;
  readonly firedNonces: ReadonlySet<string>;
  readonly transactions: readonly SolTransaction[];
  readonly flaggedProposals?: ReadonlyMap<string, string>;
  readonly options: RuleOptions;
}

export interface SolEvent {
  readonly key: string;
  readonly kind: SolEventKind;
  readonly alertId: 'SA-201' | 'SA-202' | 'SA-203' | 'SA-204' | 'SA-205' | 'SA-596';
  readonly signature: string;
  readonly slot: number;
  readonly instructionIndex: number;
  readonly fields: Readonly<Record<string, string>>;
}

export interface SolMalformed {
  readonly signature: string;
  readonly instructionIndex: number;
  readonly programId: string;
  readonly detail: string;
}

export interface SolRulesOutput {
  readonly events: readonly SolEvent[];
  readonly seen: readonly string[];
  readonly firedNonces: readonly string[];
  readonly malformed: readonly SolMalformed[];
  readonly flaggedProposals: readonly (readonly [string, string])[];
}

/** Programs every Solana wallet calls; the nonce rule never treats one as a team's own target. */
export const SHARED_PROGRAMS: ReadonlySet<string> = new Set(Object.values(PROGRAMS));

/**
 * Why a multisig's settings are weak, [] when they are not. `few`: no time lock, and one approval or FEWER than half of the
 * voting members can act. `authority`: the config authority is a real key (on the curve), so one wallet can change it alone.
 * `waitFloor` (seconds, `--wait-floor`, default 0): a time lock under it counts as none, so a council whose wait is one
 * second is judged like one with no wait. With 0, only a time lock of exactly 0 counts, as before.
 */
export function weakCouncilReasons(c: SquadsMultisigConfig, waitFloor = 0): ('few' | 'authority')[] {
  const out: ('few' | 'authority')[] = [];
  const noRealWait = c.timeLock === 0 || c.timeLock < waitFloor;
  if (noRealWait && c.threshold >= 1 && (c.threshold === 1 || c.threshold * 2 < c.voters)) out.push('few');
  if (c.configAuthority !== null && isOnCurve(c.configAuthority) === true) out.push('authority');
  return out;
}

const SUMMARY_MAX = 200;
const clip = (s: string): string => (s.length <= SUMMARY_MAX ? s : `${s.slice(0, SUMMARY_MAX - 3)}...`);
const NOT_RISKY: ReadonlySet<SquadsAction['what']> = new Set(['SetRentCollector', 'RemoveSpendingLimit']);
const MINT_NOT_AUTHORITIES: ReadonlySet<string> = new Set(['AccountOwner', 'CloseAccount']);
const NONE = 'none';

export function describeChange(c: SquadsAction): string {
  switch (c.what) {
    case 'AddSpendingLimit':
      return `spending limit added: ${c.amount} base units of ${c.mint} each ${c.period === 'OneTime' ? 'once' : c.period.toLowerCase()} from vault ${c.vaultIndex}, for ${c.members.length} key(s), to ${c.destinations.length === 0 ? 'any address' : `${c.destinations.length} address(es)`}`;
    case 'RemoveSpendingLimit':
      return `spending limit ${c.spendingLimit} removed`;
    case 'AddMember':
      return `member ${c.member} added with permission mask ${c.permissions}`;
    case 'RemoveMember':
      return `member ${c.member} removed`;
    case 'ChangeThreshold':
      return `threshold set to ${c.threshold}`;
    case 'SetTimeLock':
      return `time lock set to ${c.timeLock} seconds`;
    case 'SetConfigAuthority':
      return `config authority set to ${c.configAuthority}`;
    case 'SetRentCollector':
      return `rent collector set to ${c.rentCollector ?? NONE}`;
  }
}

/** What one instruction of a queued vault transaction would do when it moves a power; null for anything else. */
function powerOf(ix: RawInstruction): string | null {
  let d: Decoded;
  try {
    d = decodeInstruction(ix);
  } catch {
    return null;
  }
  switch (d.kind) {
    case 'LoaderUpgrade':
      return `upgrade the program ${d.program}`;
    case 'LoaderSetAuthority':
      return `move the upgrade authority of ${d.target} to ${d.newAuthority ?? NONE}`;
    case 'TokenSetAuthority':
      return `move the ${d.authorityType} authority of ${d.account} to ${d.newAuthority ?? NONE}`;
    case 'NonceInitialize':
      return `set up the durable nonce ${d.nonceAccount} for ${d.newAuthority}`;
    case 'NonceAuthorize':
      return `hand the durable nonce ${d.nonceAccount} to ${d.newAuthority}`;
    case 'SquadsConfig':
      return `change the multisig ${d.multisig}: ${describeChange(d.change)}`;
    case 'SystemAssign':
      return `hand the account ${d.account} to the program ${d.owner}`;
    case 'TokenApprove':
      return `let ${d.delegate} spend ${d.amount} base units from ${d.source}`;
    case 'StakeAuthorize':
      return `move the ${d.role} authority of the stake ${d.stakeAccount} to ${d.newAuthority}`;
    case 'StakeSetLockup':
      return `set a lockup on the stake ${d.stakeAccount} with the custodian ${d.custodian ?? 'unchanged'}`;
    case 'StakeWithdraw':
      return `withdraw ${d.lamports} lamports from the stake ${d.stakeAccount} to ${d.to}`;
    default:
      return null;
  }
}

export function evaluateSolana(input: SolRulesInput): SolRulesOutput {
  const { watched, options } = input;
  const programByData = new Map(watched.programs.map((p) => [p.programData, p.program]));
  const programs = new Set(watched.programs.map((p) => p.program));
  const mints = new Set(watched.mints);
  const multisigs = new Set(watched.multisigs);
  const council = new Set(watched.councilKeys);
  const events: SolEvent[] = [];
  const seen: string[] = [];
  const fired = new Set(input.firedNonces);
  const firedNow: string[] = [];
  const malformed: SolMalformed[] = [];
  const looked = new Set(input.seen);
  const flagged = new Map(input.flaggedProposals ?? []);
  const flaggedNow: [string, string][] = [];
  const nonceTargets = new Set([...multisigs, ...programs, ...programByData.keys()].filter((k) => !SHARED_PROGRAMS.has(k)));

  const push = (tx: SolTransaction, index: number, kind: SolEventKind, alertId: SolEvent['alertId'], fields: Record<string, string>, key?: string): void => {
    events.push({ key: key ?? `sol|${kind}|${tx.signature}|${index}`, kind, alertId, signature: tx.signature, slot: tx.slot, instructionIndex: index, fields });
  };

  let txFlags: { multisig: string; summary: string }[] = [];
  let txProposals: { multisig: string; proposal: string }[] = [];
  let txApprovals: { index: number; multisig: string; member: string; proposal: string }[] = [];

  const nonceByCouncil = (tx: SolTransaction, index: number, nonceAccount: string, authority: string): void => {
    if (!council.has(authority) || fired.has(nonceAccount)) return;
    fired.add(nonceAccount);
    firedNow.push(nonceAccount);
    push(tx, index, 'SOL_NONCE_ACCOUNT_BY_COUNCIL', 'SA-205', { nonceAccount, authority }, `sol|SOL_NONCE_ACCOUNT_BY_COUNCIL|${nonceAccount}`);
  };

  const apply = (tx: SolTransaction, index: number, d: Decoded): void => {
    switch (d.kind) {
      case 'LoaderSetAuthority': {
        const program = programByData.get(d.target);
        if (program !== undefined) push(tx, index, 'SOL_UPGRADE_AUTHORITY_CHANGED', 'SA-201', { program, from: d.currentAuthority, to: d.newAuthority ?? NONE });
        return;
      }
      case 'LoaderUpgrade':
        if (programs.has(d.program)) push(tx, index, 'SOL_PROGRAM_UPGRADED', 'SA-202', { program: d.program, authority: d.authority });
        return;
      case 'TokenSetAuthority':
        if (mints.has(d.account) && !MINT_NOT_AUTHORITIES.has(d.authorityType)) push(tx, index, 'SOL_MINT_AUTHORITY_CHANGED', 'SA-203', { mint: d.account, authorityType: d.authorityType, from: d.currentAuthority, to: d.newAuthority ?? NONE, tokenProgram: d.program });
        return;
      case 'SquadsConfig':
        if (multisigs.has(d.multisig)) push(tx, index, 'SOL_SQUADS_CONFIG_CHANGED', 'SA-204', { multisig: d.multisig, change: describeChange(d.change), what: d.change.what, configAuthority: d.configAuthority });
        return;
      case 'SquadsConfigTransactionExecute':
        if (multisigs.has(d.multisig)) push(tx, index, 'SOL_SQUADS_CONFIG_CHANGED', 'SA-204', { multisig: d.multisig, change: `a config transaction was executed, read the changes from ${d.transaction}`, what: 'ExecutedConfigTransaction', configTransaction: d.transaction });
        return;
      case 'NonceInitialize':
      case 'NonceAuthorize':
        nonceByCouncil(tx, index, d.nonceAccount, d.newAuthority);
        return;
      case 'SquadsConfigProposal': {
        if (!multisigs.has(d.multisig)) return;
        const change = d.actions.map(describeChange).join('; ');
        const risky = d.actions.some((a) => !NOT_RISKY.has(a.what));
        push(tx, index, 'SOL_SQUADS_CONFIG_PROPOSED', 'SA-204', { multisig: d.multisig, change, creator: d.creator, transaction: d.transaction, what: d.actions.map((a) => a.what).join(','), risky: String(risky) });
        if (risky) txFlags.push({ multisig: d.multisig, summary: clip(change) });
        return;
      }
      case 'SquadsVaultProposal': {
        if (!multisigs.has(d.multisig)) return;
        const powers = d.instructions.map(powerOf).filter((p): p is string => p !== null);
        if (powers.length === 0) return;
        const change = powers.join('; ');
        push(tx, index, 'SOL_SQUADS_VAULT_PROPOSED', 'SA-204', { multisig: d.multisig, change, creator: d.creator, transaction: d.transaction, vault: String(d.vaultIndex), risky: 'true', lookupAccounts: String(d.lookupAccounts) });
        txFlags.push({ multisig: d.multisig, summary: clip(change) });
        return;
      }
      case 'SquadsProposalCreate':
        if (multisigs.has(d.multisig)) txProposals.push({ multisig: d.multisig, proposal: d.proposal });
        return;
      case 'SquadsProposalApprove':
        if (multisigs.has(d.multisig)) txApprovals.push({ index, multisig: d.multisig, member: d.member, proposal: d.proposal });
        return;
      default:
        return;
    }
  };

  const nonceUsed = (tx: SolTransaction): void => {
    const first = tx.instructions[0];
    if (first === undefined) return;
    let d: Decoded;
    try {
      d = decodeInstruction(first);
    } catch {
      return;
    }
    if (d.kind !== 'NonceAdvance') return;
    let target: string | undefined;
    for (const ix of tx.instructions) {
      target = [ix.programId, ...ix.accounts].find((k) => nonceTargets.has(k));
      if (target !== undefined) break;
    }
    if (target === undefined) return;
    if (!multisigs.has(target)) {
      // A watched multisig named anywhere counts. A program or programdata counts only when an upgradeable-loader
      // instruction of this same transaction names it: a third party's nonce transaction that only CALLS a watched
      // program (a swap through it, say) is ordinary use, not a change to the program.
      const multisig = tx.instructions.flatMap((ix) => [ix.programId, ...ix.accounts]).find((k) => nonceTargets.has(k) && multisigs.has(k));
      if (multisig !== undefined) target = multisig;
      else {
        const changed = tx.instructions
          .filter((ix) => ix.programId === PROGRAMS.loaderV3)
          .flatMap((ix) => ix.accounts)
          .find((k) => nonceTargets.has(k) && (programs.has(k) || programByData.has(k)));
        if (changed === undefined) return;
        target = changed;
      }
    }
    push(tx, 0, 'SOL_NONCE_TX_ON_WATCHED', 'SA-596', { nonceAccount: d.nonceAccount, authority: d.authority, target }, `sol|SOL_NONCE_TX_ON_WATCHED|${tx.signature}`);
  };

  for (const tx of input.transactions) {
    if (looked.has(tx.signature)) continue;
    looked.add(tx.signature);
    seen.push(tx.signature);
    if (!tx.success) continue;
    txFlags = [];
    txProposals = [];
    txApprovals = [];
    tx.instructions.forEach((ix, index) => {
      let d: Decoded;
      try {
        d = decodeInstruction(ix, { squadsProposals: options.squadsProposals, ...(options.lookupTables ? { lookupTables: options.lookupTables } : {}) });
      } catch (e) {
        if (e instanceof SolDecodeError && e.code === 'MALFORMED') malformed.push({ signature: tx.signature, instructionIndex: index, programId: ix.programId, detail: e.detail });
        else if (!(e instanceof SolDecodeError)) throw e;
        return;
      }
      apply(tx, index, d);
    });
    if (options.squadsProposals) {
      const createdHere = new Set<string>();
      for (const p of txProposals) {
        const f = txFlags.find((x) => x.multisig === p.multisig);
        if (f === undefined || flagged.has(p.proposal)) continue;
        flagged.set(p.proposal, f.summary);
        flaggedNow.push([p.proposal, f.summary]);
        createdHere.add(p.proposal);
      }
      for (const a of options.onePerProposal ? [] : txApprovals) {
        const change = flagged.get(a.proposal);
        if (change === undefined || createdHere.has(a.proposal)) continue;
        push(tx, a.index, 'SOL_SQUADS_FLAGGED_APPROVED', 'SA-204', { member: a.member, proposal: a.proposal, multisig: a.multisig, change });
      }
    }
    if (options.nonceAdvance) nonceUsed(tx);
  }
  return { events, seen, firedNonces: firedNow, malformed, flaggedProposals: flaggedNow };
}
