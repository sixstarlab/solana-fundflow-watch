"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ptxLines = ptxLines;
exports.proposalTransactionAddress = proposalTransactionAddress;
exports.realmsProposal = realmsProposal;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const base58_1 = require("../base58");
const curve_1 = require("../curve");
const rpc_1 = require("../rpc");
const layout_1 = require("../realms/layout");
const moves_1 = require("../realms/moves");
const head16 = (b) => Buffer.from(b.subarray(0, 16)).toString('hex');
function ptxLines(t) {
    const out = [`PTX option=${t.optionIndex} tx=${t.transactionIndex} executed=${(0, rpc_1.iso)(t.executedAt)} status=${t.status} instructions=${t.instructions.length}`];
    t.instructions.forEach((ix, i) => {
        const r = (0, moves_1.movesOf)([ix]);
        out.push(`IX tx=${t.transactionIndex} ix=${i} program=${ix.programId} data-bytes=${ix.data.length} data-head=${head16(ix.data)} moves-read=${r.moves.length} unread=${r.unread}`);
        for (const m of r.moves)
            out.push(`MOVE tx=${t.transactionIndex} ix=${i} ${(0, moves_1.moveWords)(m)}`);
        if (r.moves.length === 0)
            out.push(`MOVE tx=${t.transactionIndex} ix=${i} not read`);
        ix.accounts.forEach((a, j) => out.push(`ACCT tx=${t.transactionIndex} ix=${i} ${j} ${a.pubkey} signer=${a.isSigner ? 'yes' : 'no'} writable=${a.isWritable ? 'yes' : 'no'}`));
    });
    return out;
}
/** The address of a proposal transaction: ["governance", proposal, option u8, index u16 little-endian]. */
function proposalTransactionAddress(program, proposal, option, index) {
    const p = (0, base58_1.base58Decode)(proposal);
    if (p === undefined || p.length !== 32)
        throw new Error(`not an address: ${proposal}`);
    return (0, curve_1.findProgramAddress)([Buffer.from('governance'), p, Uint8Array.of(option), Uint8Array.of(index & 0xff, index >> 8)], program).address;
}
async function realmsProposal(proposal, io) {
    const { rpc, say } = io;
    try {
        const acct = await (0, rpc_1.accountBytes)(rpc, proposal);
        if (!acct)
            throw new Error(`the proposal ${proposal} did not read`);
        const p = (0, layout_1.decodeProposal)(acct.bytes);
        say(`PROPOSAL ${proposal} owner=${acct.owner} name=${JSON.stringify(p.name)} state=${p.state} drafted=${(0, rpc_1.iso)(p.draftAt)} voting-completed=${(0, rpc_1.iso)(p.votingCompletedAt)} executing=${(0, rpc_1.iso)(p.executingAt)}`);
        let ptxs = [];
        let missing = 0;
        try {
            const filters = [{ memcmp: { offset: 0, bytes: (0, base58_1.base58Encode)(Uint8Array.of(layout_1.ACCOUNT_TYPE.proposalTransactionV2)) } }, { memcmp: { offset: 1, bytes: proposal } }];
            const list = await rpc('getProgramAccounts', [acct.owner, { encoding: 'base64', commitment: 'confirmed', filters }]);
            if (!Array.isArray(list))
                throw new Error('answered no list');
            for (const row of list) {
                if (row.account?.owner !== acct.owner || typeof row.account.data?.[0] !== 'string')
                    throw new Error('a row is not an account of the program');
                ptxs.push((0, layout_1.decodeProposalTransaction)(Buffer.from(row.account.data[0], 'base64')));
            }
            say(`PTX-SOURCE listed accounts=${ptxs.length}`);
            for (const [option, o] of p.options.entries()) {
                const n = ptxs.filter((t) => t.proposal === proposal && t.optionIndex === option).length;
                if (n !== o.transactions)
                    throw new Error(`the list holds ${n} transaction(s) for option ${option}, the proposal says ${o.transactions}`);
            }
        }
        catch (e) {
            say(`PTX-SOURCE derived (the filtered list did not read: ${e instanceof Error ? e.message : String(e)})`);
            ptxs = [];
            for (const [option, o] of p.options.entries()) {
                let found = 0;
                for (let i = 0; i < o.nextIndex; i += 1) {
                    const address = proposalTransactionAddress(acct.owner, proposal, option, i);
                    const a = await (0, rpc_1.accountBytes)(rpc, address);
                    if (!a || a.owner !== acct.owner) {
                        say(`PTX option=${option} tx=${i} address=${address} not found`);
                        continue;
                    }
                    ptxs.push((0, layout_1.decodeProposalTransaction)(a.bytes));
                    found += 1;
                }
                // A transaction removed from the proposal leaves its index unused, so only fewer than the proposal holds is missing.
                if (found < o.transactions)
                    missing += o.transactions - found;
            }
        }
        ptxs = ptxs.filter((t) => t.proposal === proposal).sort((a, b) => a.optionIndex - b.optionIndex || a.transactionIndex - b.transactionIndex);
        let instructions = 0;
        let moves = 0;
        for (const t of ptxs) {
            for (const l of ptxLines(t))
                say(l);
            instructions += t.instructions.length;
            moves += (0, moves_1.movesOf)(t.instructions).moves.length;
        }
        say(`REALMS proposal=${proposal} transactions=${ptxs.length} instructions=${instructions} moves-read=${moves} not-read=${instructions - moves}${missing > 0 ? ` missing=${missing}` : ''}`);
        return missing > 0 ? 2 : 0;
    }
    catch (e) {
        say(`REALMS stopped: ${e instanceof Error ? e.message : String(e)}`);
        return 2;
    }
}
