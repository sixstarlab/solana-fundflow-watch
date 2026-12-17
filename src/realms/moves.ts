// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { PROGRAMS, SolDecodeError, decodeInstruction } from '../decode';
import { BorshReader, type InstructionRead, RealmsLayoutError } from './layout';

/**
 * WHAT A PROPOSAL'S TRANSACTION DOES WITH THE TREASURY. A proposal transaction runs with the governance's own addresses
 * as its only signers, so an instruction whose paying or controlling account is a SIGNER in the stored list is the DAO
 * acting. Only those are moves.
 *
 *   MONEY     System Transfer (u32 tag 2, lamports u64; from, to). SPL Token / Token-2022 Transfer (3, amount; source,
 *             destination, authority), TransferChecked (12, amount, decimals; source, mint, destination, authority),
 *             CloseAccount (9; account, destination, owner).
 *   SPENDER   Approve (4) and ApproveChecked (13): the delegate can move that amount later without another vote.
 *   CONTROL   a token or mint SetAuthority, the loader's SetAuthority and Upgrade, a stake Authorize, when the current
 *             authority signs.
 * Every other instruction is COUNTED as not read, so a reader is told how many there were rather than shown none.
 */

export type MoveProgram = 'system' | 'spl-token' | 'token-2022';

export type TreasuryMove =
  | { readonly kind: 'sol'; readonly from: string; readonly to: string; readonly lamports: bigint }
  | { readonly kind: 'token'; readonly program: MoveProgram; readonly source: string; readonly to: string; readonly amount: bigint; readonly decimals: number | null }
  | { readonly kind: 'close'; readonly program: MoveProgram; readonly source: string; readonly to: string }
  | { readonly kind: 'delegate'; readonly program: MoveProgram; readonly source: string; readonly to: string; readonly amount: bigint; readonly decimals: number | null }
  | { readonly kind: 'control'; readonly what: string; readonly account: string; readonly to: string | null };

const signed = (ix: InstructionRead, i: number): string | null => (ix.accounts[i]?.isSigner ? ix.accounts[i]!.pubkey : null);
const at = (ix: InstructionRead, i: number): string | null => ix.accounts[i]?.pubkey ?? null;

function systemMove(ix: InstructionRead): TreasuryMove | null {
  const r = new BorshReader(ix.data, 'system');
  if (r.u32('tag') !== 2) return null;
  const lamports = r.u64('lamports');
  const from = signed(ix, 0);
  const to = at(ix, 1);
  return from !== null && to !== null ? { kind: 'sol', from, to, lamports } : null;
}

function tokenMove(ix: InstructionRead, program: MoveProgram): TreasuryMove | null {
  const r = new BorshReader(ix.data, program);
  const tag = r.u8('tag');
  const source = at(ix, 0);
  if (source === null) return null;
  if (tag === 3 || tag === 12) {
    const amount = r.u64('amount');
    const decimals = tag === 12 ? r.u8('decimals') : null;
    const to = at(ix, tag === 3 ? 1 : 2);
    return to !== null && signed(ix, tag === 3 ? 2 : 3) !== null ? { kind: 'token', program, source, to, amount, decimals } : null;
  }
  if (tag === 4 || tag === 13) {
    const amount = r.u64('amount');
    const decimals = tag === 13 ? r.u8('decimals') : null;
    const to = at(ix, tag === 4 ? 1 : 2);
    return to !== null && signed(ix, tag === 4 ? 2 : 3) !== null ? { kind: 'delegate', program, source, to, amount, decimals } : null;
  }
  if (tag === 9) {
    const to = at(ix, 1);
    return to !== null && signed(ix, 2) !== null ? { kind: 'close', program, source, to } : null;
  }
  return null;
}

function controlMove(ix: InstructionRead): TreasuryMove | null {
  let d;
  try {
    d = decodeInstruction({ programId: ix.programId, accounts: ix.accounts.map((a) => a.pubkey), data: ix.data });
  } catch (e) {
    if (e instanceof SolDecodeError) return null;
    throw e;
  }
  const signs = (k: string): boolean => ix.accounts.some((a) => a.pubkey === k && a.isSigner);
  switch (d.kind) {
    case 'TokenSetAuthority':
      return signs(d.currentAuthority) ? { kind: 'control', what: `${d.authorityType} authority`, account: d.account, to: d.newAuthority } : null;
    case 'LoaderSetAuthority':
      return signs(d.currentAuthority) ? { kind: 'control', what: 'upgrade authority', account: d.target, to: d.newAuthority } : null;
    case 'LoaderUpgrade':
      return signs(d.authority) ? { kind: 'control', what: 'program code', account: d.program, to: null } : null;
    case 'StakeAuthorize':
      // The stake program checks the authority against every signer of the instruction, not one slot.
      return d.signerSlots.some(signs) || signs(d.stakeAccount) ? { kind: 'control', what: `stake ${d.role} authority`, account: d.stakeAccount, to: d.newAuthority } : null;
    case 'StakeSetLockup':
      // Every signer counts (collect_signers); a lockup that sets nothing moves nothing.
      return (d.custodian !== null || d.unixTimestamp !== null || d.epoch !== null) && d.signerSlots.some(signs) ? { kind: 'control', what: 'stake lockup custodian', account: d.stakeAccount, to: d.custodian } : null;
    case 'StakeWithdraw':
      // The program checks the withdraw authority and the optional custodian slot (collect_signers_checked).
      return signs(d.authority) || (d.custodian !== null && signs(d.custodian)) ? { kind: 'sol', from: d.stakeAccount, to: d.to, lamports: d.lamports } : null;
    default:
      return null;
  }
}

/** The moves of one proposal transaction's instructions, in order, and the count of the rest. */
export function movesOf(instructions: readonly InstructionRead[]): { moves: TreasuryMove[]; unread: number } {
  const moves: TreasuryMove[] = [];
  let unread = 0;
  for (const ix of instructions) {
    let m: TreasuryMove | null = null;
    try {
      if (ix.programId === PROGRAMS.system) m = systemMove(ix);
      else if (ix.programId === PROGRAMS.splToken) m = tokenMove(ix, 'spl-token');
      else if (ix.programId === PROGRAMS.token2022) m = tokenMove(ix, 'token-2022');
      if (m === null) m = controlMove(ix);
    } catch (e) {
      if (!(e instanceof RealmsLayoutError)) throw e;
      m = null;
    }
    if (m) moves.push(m);
    else unread += 1;
  }
  return { moves, unread };
}

/** One move as plain fields for a printed line. */
export function moveWords(m: TreasuryMove): string {
  switch (m.kind) {
    case 'sol':
      return `move=sol from=${m.from} to=${m.to} lamports=${m.lamports}`;
    case 'token':
      return `move=token program=${m.program} source=${m.source} to=${m.to} amount=${m.amount}${m.decimals === null ? '' : ` decimals=${m.decimals}`}`;
    case 'close':
      return `move=close program=${m.program} source=${m.source} to=${m.to}`;
    case 'delegate':
      return `move=delegate program=${m.program} source=${m.source} to=${m.to} amount=${m.amount}${m.decimals === null ? '' : ` decimals=${m.decimals}`}`;
    case 'control':
      return `move=control what=${JSON.stringify(m.what)} account=${m.account} to=${m.to ?? 'none'}`;
  }
}
