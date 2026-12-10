// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { base58Decode, base58Encode } from '../base58';
import { findProgramAddress } from '../curve';
import { type Rpc, accountBytes, iso } from '../rpc';
import { ACCOUNT_TYPE, type ProposalTransactionRead, decodeProposal, decodeProposalTransaction } from '../realms/layout';
import { moveWords, movesOf } from '../realms/moves';

/**
 * `realms proposal <address>`: a Realms (SPL Governance) proposal, each of its stored transactions, and each instruction
 * in them: the money or control it would move when the instruction is one this tool reads, "not read" for the rest.
 *
 * The proposal's transactions are found with one filtered getProgramAccounts (account type 13, proposal at byte 1). A node
 * that refuses that read is answered by deriving each transaction's address instead (`PTX-SOURCE derived`).
 */

export interface RealmsIo {
  readonly rpc: Rpc;
  readonly say: (line: string) => void;
}

const head16 = (b: Uint8Array): string => Buffer.from(b.subarray(0, 16)).toString('hex');

export function ptxLines(t: ProposalTransactionRead): string[] {
  const out = [`PTX option=${t.optionIndex} tx=${t.transactionIndex} executed=${iso(t.executedAt)} status=${t.status} instructions=${t.instructions.length}`];
  t.instructions.forEach((ix, i) => {
    const r = movesOf([ix]);
    out.push(`IX tx=${t.transactionIndex} ix=${i} program=${ix.programId} data-bytes=${ix.data.length} data-head=${head16(ix.data)} moves-read=${r.moves.length} unread=${r.unread}`);
    for (const m of r.moves) out.push(`MOVE tx=${t.transactionIndex} ix=${i} ${moveWords(m)}`);
    if (r.moves.length === 0) out.push(`MOVE tx=${t.transactionIndex} ix=${i} not read`);
    ix.accounts.forEach((a, j) => out.push(`ACCT tx=${t.transactionIndex} ix=${i} ${j} ${a.pubkey} signer=${a.isSigner ? 'yes' : 'no'} writable=${a.isWritable ? 'yes' : 'no'}`));
  });
  return out;
}

/** The address of a proposal transaction: ["governance", proposal, option u8, index u16 little-endian]. */
export function proposalTransactionAddress(program: string, proposal: string, option: number, index: number): string {
  const p = base58Decode(proposal);
  if (p === undefined || p.length !== 32) throw new Error(`not an address: ${proposal}`);
  return findProgramAddress([Buffer.from('governance'), p, Uint8Array.of(option), Uint8Array.of(index & 0xff, index >> 8)], program).address;
}

export async function realmsProposal(proposal: string, io: RealmsIo): Promise<boolean> {
  const { rpc, say } = io;
  try {
    const acct = await accountBytes(rpc, proposal);
    if (!acct) throw new Error(`the proposal ${proposal} did not read`);
    const p = decodeProposal(acct.bytes);
    say(`PROPOSAL ${proposal} owner=${acct.owner} name=${JSON.stringify(p.name)} state=${p.state} drafted=${iso(p.draftAt)} voting-completed=${iso(p.votingCompletedAt)} executing=${iso(p.executingAt)}`);
    let ptxs: ProposalTransactionRead[] = [];
    try {
      const filters = [{ memcmp: { offset: 0, bytes: base58Encode(Uint8Array.of(ACCOUNT_TYPE.proposalTransactionV2)) } }, { memcmp: { offset: 1, bytes: proposal } }];
      const list = await rpc('getProgramAccounts', [acct.owner, { encoding: 'base64', commitment: 'confirmed', filters }]);
      if (!Array.isArray(list)) throw new Error('answered no list');
      for (const row of list as { account?: { owner?: string; data?: unknown[] } }[]) {
        if (row.account?.owner !== acct.owner || typeof row.account.data?.[0] !== 'string') throw new Error('a row is not an account of the program');
        ptxs.push(decodeProposalTransaction(Buffer.from(row.account.data[0], 'base64')));
      }
      say(`PTX-SOURCE listed accounts=${ptxs.length}`);
    } catch (e) {
      say(`PTX-SOURCE derived (the filtered list did not read: ${e instanceof Error ? e.message : String(e)})`);
      ptxs = [];
      for (const [option, o] of p.options.entries()) {
        for (let i = 0; i < o.nextIndex; i += 1) {
          const address = proposalTransactionAddress(acct.owner, proposal, option, i);
          const a = await accountBytes(rpc, address);
          if (!a || a.owner !== acct.owner) {
            say(`PTX option=${option} tx=${i} address=${address} not found`);
            continue;
          }
          ptxs.push(decodeProposalTransaction(a.bytes));
        }
      }
    }
    ptxs = ptxs.filter((t) => t.proposal === proposal).sort((a, b) => a.optionIndex - b.optionIndex || a.transactionIndex - b.transactionIndex);
    let instructions = 0;
    let moves = 0;
    for (const t of ptxs) {
      for (const l of ptxLines(t)) say(l);
      instructions += t.instructions.length;
      moves += movesOf(t.instructions).moves.length;
    }
    say(`REALMS proposal=${proposal} transactions=${ptxs.length} instructions=${instructions} moves-read=${moves} not-read=${instructions - moves}`);
    return true;
  } catch (e) {
    say(`REALMS stopped: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
