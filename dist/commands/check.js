"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.multisigLine = void 0;
exports.readMultisig = readMultisig;
exports.checkMultisigs = checkMultisigs;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const curve_1 = require("../curve");
const decode_1 = require("../decode");
const keySafety_1 = require("../keySafety");
const rpc_1 = require("../rpc");
const rules_1 = require("../rules");
const drift_1 = require("./drift");
const program_1 = require("./program");
/**
 * A v4 config authority that is a program address is followed the way `check program` follows it (readControl): to another
 * Squads multisig, a DAO, or nothing it can prove. It is weak when check program would call that path weak or unproven.
 */
async function programAddressAuthorityWeak(rpc, multisig, waitFloor) {
    const r = await (0, program_1.readControl)(rpc, multisig);
    const cfg = r && r.root.kind === 'multisig' ? r.root.configAuthority ?? null : null;
    return cfg === null ? true : (0, keySafety_1.isWeakControl)((0, keySafety_1.gradeOf)(cfg), waitFloor);
}
/** A Squads v3 multisig as settings: every member votes, there is no time lock and no config authority. */
function squadsV3Config(owner, bytes) {
    if (owner !== program_1.SQUADS_V3_PROGRAM)
        return null;
    const v3 = (0, program_1.parseSquadsV3Ms)(bytes);
    return v3 ? { threshold: v3.threshold, voters: v3.members.length, members: v3.members.length, timeLock: 0, configAuthority: null } : null;
}
/** How many voters of a v4 or v3 multisig are program addresses (keySafety.ts `countProgramVoters`). */
function programVotersOf(bytes, v3) {
    if (v3)
        return (0, keySafety_1.countProgramVoters)((0, program_1.parseSquadsV3Ms)(bytes)?.members ?? []);
    const ms = (0, drift_1.parseMultisig)(bytes);
    return ms === null ? 0 : (0, keySafety_1.countProgramVoters)(ms.members.filter((_, i) => ms.votes[i] === true));
}
/** One multisig account's settings and why they are weak, [] when they are not; null when the account is not a Squads multisig. */
async function readMultisig(rpc, address, acct, waitFloor) {
    const bytes = Buffer.from(acct.bytes);
    const v4 = (0, decode_1.squadsMultisigConfig)(acct.owner, Uint8Array.from(bytes));
    const c = v4 ?? squadsV3Config(acct.owner, Uint8Array.from(bytes));
    if (c === null)
        return null;
    const weak = (0, rules_1.weakCouncilReasons)(c, waitFloor);
    // One rule with `check program` (AG CC439, 2026-12-20): the settings are also weak when check program would grade
    // them weak, so one key behind a time lock, two or three keys with no wait (or a wait under the floor), and a council
    // where fewer than half of the voters can act are flagged by both commands. The weak council rule alone missed the first two.
    if (!weak.includes('few') && (0, keySafety_1.isWeakControl)((0, keySafety_1.gradeOf)({ kind: 'multisig', threshold: c.threshold, voters: c.voters, timeLockSeconds: c.timeLock, configAuthority: null }), waitFloor))
        weak.unshift('few');
    if (v4 && c.configAuthority !== null && (0, curve_1.isOnCurve)(c.configAuthority) === false && (await programAddressAuthorityWeak(rpc, address, waitFloor)))
        weak.push('authority');
    // A voter that is a program address is not a separate key, so the count is not proven, as `check program` says (S4-1).
    if (programVotersOf(bytes, v4 === null) > 0)
        weak.push('program-voters');
    return { config: c, v3: v4 === null, weak };
}
/** The settings of one multisig as both commands print them. */
const multisigLine = (address, m) => `MULTISIG ${address} threshold=${m.config.threshold} voters=${m.config.voters} members=${m.config.members} time-lock=${m.config.timeLock}s config-authority=${m.config.configAuthority ?? 'none'} weak=${m.weak.length > 0 ? m.weak.join(',') : 'no'}${m.v3 ? ' squads=v3' : ''}`;
exports.multisigLine = multisigLine;
/**
 * `check multisig <address...>`: each Squads multisig's settings as they are NOW (v4, or v3 marked `squads=v3`), judged by the weak council rule
 * (rules.ts `weakCouncilReasons`) and by the grade `check program` gives the same settings (keySafety.ts `isWeakControl`). Result: 0 when every multisig read and none is weak, 1 when one is weak, 2 when one
 * could not be read (a read failure is never reported as healthy).
 */
async function checkMultisigs(addresses, io) {
    let weak = 0;
    let unread = 0;
    for (const a of addresses) {
        try {
            const acct = await (0, rpc_1.accountBytes)(io.rpc, a);
            const m = acct ? await readMultisig(io.rpc, a, acct, io.waitFloor ?? 0) : null;
            if (m === null) {
                unread += 1;
                io.say(`MULTISIG ${a} NOT-READ (${acct ? `owner ${acct.owner}, not a Squads v4 or v3 multisig` : 'no account'})`);
                continue;
            }
            if (m.weak.length > 0)
                weak += 1;
            io.say((0, exports.multisigLine)(a, m));
        }
        catch (e) {
            unread += 1;
            io.say(`MULTISIG ${a} NOT-READ (${e instanceof Error ? e.message : String(e)})`);
        }
    }
    io.say(`CHECK multisig: ${addresses.length} asked, ${addresses.length - unread} read, ${weak} weak, ${unread} not read`);
    return unread > 0 ? 2 : weak > 0 ? 1 : 0;
}
