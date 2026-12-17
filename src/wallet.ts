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
 *   SA-617 WALLET_STAKE_AUTHORITY_CHANGE  a stake account's staker or withdrawer authority moved from the wallet to another
 *                               address (stake Authorize / AuthorizeChecked, in either account order the program accepts, and
 *                               the seed variants AuthorizeWithSeed / AuthorizeCheckedWithSeed, `via` naming the seed address).
 *                               It fires only when the wallet SIGNED (signed=yes), or could have signed through its program
 *                               (signed=unproven); an instruction that merely lists the wallet raises nothing. One event per
 *                               instruction, so a staker move and a withdrawer move are two events, told apart by `role`.
 *                               The Step Finance treasury takeover (2026-01-31) was this shape; the withdraw came 45 hours later.
 * A transaction without balances in the expected shape answers no SA-210 (it could not be read; it is not a theft).
 */

export interface WalletEvent {
  readonly alertId: 'SA-210' | 'SA-251' | 'SA-340' | 'SA-617';
  readonly kind: 'WALLET_OUTFLOW' | 'WALLET_APPROVAL' | 'WALLET_OWNER_CHANGE' | 'WALLET_STAKE_AUTHORITY_CHANGE';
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

export function outflowsOf(wallet: string, tx: SolTransaction): WalletEvent[] {
  const b = tx.balances;
  if (!b) return [];
  const out: WalletEvent[] = [];
  const event = (asset: string, amount: string): void => {
    out.push({ alertId: 'SA-210', kind: 'WALLET_OUTFLOW', key: `out|${wallet}|${tx.signature}|${asset}`, signature: tx.signature, fields: { wallet, asset, amount } });
  };
  const i = b.keys.indexOf(wallet);
  if (i >= 0) {
    let left = b.pre[i]! - b.post[i]!;
    if (i === 0) left -= b.fee;
    if (left > 0n) event('SOL', unitsWords(left, 9));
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

export function stakeAuthorityChangesOf(wallet: string, tx: SolTransaction): WalletEvent[] {
  const out: WalletEvent[] = [];
  eachDecoded(tx, (d, index) => {
    if (d.kind !== 'StakeAuthorize' || d.newAuthority === wallet) return;
    let signed: 'yes' | 'unproven' | 'no' = 'no';
    let via: string | null = null;
    if (d.seed && (d.seed.base === wallet || d.seed.address === wallet)) {
      signed = signedBy(d.seed.base, tx, index);
      via = d.seed.address;
    } else if (tx.signers ? d.signerSlots.includes(wallet) : d.currentAuthority === wallet) {
      signed = signedBy(wallet, tx, index);
    }
    if (signed === 'no') return;
    const fields: Record<string, string> = { wallet, stake: d.stakeAccount, role: d.role, to: d.newAuthority, signed };
    if (via !== null) fields.via = via;
    out.push({ alertId: 'SA-617', kind: 'WALLET_STAKE_AUTHORITY_CHANGE', key: `stake|${wallet}|${tx.signature}|${index}`, signature: tx.signature, fields });
  });
  return out;
}

/** Every wallet rule for one wallet and one transaction, in the order above. */
export function walletEvents(wallet: string, tx: SolTransaction): WalletEvent[] {
  return [...outflowsOf(wallet, tx), ...approvalsOf(wallet, tx), ...ownerChangesOf(wallet, tx), ...stakeAuthorityChangesOf(wallet, tx)];
}

/** The CCTP burns in `tx` made BY `wallet`: where its funds were sent off Solana, read from the burn. */
export function cctpBurnsBy(wallet: string, tx: SolTransaction): Burn[] {
  return burnsIn(tx).burns.filter((b) => b.burner === wallet);
}
