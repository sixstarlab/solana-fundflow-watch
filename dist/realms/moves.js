"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.movesOf = movesOf;
exports.moveWords = moveWords;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const decode_1 = require("../decode");
const layout_1 = require("./layout");
const signed = (ix, i) => (ix.accounts[i]?.isSigner ? ix.accounts[i].pubkey : null);
const at = (ix, i) => ix.accounts[i]?.pubkey ?? null;
function systemMove(ix) {
    const r = new layout_1.BorshReader(ix.data, 'system');
    if (r.u32('tag') !== 2)
        return null;
    const lamports = r.u64('lamports');
    const from = signed(ix, 0);
    const to = at(ix, 1);
    return from !== null && to !== null ? { kind: 'sol', from, to, lamports } : null;
}
function tokenMove(ix, program) {
    const r = new layout_1.BorshReader(ix.data, program);
    const tag = r.u8('tag');
    const source = at(ix, 0);
    if (source === null)
        return null;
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
function controlMove(ix) {
    let d;
    try {
        d = (0, decode_1.decodeInstruction)({ programId: ix.programId, accounts: ix.accounts.map((a) => a.pubkey), data: ix.data });
    }
    catch (e) {
        if (e instanceof decode_1.SolDecodeError)
            return null;
        throw e;
    }
    const signs = (k) => ix.accounts.some((a) => a.pubkey === k && a.isSigner);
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
function movesOf(instructions) {
    const moves = [];
    let unread = 0;
    for (const ix of instructions) {
        let m = null;
        try {
            if (ix.programId === decode_1.PROGRAMS.system)
                m = systemMove(ix);
            else if (ix.programId === decode_1.PROGRAMS.splToken)
                m = tokenMove(ix, 'spl-token');
            else if (ix.programId === decode_1.PROGRAMS.token2022)
                m = tokenMove(ix, 'token-2022');
            if (m === null)
                m = controlMove(ix);
        }
        catch (e) {
            if (!(e instanceof layout_1.RealmsLayoutError))
                throw e;
            m = null;
        }
        if (m)
            moves.push(m);
        else
            unread += 1;
    }
    return { moves, unread };
}
/** One move as plain fields for a printed line. */
function moveWords(m) {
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
