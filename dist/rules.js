"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SHARED_PROGRAMS = exports.RULES_BASE = exports.RULES_AS_BUILT = void 0;
exports.weakCouncilReasons = weakCouncilReasons;
exports.describeChange = describeChange;
exports.evaluateSolana = evaluateSolana;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const curve_1 = require("./curve");
const decode_1 = require("./decode");
/** The rule set as the hosted watch ran it at the commit this repository was cut from. */
exports.RULES_AS_BUILT = { squadsProposals: true, nonceAdvance: true, onePerProposal: true };
/** The program, mint, multisig config and nonce setup rules only. */
exports.RULES_BASE = { squadsProposals: false, nonceAdvance: false, onePerProposal: true };
/** Programs every Solana wallet calls; the nonce rule never treats one as a team's own target. */
exports.SHARED_PROGRAMS = new Set(Object.values(decode_1.PROGRAMS));
/**
 * Why a multisig's settings are weak, [] when they are not. `few`: no time lock, and one approval or FEWER than half of the
 * voting members can act. `authority`: the config authority is a real key (on the curve), so one wallet can change it alone.
 * `waitFloor` (seconds, `--wait-floor`, default 0): a time lock under it counts as none, so a council whose wait is one
 * second is judged like one with no wait. With 0, only a time lock of exactly 0 counts, as before.
 */
function weakCouncilReasons(c, waitFloor = 0) {
    const out = [];
    const noRealWait = c.timeLock === 0 || c.timeLock < waitFloor;
    if (noRealWait && c.threshold >= 1 && (c.threshold === 1 || c.threshold * 2 < c.voters))
        out.push('few');
    if (c.configAuthority !== null && (0, curve_1.isOnCurve)(c.configAuthority) === true)
        out.push('authority');
    return out;
}
const SUMMARY_MAX = 200;
const clip = (s) => (s.length <= SUMMARY_MAX ? s : `${s.slice(0, SUMMARY_MAX - 3)}...`);
const NOT_RISKY = new Set(['SetRentCollector', 'RemoveSpendingLimit']);
const MINT_NOT_AUTHORITIES = new Set(['AccountOwner', 'CloseAccount']);
const NONE = 'none';
function describeChange(c) {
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
function powerOf(ix) {
    let d;
    try {
        d = (0, decode_1.decodeInstruction)(ix);
    }
    catch {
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
function evaluateSolana(input) {
    const { watched, options } = input;
    const programByData = new Map(watched.programs.map((p) => [p.programData, p.program]));
    const programs = new Set(watched.programs.map((p) => p.program));
    const mints = new Set(watched.mints);
    const multisigs = new Set(watched.multisigs);
    const council = new Set(watched.councilKeys);
    const events = [];
    const seen = [];
    const fired = new Set(input.firedNonces);
    const firedNow = [];
    const malformed = [];
    const looked = new Set(input.seen);
    const flagged = new Map(input.flaggedProposals ?? []);
    const flaggedNow = [];
    const nonceTargets = new Set([...multisigs, ...programs, ...programByData.keys()].filter((k) => !exports.SHARED_PROGRAMS.has(k)));
    const push = (tx, index, kind, alertId, fields, key) => {
        events.push({ key: key ?? `sol|${kind}|${tx.signature}|${index}`, kind, alertId, signature: tx.signature, slot: tx.slot, instructionIndex: index, fields });
    };
    let txFlags = [];
    let txProposals = [];
    let txApprovals = [];
    const nonceByCouncil = (tx, index, nonceAccount, authority) => {
        if (!council.has(authority) || fired.has(nonceAccount))
            return;
        fired.add(nonceAccount);
        firedNow.push(nonceAccount);
        push(tx, index, 'SOL_NONCE_ACCOUNT_BY_COUNCIL', 'SA-205', { nonceAccount, authority }, `sol|SOL_NONCE_ACCOUNT_BY_COUNCIL|${nonceAccount}`);
    };
    const apply = (tx, index, d) => {
        switch (d.kind) {
            case 'LoaderSetAuthority': {
                const program = programByData.get(d.target);
                if (program !== undefined)
                    push(tx, index, 'SOL_UPGRADE_AUTHORITY_CHANGED', 'SA-201', { program, from: d.currentAuthority, to: d.newAuthority ?? NONE });
                return;
            }
            case 'LoaderUpgrade':
                if (programs.has(d.program))
                    push(tx, index, 'SOL_PROGRAM_UPGRADED', 'SA-202', { program: d.program, authority: d.authority });
                return;
            case 'TokenSetAuthority':
                if (mints.has(d.account) && !MINT_NOT_AUTHORITIES.has(d.authorityType))
                    push(tx, index, 'SOL_MINT_AUTHORITY_CHANGED', 'SA-203', { mint: d.account, authorityType: d.authorityType, from: d.currentAuthority, to: d.newAuthority ?? NONE, tokenProgram: d.program });
                return;
            case 'SquadsConfig':
                if (multisigs.has(d.multisig))
                    push(tx, index, 'SOL_SQUADS_CONFIG_CHANGED', 'SA-204', { multisig: d.multisig, change: describeChange(d.change), what: d.change.what, configAuthority: d.configAuthority });
                return;
            case 'SquadsConfigTransactionExecute':
                if (multisigs.has(d.multisig))
                    push(tx, index, 'SOL_SQUADS_CONFIG_CHANGED', 'SA-204', { multisig: d.multisig, change: `a config transaction was executed, read the changes from ${d.transaction}`, what: 'ExecutedConfigTransaction', configTransaction: d.transaction });
                return;
            case 'NonceInitialize':
            case 'NonceAuthorize':
                nonceByCouncil(tx, index, d.nonceAccount, d.newAuthority);
                return;
            case 'SquadsConfigProposal': {
                if (!multisigs.has(d.multisig))
                    return;
                const change = d.actions.map(describeChange).join('; ');
                const risky = d.actions.some((a) => !NOT_RISKY.has(a.what));
                push(tx, index, 'SOL_SQUADS_CONFIG_PROPOSED', 'SA-204', { multisig: d.multisig, change, creator: d.creator, transaction: d.transaction, what: d.actions.map((a) => a.what).join(','), risky: String(risky) });
                if (risky)
                    txFlags.push({ multisig: d.multisig, summary: clip(change) });
                return;
            }
            case 'SquadsVaultProposal': {
                if (!multisigs.has(d.multisig))
                    return;
                const powers = d.instructions.map(powerOf).filter((p) => p !== null);
                if (powers.length === 0)
                    return;
                const change = powers.join('; ');
                push(tx, index, 'SOL_SQUADS_VAULT_PROPOSED', 'SA-204', { multisig: d.multisig, change, creator: d.creator, transaction: d.transaction, vault: String(d.vaultIndex), risky: 'true', lookupAccounts: String(d.lookupAccounts) });
                txFlags.push({ multisig: d.multisig, summary: clip(change) });
                return;
            }
            case 'SquadsProposalCreate':
                if (multisigs.has(d.multisig))
                    txProposals.push({ multisig: d.multisig, proposal: d.proposal });
                return;
            case 'SquadsProposalApprove':
                if (multisigs.has(d.multisig))
                    txApprovals.push({ index, multisig: d.multisig, member: d.member, proposal: d.proposal });
                return;
            default:
                return;
        }
    };
    const nonceUsed = (tx) => {
        const first = tx.instructions[0];
        if (first === undefined)
            return;
        let d;
        try {
            d = (0, decode_1.decodeInstruction)(first);
        }
        catch {
            return;
        }
        if (d.kind !== 'NonceAdvance')
            return;
        let target;
        for (const ix of tx.instructions) {
            target = [ix.programId, ...ix.accounts].find((k) => nonceTargets.has(k));
            if (target !== undefined)
                break;
        }
        if (target === undefined)
            return;
        if (!multisigs.has(target)) {
            // A watched multisig named anywhere counts. A program or programdata counts only when an upgradeable-loader
            // instruction of this same transaction names it: a third party's nonce transaction that only CALLS a watched
            // program (a swap through it, say) is ordinary use, not a change to the program.
            const multisig = tx.instructions.flatMap((ix) => [ix.programId, ...ix.accounts]).find((k) => nonceTargets.has(k) && multisigs.has(k));
            if (multisig !== undefined)
                target = multisig;
            else {
                const changed = tx.instructions
                    .filter((ix) => ix.programId === decode_1.PROGRAMS.loaderV3)
                    .flatMap((ix) => ix.accounts)
                    .find((k) => nonceTargets.has(k) && (programs.has(k) || programByData.has(k)));
                if (changed === undefined)
                    return;
                target = changed;
            }
        }
        push(tx, 0, 'SOL_NONCE_TX_ON_WATCHED', 'SA-596', { nonceAccount: d.nonceAccount, authority: d.authority, target }, `sol|SOL_NONCE_TX_ON_WATCHED|${tx.signature}`);
    };
    for (const tx of input.transactions) {
        if (looked.has(tx.signature))
            continue;
        looked.add(tx.signature);
        seen.push(tx.signature);
        if (!tx.success)
            continue;
        txFlags = [];
        txProposals = [];
        txApprovals = [];
        tx.instructions.forEach((ix, index) => {
            let d;
            try {
                d = (0, decode_1.decodeInstruction)(ix, { squadsProposals: options.squadsProposals, ...(options.lookupTables ? { lookupTables: options.lookupTables } : {}) });
            }
            catch (e) {
                if (e instanceof decode_1.SolDecodeError && e.code === 'MALFORMED')
                    malformed.push({ signature: tx.signature, instructionIndex: index, programId: ix.programId, detail: e.detail });
                else if (!(e instanceof decode_1.SolDecodeError))
                    throw e;
                return;
            }
            apply(tx, index, d);
        });
        if (options.squadsProposals) {
            const createdHere = new Set();
            for (const p of txProposals) {
                const f = txFlags.find((x) => x.multisig === p.multisig);
                if (f === undefined || flagged.has(p.proposal))
                    continue;
                flagged.set(p.proposal, f.summary);
                flaggedNow.push([p.proposal, f.summary]);
                createdHere.add(p.proposal);
            }
            for (const a of options.onePerProposal ? [] : txApprovals) {
                const change = flagged.get(a.proposal);
                if (change === undefined || createdHere.has(a.proposal))
                    continue;
                push(tx, a.index, 'SOL_SQUADS_FLAGGED_APPROVED', 'SA-204', { member: a.member, proposal: a.proposal, multisig: a.multisig, change });
            }
        }
        if (options.nonceAdvance)
            nonceUsed(tx);
    }
    return { events, seen, firedNonces: firedNow, malformed, flaggedProposals: flaggedNow };
}
