// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { type Burn, burnsIn } from './cctp';
import { isOnCurve } from './curve';
import { type Decoded, PROGRAMS, SolDecodeError, decodeInstruction } from './decode';
import type { SolTransaction } from './tx';

/**
 * THE WALLET RULES, per watched wallet and transaction. Pure.
 *
 *   SA-210 WALLET_OUTFLOW       an asset whose balance held by the wallet went DOWN in the transaction. SOL is counted net of
 *                               the fee when the wallet paid it, so a fee alone raises nothing. Tokens are summed over every
 *                               token account the wallet owns; a closed account counts as zero after. Money coming in never
 *                               raises anything. One event per asset per transaction.
 *   SA-251 WALLET_APPROVAL      an SPL Token or Token-2022 Approve / ApproveChecked whose owner is the wallet.
 *   SA-340 WALLET_OWNER_CHANGE  a System Assign of the wallet to another program, or a token account of the wallet handed to
 *                               another owner (SetAuthority AccountOwner).
 *   SA-617 WALLET_STAKE_AUTHORITY_CHANGE  a stake account's withdrawer authority moved from the wallet to another address
 *                               (stake Authorize / AuthorizeChecked, in either account order the program accepts, and the seed
 *                               variants AuthorizeWithSeed / AuthorizeCheckedWithSeed, `via` naming the seed address), or a
 *                               lockup the wallet signed that names another custodian or locks the stake (SetLockup /
 *                               SetLockupChecked, role=custodian, `until` the lockup end). A staker-only change is not
 *                               reported: the staker can never withdraw (CC437). It fires only when the wallet SIGNED
 *                               (signed=yes), or could have signed through its program (signed=unproven); an instruction that
 *                               merely lists the wallet raises nothing. One event per instruction. LIMIT: a getTransaction
 *                               answer has no signer bits for inner instructions, so a wallet that signed the outer
 *                               transaction and is listed in an inner hand-over is reported even if the program did not
 *                               pass its signature on (CC437 S3, S4, S5a).
 *                               The Step Finance treasury takeover (2026-01-31) was this shape; the withdraw came 45 hours later.
 *                               signed=unproven counts only for a stake account the watch names (knownStake): anyone can
 *                               list a program address as an extra account of an inner instruction on his own stake account.
 *   SA-618 WALLET_STAKE_WITHDRAW  a stake Withdraw the wallet signed as withdraw authority or custodian, sending SOL to
 *                               another address: a stake account drained with no authority change. Deactivate alone is routine
 *                               and raises nothing.
 * A transaction without balances in the expected shape answers no SA-210 (it could not be read; it is not a theft).
 */

export interface WalletEvent {
  readonly alertId: 'SA-210' | 'SA-251' | 'SA-340' | 'SA-617' | 'SA-618';
  readonly kind: 'WALLET_OUTFLOW' | 'WALLET_APPROVAL' | 'WALLET_OWNER_CHANGE' | 'WALLET_STAKE_AUTHORITY_CHANGE' | 'WALLET_STAKE_WITHDRAW';
  readonly key: string;
  readonly signature: string;
  readonly fields: Readonly<Record<string, string>>;
}

/** `units` with `decimals` places, trailing zeros dropped: 1500000000 and 9 is "1.5". */
export function unitsWords(units: bigint, decimals: number): string {
  if (decimals <= 0) return units.toString();
  const s = units.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return frac.length > 0 ? `${whole}.${frac}` : whole;
}

/**
 * SA-210. A transaction that names the wallet and whose balances the node sent in a shape that does not read, or whose
 * wallet balance is at or above 2^53 lamports, gives an SA-210 with amount `not-read`: never silence (grant bug hunt M6).
 */
export function outflowsOf(wallet: string, tx: SolTransaction): WalletEvent[] {
  const out: WalletEvent[] = [];
  const event = (asset: string, amount: string): void => {
    out.push({ alertId: 'SA-210', kind: 'WALLET_OUTFLOW', key: `out|${wallet}|${tx.signature}|${asset}`, signature: tx.signature, fields: { wallet, asset, amount } });
  };
  const b = tx.balances;
  if (!b) {
    if (tx.balancesUnread && tx.success && ((tx.signers ?? []).includes(wallet) || tx.instructions.some((ix) => ix.accounts.includes(wallet)))) event('balances', 'not-read');
    return out;
  }
  const i = b.keys.indexOf(wallet);
  if (i >= 0) {
    const pre = b.pre[i];
    const post = b.post[i];
    if (pre === null || post === null || pre === undefined || post === undefined) event('SOL', 'not-read');
    else {
      let left = pre - post;
      if (i === 0) left -= b.fee;
      if (left > 0n) event('SOL', unitsWords(left, 9));
    }
  }
  const mints = new Map<string, { before: bigint; after: bigint; decimals: number }>();
  for (const [side, list] of [['before', b.preTokens], ['after', b.postTokens]] as const) {
    for (const t of list) {
      if (t.owner !== wallet) continue;
      const m = mints.get(t.mint) ?? { before: 0n, after: 0n, decimals: t.decimals };
      m[side] += t.amount;
      mints.set(t.mint, m);
    }
  }
  for (const [mint, m] of [...mints.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    const left = m.before - m.after;
    if (left > 0n) event(mint, unitsWords(left, m.decimals));
  }
  return out;
}

const U64_MAX = (1n << 64n) - 1n;

function eachDecoded(tx: SolTransaction, f: (d: Decoded, index: number) => void): void {
  if (!tx.success) return;
  tx.instructions.forEach((ix, index) => {
    let d: Decoded;
    try {
      d = decodeInstruction(ix);
    } catch (e) {
      if (e instanceof SolDecodeError) return;
      throw e;
    }
    f(d, index);
  });
}

export function approvalsOf(wallet: string, tx: SolTransaction): WalletEvent[] {
  const out: WalletEvent[] = [];
  eachDecoded(tx, (d, index) => {
    if (d.kind !== 'TokenApprove' || d.owner !== wallet) return;
    const amount = d.amount === U64_MAX ? 'any' : d.decimals === null ? `${d.amount} base units` : unitsWords(d.amount, d.decimals);
    out.push({ alertId: 'SA-251', kind: 'WALLET_APPROVAL', key: `appr|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields: { wallet, delegate: d.delegate, source: d.source, amount } });
  });
  return out;
}

export function ownerChangesOf(wallet: string, tx: SolTransaction): WalletEvent[] {
  const out: WalletEvent[] = [];
  eachDecoded(tx, (d, index) => {
    let fields: Record<string, string> | null = null;
    if (d.kind === 'SystemAssign' && d.account === wallet && d.owner !== PROGRAMS.system) fields = { wallet, program: d.owner };
    else if (d.kind === 'TokenSetAuthority' && d.authorityType === 'AccountOwner' && d.currentAuthority === wallet && d.newAuthority !== null && d.newAuthority !== wallet) fields = { wallet, account: d.account, owner: d.newAuthority };
    if (fields) out.push({ alertId: 'SA-340', kind: 'WALLET_OWNER_CHANGE', key: `own|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields });
  });
  return out;
}

/**
 * Did `who` sign instruction `index`? 'yes' when it signed the transaction. For an inner instruction a program address can
 * sign through its program, which the answer does not mark: 'unproven'. A key on the curve that did not sign the
 * transaction did not sign: 'no'. Without a signer list (no message header) nothing can be told apart: 'unproven'.
 */
function signedBy(who: string, tx: SolTransaction, index: number): 'yes' | 'unproven' | 'no' {
  if (!tx.signers) return 'unproven';
  if (tx.signers.includes(who)) return 'yes';
  if (tx.inner?.[index] === true && isOnCurve(who) === false) return 'unproven';
  return 'no';
}

/** Options for the stake rules: the stake accounts the watch already knows belong to the wallet. */
export interface StakeOptions {
  readonly knownStake?: ReadonlySet<string>;
}

/**
 * An "unproven" signature (a program address that may have signed through its program, or no signer list) is enough
 * only for a stake account the watch names as the wallet's: anyone can LIST a program address as an extra account of
 * an inner instruction on his own stake account, so for any other stake account it raises nothing.
 */
const enough = (signed: 'yes' | 'unproven' | 'no', stake: string, o: StakeOptions): boolean => signed === 'yes' || (signed === 'unproven' && o.knownStake?.has(stake) === true);

export function stakeAuthorityChangesOf(wallet: string, tx: SolTransaction, o: StakeOptions = {}): WalletEvent[] {
  const out: WalletEvent[] = [];
  // A lockup the wallet signs that gives the custodian role to another address, or locks the stake with the custodian
  // left as it was: until it ends, the withdrawer cannot withdraw or move the withdraw authority without that custodian.
  const lockupChange = (d: Extract<Decoded, { kind: 'StakeSetLockup' }>, index: number): void => {
    if (d.custodian === wallet || (d.custodian === null && d.unixTimestamp === null && d.epoch === null)) return;
    // Custodian left as it was and every field it sets already over (a unix time at or before this transaction, epoch 0):
    // it cannot lock the stake longer than before, so it is not a hand-over. Without a transaction time it still fires.
    const unixOver = d.unixTimestamp === null || (tx.blockTime !== undefined && d.unixTimestamp <= BigInt(tx.blockTime));
    // The all-zero key as custodian with every lock field over is the lockup reset to its default (no lock, no custodian):
    // nothing is handed over (Step Finance 2026-01-15, before a stake pool deposit). With a future lock it still fires.
    const noCustodian = d.custodian === null || d.custodian === '11111111111111111111111111111111';
    if (noCustodian && unixOver && (d.epoch === null || d.epoch === 0n)) return;
    if (!(tx.signers ? d.signerSlots.includes(wallet) : d.currentAuthority === wallet)) return;
    const signed = signedBy(wallet, tx, index);
    if (!enough(signed, d.stakeAccount, o)) return;
    out.push({ alertId: 'SA-617', kind: 'WALLET_STAKE_AUTHORITY_CHANGE', key: `stake|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields: { wallet, stake: d.stakeAccount, role: 'custodian', to: d.custodian ?? 'unchanged', until: lockupEnd(d.unixTimestamp, d.epoch), signed } });
  };
  eachDecoded(tx, (d, index) => {
    if (d.kind === 'StakeSetLockup') {
      lockupChange(d, index);
      return;
    }
    // A staker can delegate and deactivate, never withdraw or change the withdrawer (Authorized::authorize): not a hand-over.
    if (d.kind !== 'StakeAuthorize' || d.newAuthority === wallet || d.role === 'staker') return;
    let signed: 'yes' | 'unproven' | 'no' = 'no';
    let via: string | null = null;
    if (d.seed && (d.seed.base === wallet || d.seed.address === wallet)) {
      signed = signedBy(d.seed.base, tx, index);
      via = d.seed.address;
    } else if (tx.signers ? d.signerSlots.includes(wallet) || d.stakeAccount === wallet : d.currentAuthority === wallet) {
      signed = signedBy(wallet, tx, index);
    }
    if (!enough(signed, d.stakeAccount, o)) return;
    const fields: Record<string, string> = { wallet, stake: d.stakeAccount, role: d.role, to: d.newAuthority, signed };
    if (via !== null) fields.via = via;
    out.push({ alertId: 'SA-617', kind: 'WALLET_STAKE_AUTHORITY_CHANGE', key: `stake|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields });
  });
  return out;
}

/** When a lockup ends, in words: the UTC time when it sets one, else the epoch, else "unchanged". */
function lockupEnd(unix: bigint | null, epoch: bigint | null): string {
  if (unix !== null) {
    const ms = Number(unix) * 1000;
    return Number.isSafeInteger(ms) && Math.abs(ms) <= 8.64e15 ? `${new Date(ms).toISOString().slice(0, 19)}Z` : `unix ${unix}`;
  }
  return epoch !== null ? `epoch ${epoch}` : 'unchanged';
}

/** SA-618: a stake Withdraw the wallet signed as withdraw authority (or custodian), sending SOL to another address. */
export function stakeWithdrawalsOf(wallet: string, tx: SolTransaction, o: StakeOptions = {}): WalletEvent[] {
  const out: WalletEvent[] = [];
  eachDecoded(tx, (d, index) => {
    if (d.kind !== 'StakeWithdraw' || d.to === wallet || (d.authority !== wallet && d.custodian !== wallet)) return;
    const signed = signedBy(wallet, tx, index);
    if (!enough(signed, d.stakeAccount, o)) return;
    out.push({ alertId: 'SA-618', kind: 'WALLET_STAKE_WITHDRAW', key: `stakewd|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields: { wallet, stake: d.stakeAccount, to: d.to, asset: 'SOL', amount: unitsWords(d.lamports, 9), signed } });
  });
  return out;
}

/** Every wallet rule for one wallet and one transaction, in the order above. */
export function walletEvents(wallet: string, tx: SolTransaction, o: StakeOptions = {}): WalletEvent[] {
  return [...outflowsOf(wallet, tx), ...approvalsOf(wallet, tx), ...ownerChangesOf(wallet, tx), ...stakeAuthorityChangesOf(wallet, tx, o), ...stakeWithdrawalsOf(wallet, tx, o)];
}

/** The CCTP burns in `tx` made BY `wallet`: where its funds were sent off Solana, read from the burn. */
export function cctpBurnsBy(wallet: string, tx: SolTransaction): Burn[] {
  return burnsIn(tx).burns.filter((b) => b.burner === wallet);
}
