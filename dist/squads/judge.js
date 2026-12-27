"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ORDERS_MAX = exports.ownSettings = exports.handedOver = exports.weakCouncil = exports.worst = void 0;
exports.settingsChange = settingsChange;
exports.newVoters = newVoters;
exports.settingsChanges = settingsChanges;
exports.settingsOf = settingsOf;
exports.judgeInstruction = judgeInstruction;
exports.judgeInstructions = judgeInstructions;
exports.judgeTogether = judgeTogether;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const base58_1 = require("../base58");
const decode_1 = require("../decode");
const rules_1 = require("../rules");
const state_1 = require("./state");
const ORDER = ['high', 'not-judged', 'review', 'low'];
const worst = (risks) => ORDER.find((r) => risks.includes(r)) ?? 'not-judged';
exports.worst = worst;
const change = (code, risk, detail = {}) => ({ code, risk, detail });
/**
 * The approvals a council needs after `threshold` was asked for. Squads v3 lowers a number above its members to the number of
 * members, both when it is set and when a member goes (squads-mpl lib.rs `change_threshold`, `remove_member`), so a 2 of 2 that
 * loses a member is a 1 of 1. Squads v4 refuses such a change (`Multisig::invariant`), so the number stays as asked.
 */
const approvals = (threshold, c) => (c.squads === 'v3' ? Math.min(threshold, Math.max(1, c.voters.length)) : threshold);
/** One change of settings, seen from the settings before it. */
function settingsChange(a, now) {
    switch (a.what) {
        case 'ChangeThreshold': {
            const to = approvals(a.threshold, now);
            return change('threshold', to < now.threshold ? 'high' : 'review', { from: now.threshold, to });
        }
        case 'SetTimeLock':
            return change('time-lock', a.timeLock < now.timeLock || a.timeLock === 0 ? 'high' : 'review', { from: now.timeLock, to: a.timeLock });
        case 'AddMember':
            return change('member-add', 'review', { member: a.member });
        case 'RemoveMember':
            return change('member-remove', 'review', { member: a.member });
        case 'SetConfigAuthority':
            return a.configAuthority === decode_1.PROGRAMS.system ? change('config-authority-removed', 'review') : change('config-authority', 'high', { to: a.configAuthority });
        case 'SetRentCollector':
            return change('rent-collector', 'review', { to: a.rentCollector });
        case 'AddSpendingLimit':
            return change('spending-limit-add', 'high', { mint: a.mint, amount: a.amount.toString(), period: a.period, vault: a.vaultIndex, members: a.members.length, destinations: a.destinations.length });
        case 'RemoveSpendingLimit':
            return change('spending-limit-remove', 'low', { limit: a.spendingLimit });
    }
}
/** The council after one change. A member added without the Vote permission is not a voter; one added twice counts once. */
function after(a, c) {
    switch (a.what) {
        case 'ChangeThreshold':
            return { ...c, threshold: approvals(a.threshold, c) };
        case 'SetTimeLock':
            return { ...c, timeLock: a.timeLock };
        case 'AddMember':
            return (a.permissions & 2) !== 0 && !c.voters.includes(a.member) ? { ...c, voters: [...c.voters, a.member] } : c;
        case 'RemoveMember': {
            const left = { ...c, voters: c.voters.filter((v) => v !== a.member) };
            return { ...left, threshold: approvals(left.threshold, left) };
        }
        default:
            return c;
    }
}
/** Weak by the rule `check multisig` calls `few`: no real wait, and one approval or fewer than half of the voters can act. */
const weakCouncil = (c, waitFloor) => (0, rules_1.weakCouncilReasons)({ threshold: c.threshold, timeLock: c.timeLock, voters: c.voters.length, members: c.members, configAuthority: null }, waitFloor).includes('few');
exports.weakCouncil = weakCouncil;
/** How many of the voters a change leaves are not voters today. */
function newVoters(end, now) {
    const today = new Set(now.voters);
    return new Set(end.voters.filter((v) => !today.has(v))).size;
}
/**
 * The new voters are enough to approve on their own, so the multisig changes hands however strong its numbers stay. A waiting
 * time does not help: the council that could step in during it is the new one.
 */
const handedOver = (end, now) => end.threshold >= 1 && newVoters(end, now) >= end.threshold;
exports.handedOver = handedOver;
const isCouncilChange = (a) => a.what === 'ChangeThreshold' || a.what === 'SetTimeLock' || a.what === 'AddMember' || a.what === 'RemoveMember';
const COUNCIL_CODES = ['threshold', 'time-lock', 'member-add', 'member-remove'];
/** A council a change must not leave without a high mark. */
const badEnd = (end, now, waitFloor) => (0, exports.weakCouncil)(end, waitFloor) || (0, exports.handedOver)(end, now);
/** The last council step of a change that ends badly: high, with the council it leaves and why (`weak`, `new-voters`). */
const markEnd = (c, end, now, waitFloor, extra = {}) => ({
    ...c,
    risk: 'high',
    detail: { ...c.detail, 'leaves-threshold': end.threshold, 'leaves-voters': end.voters.length, 'leaves-time-lock': end.timeLock, weak: (0, exports.weakCouncil)(end, waitFloor) ? 'yes' : 'no', ...((0, exports.handedOver)(end, now) ? { 'new-voters': newVoters(end, now) } : {}), ...extra },
});
/** The changes of settings of one proposal, in order. When they end badly, the last one that touches the council says so. */
function settingsChanges(actions, now, waitFloor) {
    let c = now;
    const out = actions.map((a) => {
        const one = settingsChange(a, c);
        c = after(a, c);
        return one;
    });
    const last = actions.map(isCouncilChange).lastIndexOf(true);
    if (last >= 0 && badEnd(c, now, waitFloor))
        out[last] = markEnd(out[last], c, now, waitFloor);
    return out;
}
const sha = (name) => (0, node_crypto_1.createHash)('sha256').update(`global:${name}`).digest().subarray(0, 8).toString('hex');
const V4_LIMITS = new Map([
    [sha('multisig_add_spending_limit'), 'add'],
    [sha('multisig_remove_spending_limit'), 'remove'],
]);
const V3_SETTINGS = new Map(['add_member', 'remove_member', 'change_threshold', 'add_member_and_change_threshold', 'remove_member_and_change_threshold'].map((n) => [sha(n), n]));
const PERIODS = ['OneTime', 'Day', 'Week', 'Month'];
const ALL_PERMISSIONS = 7;
/** A Squads v3 change of settings (squads-mpl lib.rs): the multisig is account 0, a key and then a u16 threshold are the data. */
function v3Settings(ix) {
    const d = Buffer.from(ix.data);
    const name = V3_SETTINGS.get(d.subarray(0, 8).toString('hex'));
    if (name === undefined)
        return null;
    const hasMember = name !== 'change_threshold';
    const at = hasMember ? 40 : 8;
    const hasThreshold = name.endsWith('threshold');
    if (d.length < at + (hasThreshold ? 2 : 0))
        return null;
    const out = [];
    if (hasMember) {
        const member = (0, base58_1.base58Encode)(Uint8Array.from(d.subarray(8, 40)));
        out.push(name.startsWith('add') ? { what: 'AddMember', member, permissions: ALL_PERMISSIONS } : { what: 'RemoveMember', member });
    }
    if (hasThreshold)
        out.push({ what: 'ChangeThreshold', threshold: d.readUInt16LE(at) });
    return out;
}
/** multisig_add_spending_limit and multisig_remove_spending_limit (v4), sent by a config authority: MultisigAddSpendingLimitArgs. */
function v4Limit(ix) {
    const d = Buffer.from(ix.data);
    const which = V4_LIMITS.get(d.subarray(0, 8).toString('hex'));
    if (which === undefined)
        return null;
    if (which === 'remove')
        return ix.accounts[2] === undefined ? null : { what: 'RemoveSpendingLimit', spendingLimit: ix.accounts[2] };
    let at = 40;
    if (d.length < at + 46)
        return null;
    const vaultIndex = d[at];
    const mint = (0, base58_1.base58Encode)(Uint8Array.from(d.subarray(at + 1, at + 33)));
    const amount = d.readBigUInt64LE(at + 33);
    const period = PERIODS[d[at + 41]];
    at += 42;
    const lists = [];
    for (let l = 0; l < 2; l += 1) {
        if (d.length < at + 4)
            return null;
        const n = d.readUInt32LE(at);
        at += 4;
        if (d.length < at + n * 32)
            return null;
        lists.push(Array.from({ length: n }, (_, i) => (0, base58_1.base58Encode)(Uint8Array.from(d.subarray(at + i * 32, at + i * 32 + 32)))));
        at += n * 32;
    }
    return period === undefined ? null : { what: 'AddSpendingLimit', vaultIndex, mint, amount, period, members: lists[0], destinations: lists[1] };
}
/** The change of settings an instruction makes to a multisig, and which multisig; null when it is not one. */
function settingsOf(ix) {
    const multisig = ix.accounts[0];
    if (multisig === undefined)
        return null;
    if (ix.programId === state_1.SQUADS_V3) {
        const actions = v3Settings(ix);
        return actions === null ? null : { multisig, actions };
    }
    if (ix.programId !== decode_1.PROGRAMS.squadsV4)
        return null;
    const limit = v4Limit(ix);
    if (limit !== null)
        return { multisig, actions: [limit] };
    try {
        const d = (0, decode_1.decodeInstruction)(ix);
        return d.kind === 'SquadsConfig' ? { multisig: d.multisig, actions: [d.change] } : null;
    }
    catch (e) {
        if (e instanceof decode_1.SolDecodeError)
            return null;
        throw e;
    }
}
const VERIFY_PROGRAM = 'verifycLy8mB96wd9wqq3WDXQwM4oU6r42Th37Db9fC';
const VERIFY_NAMES = new Set(['initialize', 'update', 'close', 'initialize_with_signer', 'update_with_signer', 'close_with_signer'].map(sha));
/**
 * Compute Budget data by its first byte, with its exact length (compute-budget-interface). The program does nothing itself
 * ("Do nothing, compute budget instructions handled by the runtime", agave programs/compute-budget/src/lib.rs), and inside a
 * proposal the runtime does not look at it either.
 */
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const COMPUTE_BUDGET_LENGTHS = { 1: 5, 2: 5, 3: 9, 4: 5 };
const ASSOCIATED_TOKEN = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/** Payments, and the routine account that a payment opens. Null when the instruction is neither. */
function payment(ix) {
    const d = Buffer.from(ix.data);
    const to = ix.accounts[1];
    if (ix.programId === decode_1.PROGRAMS.system)
        return d.length === 12 && d.readUInt32LE(0) === 2 && to !== undefined ? change('sol-transfer', 'review', { to, lamports: d.readBigUInt64LE(4).toString() }) : null;
    if (ix.programId === decode_1.PROGRAMS.splToken || ix.programId === decode_1.PROGRAMS.token2022) {
        if (d[0] === 3 && d.length === 9 && to !== undefined)
            return change('token-transfer', 'review', { to, amount: d.readBigUInt64LE(1).toString() });
        if (d[0] === 12 && d.length === 10 && to !== undefined && ix.accounts[2] !== undefined)
            return change('token-transfer', 'review', { to: ix.accounts[2], amount: d.readBigUInt64LE(1).toString(), mint: to, decimals: d[9] });
        return null;
    }
    if (ix.programId === ASSOCIATED_TOKEN && (d.length === 0 || (d.length === 1 && d[0] <= 1)) && ix.accounts[2] !== undefined && ix.accounts[3] !== undefined)
        return change('token-account-open', 'low', { owner: ix.accounts[2], mint: ix.accounts[3] });
    return null;
}
function decoded(d, ix) {
    switch (d.kind) {
        case 'LoaderUpgrade':
            return change('program-upgrade', 'high', { program: d.program, buffer: d.buffer });
        case 'LoaderSetAuthority':
            return change('upgrade-authority', 'high', { target: d.target, to: d.newAuthority });
        case 'TokenSetAuthority':
            return change('token-authority', 'high', { account: d.account, type: d.authorityType, to: d.newAuthority });
        case 'TokenApprove':
            return change('token-approve', 'high', { delegate: d.delegate, amount: d.amount.toString() });
        case 'TokenRevoke':
            return change('token-revoke', 'low', { source: d.source });
        case 'NonceInitialize':
        case 'NonceAuthorize':
            return change('nonce-authority', 'high', { nonce: d.nonceAccount, to: d.newAuthority });
        case 'NonceAdvance':
            return change('nonce-advance', 'review', { nonce: d.nonceAccount });
        case 'SystemAssign':
            return change('account-owner', 'high', { account: d.account, to: d.owner });
        case 'StakeAuthorize':
            return change('stake-authority', 'high', { stake: d.stakeAccount, role: d.role, to: d.newAuthority });
        case 'StakeSetLockup':
            return change('stake-lockup', 'high', { stake: d.stakeAccount, custodian: d.custodian });
        case 'StakeWithdraw':
            return change('stake-withdraw', 'review', { stake: d.stakeAccount, to: d.to, lamports: d.lamports.toString() });
        default:
            return change('not-judged', 'not-judged', { program: ix.programId });
    }
}
/** What one instruction does when the multisig's vault signs it. Changes of this multisig's own settings are judged by `judgeInstructions`. */
function judgeInstruction(ix) {
    const paid = payment(ix);
    if (paid !== null)
        return paid;
    if (ix.programId === VERIFY_PROGRAM && VERIFY_NAMES.has(Buffer.from(ix.data.subarray(0, 8)).toString('hex')))
        return change('verified-build-record', 'low');
    if (ix.programId === COMPUTE_BUDGET && ix.accounts.length === 0 && ix.data.length > 0 && COMPUTE_BUDGET_LENGTHS[ix.data[0]] === ix.data.length)
        return change('compute-budget', 'low');
    const other = settingsOf(ix);
    if (other !== null)
        return change('other-multisig', 'high', { multisig: other.multisig, change: other.actions.map((a) => a.what).join('+') });
    try {
        return decoded((0, decode_1.decodeInstruction)(ix), ix);
    }
    catch (e) {
        if (e instanceof decode_1.SolDecodeError)
            return change('not-judged', 'not-judged', { program: ix.programId });
        throw e;
    }
}
/** The changes of this multisig's own settings among a transaction's instructions, in order. */
const ownSettings = (ixs, multisig) => ixs.flatMap((ix) => {
    const s = settingsOf(ix);
    return s !== null && s.multisig === multisig ? [...s.actions] : [];
});
exports.ownSettings = ownSettings;
/** Every instruction of one transaction, in order. Changes of this multisig's own settings are judged as one list. */
function judgeInstructions(ixs, multisig, now, waitFloor) {
    const own = settingsChanges((0, exports.ownSettings)(ixs, multisig), now, waitFloor);
    let n = 0;
    return ixs.flatMap((ix) => {
        const s = settingsOf(ix);
        if (s === null || s.multisig !== multisig)
            return [judgeInstruction(ix)];
        n += s.actions.length;
        return own.slice(n - s.actions.length, n);
    });
}
/** How many councils are looked at before the answer is "not every order was tried". */
exports.ORDERS_MAX = 20_000;
/**
 * For each proposal, whether it can end badly (`badEnd`) when it runs together with any of the others that wait, in any order:
 * the council that leaves, null when none does, or 'too-many' when there are more orders than ORDERS_MAX. One search answers
 * for all of them: a bad council counts against every proposal that ran before it.
 */
function badTogether(items, now, waitFloor) {
    const out = items.map(() => null);
    const touching = items.map((_, j) => j).filter((j) => items[j].actions.some(isCouncilChange));
    const vaults = touching.filter((j) => !items[j].isConfig);
    const run = (j, c) => items[j].actions.reduce((x, a) => after(a, x), c);
    // Only a voter that some change names can come or go, so a council is told from another by those alone.
    const named = [...new Set(items.flatMap((w) => w.actions.flatMap((a) => (a.what === 'AddMember' || a.what === 'RemoveMember' ? [a.member] : []))))];
    const voting = (c) => {
        const has = new Set(c.voters);
        return named.map((k) => (has.has(k) ? '1' : '0')).join('');
    };
    const seen = new Set();
    // Depth first, over which proposals have run and the council they left. The same two give the same rest, so each is met once.
    const stack = [
        { first: -1, council: now, left: vaults },
        ...touching.filter((j) => items[j].isConfig).map((j) => ({ first: j, council: run(j, now), left: vaults })),
    ];
    while (stack.length > 0) {
        const s = stack.pop();
        const id = `${s.first}|${s.left.join(',')}|${s.council.threshold}|${s.council.timeLock}|${voting(s.council)}`;
        if (seen.has(id))
            continue;
        seen.add(id);
        if (badEnd(s.council, now, waitFloor)) {
            for (const j of touching)
                if (out[j] === null && (j === s.first || (!items[j].isConfig && !s.left.includes(j))))
                    out[j] = s.council;
            if (touching.every((j) => out[j] !== null))
                return out;
        }
        if (seen.size > exports.ORDERS_MAX)
            return out.map((o, j) => (o === null && touching.includes(j) ? 'too-many' : o));
        for (const j of s.left)
            stack.push({ first: s.first, council: run(j, s.council), left: s.left.filter((x) => x !== j) });
    }
    return out;
}
/** The waiting proposals' changes again, with a high mark on each one that only becomes dangerous together with others that wait. */
function judgeTogether(items, now, waitFloor) {
    const ends = items.filter((w) => w.actions.some(isCouncilChange)).length < 2 ? items.map(() => null) : badTogether(items, now, waitFloor);
    return items.map((it, i) => {
        const out = [...it.changes];
        const last = out.map((c) => COUNCIL_CODES.includes(c.code)).lastIndexOf(true);
        const end = ends[i];
        if (last < 0 || end === null || 'leaves-threshold' in out[last].detail)
            return out;
        if (end === 'too-many')
            out[last] = { ...out[last], risk: 'high', detail: { ...out[last].detail, together: 'not-every-order-tried' } };
        else
            out[last] = markEnd(out[last], end, now, waitFloor, { together: 'yes' });
        return out;
    });
}
