"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WORST_CASE_READS = exports.LIMITS = exports.GOVERNANCE_PROGRAMS = exports.SQUADS_V3_PROGRAM = void 0;
exports.programDataAddress = programDataAddress;
exports.squadsV4VaultIndex = squadsV4VaultIndex;
exports.squadsV3AuthorityIndex = squadsV3AuthorityIndex;
exports.isNativeTreasuryOf = isNativeTreasuryOf;
exports.parseSquadsV3Ms = parseSquadsV3Ms;
exports.parseGovernanceTimes = parseGovernanceTimes;
exports.signaturesToRead = signaturesToRead;
exports.controllerIn = controllerIn;
exports.readControl = readControl;
exports.durationWords = durationWords;
exports.reasonOf = reasonOf;
exports.programVotersWords = programVotersWords;
exports.checkPrograms = checkPrograms;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const base58_1 = require("../base58");
const curve_1 = require("../curve");
const decode_1 = require("../decode");
const keySafety_1 = require("../keySafety");
const rpc_1 = require("../rpc");
const tx_1 = require("../tx");
const drift_1 = require("./drift");
/**
 * `check program <address>`: who can take control of a program (or of a multisig or wallet given directly), and how
 * hard that is. Read only, at most WORST_CASE_READS (38) reads per address:
 *   3   the address, its programdata, and the upgrade authority
 *   17  finding who controls an authority that is a program derived address: its signature list (up to 10 pages of
 *       1,000, back to its first use) + up to 6 transactions (the 2 oldest, then the 4 newest) + the controller's account
 *   18  the same once more for a Squads v4 multisig's config authority
 * Nothing deeper is read; a path that would need more says `unproven=yes`, and a SEARCH line says how far it went.
 *
 * A CONTROLLER IS PROVEN BY SEED DERIVATION ONLY, never by a name list:
 *   Squads v4 vault       ["multisig", multisig, "vault", index u8] under SQDS4ep65...
 *   Squads v3 authority   ["squad", multisig, index u32 LE, "authority"] under SMPLecH5...
 *   DAO native treasury   ["native-treasury", governance] under the program that owns the governance account, AND that
 *                         program must be one of GOVERNANCE_PROGRAMS. Seeds alone prove nothing: any program can sign
 *                         for addresses it derives, so a one-key program could otherwise pass as a DAO.
 * WHICH TRANSACTIONS ARE READ: a DAO treasury is named beside its governance account in the transaction that created
 * it, and a busy account's newest transactions are often unsolicited token drops. So the list is paged back to the
 * account's first use, and the TWO OLDEST are read first, then the newest four.
 *
 * Lines: PROGRAM, PATH (one per hop), CONTROL (the grade and a reason), or NOT-CHECKED when a read failed (exit 2).
 */
exports.SQUADS_V3_PROGRAM = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';
/**
 * The only SPL Governance deployments whose treasuries count as a DAO.
 *   GovER5   the default spl-governance instance (solana-program-library governance/README.md)
 *   dgov7    Drift DAO's own deployment (Realms registry public/realms/mainnet-beta.json, realm FVVXu18a)
 * The test instance is deliberately not listed.
 */
exports.GOVERNANCE_PROGRAMS = ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf'];
exports.LIMITS = { signaturePages: 10, pageSize: 1000, oldest: 2, newest: 4 };
const DISCOVERY_READS = exports.LIMITS.signaturePages + exports.LIMITS.oldest + exports.LIMITS.newest + 1;
exports.WORST_CASE_READS = 3 + DISCOVERY_READS + (1 + DISCOVERY_READS);
const LOADER = decode_1.PROGRAMS.loaderV3;
/** Loaders whose programs cannot be upgraded at all: no upgrade instruction exists for them. */
const FIXED_LOADERS = ['BPFLoader1111111111111111111111111111111111', 'BPFLoader2111111111111111111111111111111111'];
/** Built-in programs: only a validator software upgrade, adopted by the network, changes them. */
const NATIVE_LOADER = 'NativeLoader1111111111111111111111111111111';
const SQUADS_V3_MS_DISC = (0, node_crypto_1.createHash)('sha256').update('account:Ms').digest().subarray(0, 8);
const GOVERNANCE_V2_TYPES = [18, 19, 20, 21];
const SQUADS_V3_MAX_INDEX = 4;
const SQUADS_V4_MAX_VAULT = 4;
class ReadFailed extends Error {
}
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
async function readAccount(rpc, address) {
    const r = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
    if (!isRecord(r) || !('value' in r))
        throw new ReadFailed(`account ${address} answered no value`);
    const v = r.value;
    if (v === null)
        return null;
    if (!isRecord(v) || typeof v.owner !== 'string' || !Array.isArray(v.data) || typeof v.data[0] !== 'string')
        throw new ReadFailed(`account ${address} is not in the expected shape`);
    return { owner: v.owner, executable: v.executable === true, bytes: Buffer.from(v.data[0], 'base64') };
}
/** loader-v3 Program state: u32 2, then the programdata address. */
function programDataAddress(bytes) {
    if (bytes.length < 36 || Buffer.from(bytes).readUInt32LE(0) !== 2)
        return null;
    return (0, base58_1.base58Encode)(Uint8Array.from(bytes.subarray(4, 36)));
}
function pda(seeds, program) {
    const p = (0, base58_1.base58Decode)(program);
    if (!p || p.length !== 32)
        return null;
    for (let bump = 255; bump >= 0; bump -= 1) {
        const h = (0, node_crypto_1.createHash)('sha256');
        for (const s of seeds)
            h.update(s);
        const out = new Uint8Array(h.update(Uint8Array.of(bump)).update(p).update('ProgramDerivedAddress').digest());
        const a = (0, base58_1.base58Encode)(out);
        if ((0, curve_1.isOnCurve)(a) === false)
            return a;
    }
    return null;
}
const keyBytes = (a) => {
    const b = (0, base58_1.base58Decode)(a);
    return b && b.length === 32 ? b : null;
};
function squadsV4VaultIndex(multisig, vault) {
    const ms = keyBytes(multisig);
    if (!ms)
        return null;
    for (let i = 0; i <= SQUADS_V4_MAX_VAULT; i += 1)
        if (pda([Buffer.from('multisig'), ms, Buffer.from('vault'), Uint8Array.of(i)], decode_1.PROGRAMS.squadsV4) === vault)
            return i;
    return null;
}
function squadsV3AuthorityIndex(multisig, authority) {
    const ms = keyBytes(multisig);
    if (!ms)
        return null;
    for (let i = 0; i <= SQUADS_V3_MAX_INDEX; i += 1) {
        const idx = Buffer.alloc(4);
        idx.writeUInt32LE(i);
        if (pda([Buffer.from('squad'), ms, idx, Buffer.from('authority')], exports.SQUADS_V3_PROGRAM) === authority)
            return i;
    }
    return null;
}
function isNativeTreasuryOf(treasury, governance, program) {
    const g = keyBytes(governance);
    return g !== null && pda([Buffer.from('native-treasury'), g], program) === treasury;
}
/** Squads v3 `Ms`: disc 8, threshold u16, authority_index u16, transaction_index u32, ms_change_index u32, bump u8, create_key 32, allow_external_execute bool, keys Vec<Pubkey>. */
function parseSquadsV3Ms(b) {
    const buf = Buffer.from(b);
    if (buf.length < 58 || !buf.subarray(0, 8).equals(SQUADS_V3_MS_DISC))
        return null;
    const threshold = buf.readUInt16LE(8);
    const n = buf.readUInt32LE(54);
    if (n > 1000 || buf.length < 58 + n * 32)
        return null;
    const members = [];
    for (let i = 0; i < n; i += 1)
        members.push((0, base58_1.base58Encode)(Uint8Array.from(buf.subarray(58 + i * 32, 90 + i * 32))));
    return { threshold, members };
}
/** GovernanceV2 and its twins: account type, realm 32, seed 32, reserved u32, vote threshold (tag 0/1 + u8, or tag 2), min weight u64, hold-up u32, voting time u32. */
function parseGovernanceTimes(b) {
    const buf = Buffer.from(b);
    if (buf.length < 1 || !GOVERNANCE_V2_TYPES.includes(buf[0]))
        return null;
    let at = 1 + 32 + 32 + 4;
    if (buf.length <= at)
        return null;
    const tag = buf[at];
    if (tag === 0 || tag === 1)
        at += 2;
    else if (tag === 2)
        at += 1;
    else
        return null;
    at += 8;
    if (buf.length < at + 8)
        return null;
    return { holdUpSeconds: buf.readUInt32LE(at), votingSeconds: buf.readUInt32LE(at + 4) };
}
/** Which successful signatures to read, from a list newest first: the two oldest, then the four newest. */
function signaturesToRead(raw) {
    if (!Array.isArray(raw))
        throw new ReadFailed('the signature list did not read');
    if (!raw.every((s) => isRecord(s) && typeof s.signature === 'string'))
        throw new ReadFailed('the signature list holds a row that is not in the expected shape');
    const all = raw;
    const ok = all.filter((s) => s.err === null || s.err === undefined).map((s) => s.signature);
    const picked = [];
    for (const s of [...ok].reverse().slice(0, exports.LIMITS.oldest))
        picked.push(s);
    for (const s of ok) {
        if (picked.length >= exports.LIMITS.oldest + exports.LIMITS.newest)
            break;
        if (!picked.includes(s))
            picked.push(s);
    }
    return picked;
}
/** The signature list, newest first, paged back to the first use or LIMITS.signaturePages pages. */
async function signatureList(rpc, target) {
    const rows = [];
    let before;
    for (let page = 0; page < exports.LIMITS.signaturePages; page += 1) {
        const raw = await rpc('getSignaturesForAddress', [target, { limit: exports.LIMITS.pageSize, commitment: 'confirmed', ...(before === undefined ? {} : { before }) }]);
        if (!Array.isArray(raw))
            throw new ReadFailed('the signature list did not read');
        // A row not in the shape is a list that did not read whole, never a shorter list (grant break g3 sibling, 2026-12-18).
        if (!raw.every((s) => isRecord(s) && typeof s.signature === 'string'))
            throw new ReadFailed('the signature list holds a row that is not in the expected shape');
        const got = raw;
        rows.push(...got);
        if (got.length < exports.LIMITS.pageSize)
            return { rows, complete: true };
        before = got[got.length - 1].signature;
    }
    return { rows, complete: false };
}
function controllerIn(ixs, target) {
    for (const ix of ixs) {
        for (const candidate of ix.accounts) {
            if (candidate === target)
                continue;
            if (ix.programId === decode_1.PROGRAMS.squadsV4 && squadsV4VaultIndex(candidate, target) !== null)
                return { kind: 'squadsV4', multisig: candidate };
            if (ix.programId === exports.SQUADS_V3_PROGRAM && squadsV3AuthorityIndex(candidate, target) !== null)
                return { kind: 'squadsV3', multisig: candidate };
            if (exports.GOVERNANCE_PROGRAMS.includes(ix.programId) && isNativeTreasuryOf(target, candidate, ix.programId))
                return { kind: 'governance', governance: candidate, program: ix.programId };
        }
    }
    return null;
}
async function discoverController(rpc, target, searches) {
    const list = await signatureList(rpc, target);
    const sigs = signaturesToRead(list.rows);
    let read = 0;
    for (const sig of sigs) {
        const raw = await rpc('getTransaction', [sig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: rpc_1.MAX_TX_VERSION }]);
        read += 1;
        if (raw === null)
            continue;
        let tx;
        try {
            tx = (0, tx_1.readTransaction)(sig, raw);
        }
        catch (e) {
            if (e instanceof tx_1.TxReadError)
                throw new ReadFailed(e.message);
            throw e;
        }
        if (!tx.success)
            continue;
        const found = controllerIn(tx.instructions, target);
        if (found)
            return found;
    }
    searches.push({ address: target, signatures: list.rows.length, complete: list.complete, transactions: read });
    return null;
}
async function resolvePda(rpc, target, rows, followConfig, searches) {
    const found = await discoverController(rpc, target, searches);
    if (found === null)
        return { kind: 'pda_other', address: target };
    if (found.kind === 'governance') {
        const g = await readAccount(rpc, found.governance);
        const times = g && g.owner === found.program ? parseGovernanceTimes(g.bytes) : null;
        if (times === null)
            return { kind: 'pda_other', address: target };
        const path = { kind: 'dao_pda', address: target, holdUpSeconds: times.holdUpSeconds, votingSeconds: times.votingSeconds };
        rows.push({ role: 'governance', address: found.governance, path });
        return path;
    }
    const ms = await readAccount(rpc, found.multisig);
    if (found.kind === 'squadsV3') {
        const v3 = ms && ms.owner === exports.SQUADS_V3_PROGRAM ? parseSquadsV3Ms(ms.bytes) : null;
        if (v3 === null)
            return { kind: 'pda_other', address: target };
        const path = { kind: 'multisig', threshold: v3.threshold, voters: v3.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: (0, keySafety_1.countProgramVoters)(v3.members) };
        rows.push({ role: 'multisig', address: found.multisig, path });
        for (const m of v3.members)
            rows.push({ role: 'member', address: m, path: (0, keySafety_1.classifyAuthorityAddress)(m), voter: true });
        return path;
    }
    if (!ms || ms.owner !== decode_1.PROGRAMS.squadsV4 || (0, drift_1.parseMultisig)(ms.bytes) === null)
        return { kind: 'pda_other', address: target };
    return resolveMultisig(rpc, found.multisig, ms, rows, followConfig, searches);
}
async function resolveMultisig(rpc, address, acct, rows, followConfig, searches) {
    const ms = (0, drift_1.parseMultisig)(acct.bytes);
    if (!ms)
        return { kind: 'pda_other', address };
    const msCfg = (0, decode_1.squadsMultisigConfig)(acct.owner, Uint8Array.from(acct.bytes));
    const cfg = msCfg?.configAuthority ?? null;
    let cfgPath = null;
    if (cfg !== null) {
        const plain = (0, keySafety_1.classifyAuthorityAddress)(cfg);
        if (plain.kind !== 'pda_other' || !followConfig)
            cfgPath = plain;
        else {
            const inner = await readAccount(rpc, cfg);
            const innerMs = inner && inner.owner === decode_1.PROGRAMS.squadsV4 ? (0, drift_1.parseMultisig)(inner.bytes) : null;
            if (inner && innerMs) {
                const innerMsCfg = (0, decode_1.squadsMultisigConfig)(inner.owner, Uint8Array.from(inner.bytes));
                const innerCfg = innerMsCfg?.configAuthority ?? null;
                cfgPath = { kind: 'multisig', threshold: innerMs.threshold, voters: innerMsCfg?.voters ?? innerMs.members.length, timeLockSeconds: innerMs.timeLock, configAuthority: innerCfg === null ? null : (0, keySafety_1.classifyAuthorityAddress)(innerCfg), programVoters: (0, keySafety_1.countProgramVoters)(innerMs.members.filter((_, i) => innerMs.votes[i] === true)) };
            }
            else
                cfgPath = await resolvePda(rpc, cfg, rows, false, searches);
        }
        rows.push({ role: 'config-authority', address: cfg, path: cfgPath });
    }
    const path = { kind: 'multisig', threshold: ms.threshold, voters: msCfg?.voters ?? ms.members.length, timeLockSeconds: ms.timeLock, configAuthority: cfgPath, programVoters: (0, keySafety_1.countProgramVoters)(ms.members.filter((_, i) => ms.votes[i] === true)) };
    rows.push({ role: 'multisig', address, path });
    ms.members.forEach((m, i) => rows.push({ role: 'member', address: m, path: (0, keySafety_1.classifyAuthorityAddress)(m), voter: ms.votes[i] === true }));
    return path;
}
/** The control path of one address. Null when the account does not exist; throws when a read fails. */
async function readControl(rpc, address) {
    const acct = await readAccount(rpc, address);
    const rows = [];
    const searches = [];
    if (acct === null) {
        // An empty address (0 lamports, so no account) can still be a Squads vault or DAO treasury that holds an authority:
        // when it is off the curve, look for its controller the same way as a funded one. No history at all: no account.
        if ((0, curve_1.isOnCurve)(address) !== false)
            return null;
        const root = await resolvePda(rpc, address, rows, true, searches);
        if (root.kind === 'pda_other' && searches.every((n) => n.signatures === 0))
            return null;
        rows.unshift({ role: 'wallet', address, path: root });
        return { address, inputKind: 'pda', programData: null, upgradeAuthority: null, rows, root, searches };
    }
    if (acct.executable && acct.owner === LOADER) {
        const pd = programDataAddress(acct.bytes);
        if (!pd)
            throw new ReadFailed('the program account has no programdata address');
        const pdAcct = await readAccount(rpc, pd);
        if (!pdAcct)
            throw new ReadFailed('the programdata account is missing');
        const parsed = (0, drift_1.parseProgramData)(pdAcct.bytes);
        if (!parsed)
            throw new ReadFailed('the programdata account is not in the expected layout');
        const auth = parsed.authority;
        let root;
        if (auth === null) {
            root = { kind: 'immutable' };
            rows.push({ role: 'upgrade-authority', address: null, path: root });
        }
        else if ((0, curve_1.isOnCurve)(auth) === true) {
            root = (0, keySafety_1.classifyAuthorityAddress)(auth);
            rows.push({ role: 'upgrade-authority', address: auth, path: root });
        }
        else {
            const authAcct = await readAccount(rpc, auth);
            const at = rows.length;
            root = authAcct && authAcct.owner === decode_1.PROGRAMS.squadsV4 && (0, drift_1.parseMultisig)(authAcct.bytes) !== null ? await resolveMultisig(rpc, auth, authAcct, rows, true, searches) : await resolvePda(rpc, auth, rows, true, searches);
            rows.splice(at, 0, { role: 'upgrade-authority', address: auth, path: root });
        }
        return { address, inputKind: 'program', programData: pd, upgradeAuthority: auth, rows, root, searches };
    }
    if (acct.executable) {
        // Never graded from its address: a program's address says nothing about who can change it.
        if (FIXED_LOADERS.includes(acct.owner) || acct.owner === NATIVE_LOADER) {
            const root = { kind: 'immutable' };
            rows.push({ role: 'upgrade-authority', address: null, path: root });
            return { address, inputKind: 'program', programData: null, upgradeAuthority: null, rows, root, searches, ...(acct.owner === NATIVE_LOADER ? { note: 'native' } : {}) };
        }
        const root = { kind: 'unknown' };
        rows.push({ role: 'program', address, path: root });
        return { address, inputKind: 'program', programData: null, upgradeAuthority: null, rows, root, searches, note: 'other_loader' };
    }
    if (acct.owner === decode_1.PROGRAMS.squadsV4 && (0, drift_1.parseMultisig)(acct.bytes) !== null) {
        const root = await resolveMultisig(rpc, address, acct, rows, true, searches);
        return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root, searches };
    }
    if (acct.owner === exports.SQUADS_V3_PROGRAM) {
        // A Squads v3 multisig typed in directly, graded as resolvePda's v3 branch grades one reached through a program:
        // its threshold of all members, no time lock and no config authority (v3 has neither).
        const v3 = parseSquadsV3Ms(acct.bytes);
        if (v3 !== null) {
            const root = { kind: 'multisig', threshold: v3.threshold, voters: v3.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: (0, keySafety_1.countProgramVoters)(v3.members) };
            rows.push({ role: 'multisig', address, path: root });
            for (const m of v3.members)
                rows.push({ role: 'member', address: m, path: (0, keySafety_1.classifyAuthorityAddress)(m), voter: true });
            return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root, searches };
        }
    }
    const plain = (0, keySafety_1.classifyAuthorityAddress)(address);
    if (plain.kind === 'one_key' && acct.owner !== keySafety_1.ZERO_KEY) {
        // On the curve, but owned by another program (a token mint, a token account): its key, if anyone holds it, does not
        // control the account's data. Not a wallet, so not judged.
        const root = { kind: 'unknown' };
        rows.push({ role: 'account', address, path: root });
        return { address, inputKind: 'account', programData: null, upgradeAuthority: null, rows, root, searches, note: 'data_account' };
    }
    const at = rows.length;
    const root = plain.kind === 'pda_other' && acct.owner === keySafety_1.ZERO_KEY ? await resolvePda(rpc, address, rows, true, searches) : plain;
    rows.splice(at, 0, { role: 'wallet', address, path: root });
    return { address, inputKind: root.kind === 'one_key' ? 'wallet' : 'pda', programData: null, upgradeAuthority: null, rows, root, searches };
}
/** Seconds as plain words: whole days, hours or minutes when they divide evenly, else seconds. */
function durationWords(s) {
    const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    if (s > 0 && s % 86400 === 0)
        return unit(s / 86400, 'day');
    if (s > 0 && s % 3600 === 0)
        return unit(s / 3600, 'hour');
    if (s > 0 && s % 60 === 0)
        return unit(s / 60, 'minute');
    return unit(s, 'second');
}
/** The plain reason printed with a grade. DRAFT wording: these sentences are on the words sheet. */
function reasonOf(grade, keys, windowSeconds, unproven, note) {
    if (note === 'native')
        return 'Built into Solana itself: only a network-wide upgrade of the validator software can change it.';
    if (note === 'other_loader')
        return 'It is a program on a loader this check does not read. Treat it as unknown.';
    if (note === 'data_account')
        return 'It is a data account of another program, not a wallet or a program, so this check cannot judge it. Treat it as unknown.';
    const k = keys ?? 0;
    const wait = windowSeconds !== null && windowSeconds > 0 ? `after a wait of ${durationWords(windowSeconds)}` : 'with no waiting time';
    const base = {
        immutable: 'Nobody can change it: there is no upgrade authority.',
        one_key_no_window: 'One key can take control, with no waiting time.',
        one_key: `One key can take control, ${wait}.`,
        few_keys_no_window: `${k} keys can take control, with no waiting time.`,
        few_keys_with_window: `${k} keys can take control, ${wait}.`,
        council_no_window: `${k} keys are needed to take control, with no waiting time.`,
        council_with_window: `${k} keys are needed to take control, ${wait}.`,
        dao_pda: windowSeconds !== null && windowSeconds > 0 ? `A DAO vote controls it, then a wait of ${durationWords(windowSeconds)} before the change runs. Who can vote and how many votes it needs were not read.` : `${windowSeconds === null ? 'A DAO vote controls it. The wait after the vote did not read.' : 'A DAO vote controls it, with no wait before the change runs.'} Who can vote and how many votes it needs were not read, so it counts as weak.`,
        pda_other: 'Another program controls it, and this check could not prove which one. Treat it as unknown.',
        unknown: 'Its control did not read. Treat it as unknown.',
    };
    return unproven ? `${base[grade]} Its settings can be changed by an address this check could not prove, so it may take fewer keys.` : base[grade];
}
/** The sentence for voters that are program addresses, empty when there are none. */
function programVotersWords(n) {
    if (n <= 0)
        return '';
    return ` ${n === 1 ? '1 of its voters is a program address, not a key' : `${n} of its voters are program addresses, not keys`}. Who controls ${n === 1 ? 'it' : 'them'} was not read, so it may take fewer keys.`;
}
/** `unproven=`: yes when an address on the path could not be proven, which is all that the grade pda_other means. */
const unprovenWord = (g) => (g.unproven || g.grade === 'pda_other' ? 'yes' : 'no');
function rowLine(r) {
    const g = (0, keySafety_1.gradeOf)(r.path);
    const kind = r.path.kind === 'one_key' && r.address !== null && (0, curve_1.isOnCurve)(r.address) === false ? 'pda_other' : r.path.kind;
    const extra = r.path.kind === 'multisig'
        ? ` threshold=${r.path.threshold} voters=${r.path.voters} time-lock=${r.path.timeLockSeconds}s`
        : r.path.kind === 'dao_pda' && typeof r.path.votingSeconds === 'number'
            ? ` voting=${r.path.votingSeconds}s`
            : '';
    return `PATH role=${r.role} address=${r.address ?? 'none'} kind=${kind} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} grade=${g.grade} unproven=${unprovenWord(g)}${extra}${r.role === 'member' && r.voter !== undefined ? ` voter=${r.voter ? 'yes' : 'no'}` : ''}`;
}
/** `check program <address...>`: exit 0 when every address was checked, 1 when --fail-on-weak flags a weak control, 2 when one did not read or does not exist. */
async function checkPrograms(addresses, io) {
    let unread = 0;
    let weak = 0;
    for (const a of addresses) {
        try {
            const r = await readControl(io.rpc, a);
            if (r === null) {
                unread += 1;
                io.say(`NOT-CHECKED ${a} no account`);
                continue;
            }
            io.say(`PROGRAM ${a} kind=${r.inputKind} programdata=${r.programData ?? 'none'} upgrade-authority=${r.upgradeAuthority ?? 'none'}`);
            for (const row of r.rows)
                io.say(rowLine(row));
            for (const n of r.searches)
                io.say(`SEARCH address=${n.address} signatures=${n.signatures} complete=${n.complete ? 'yes' : 'no'} transactions=${n.transactions} found=none`);
            const g = (0, keySafety_1.gradeOf)(r.root);
            if ((0, keySafety_1.isWeakControl)(g, io.waitFloor ?? 0))
                weak += 1;
            io.say(`CONTROL ${a} grade=${g.grade} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} unproven=${unprovenWord(g)} reason=${JSON.stringify(reasonOf(g.grade, g.keysToTake, g.windowSeconds, g.settingsUnproven ?? g.unproven, r.note) + programVotersWords(g.programVoters ?? 0) + ((g.paths ?? []).some((p) => (0, keySafety_1.isMinorityCouncil)(p, io.waitFloor ?? 0)) ? ' Fewer than half of its voters can approve, so it counts as weak.' : ''))}`);
        }
        catch (e) {
            unread += 1;
            io.say(`NOT-CHECKED ${a} ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    io.say(io.failOnWeak ? `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${weak} weak, ${unread} not checked` : `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${unread} not checked`);
    return unread > 0 ? 2 : io.failOnWeak && weak > 0 ? 1 : 0;
}
