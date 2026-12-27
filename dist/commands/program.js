"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WORST_CASE_READS = exports.LIMITS = exports.GOVERNANCE_CONTROLLERS = exports.GOVERNANCE_PROGRAMS = exports.GOVERNANCE_AUTHORITIES = exports.SERUM_MULTISIG_PROGRAM = exports.SQUADS_V3_PROGRAM = void 0;
exports.readAccount = readAccount;
exports.programDataAddress = programDataAddress;
exports.squadsV4VaultIndex = squadsV4VaultIndex;
exports.squadsV3AuthorityIndex = squadsV3AuthorityIndex;
exports.isNativeTreasuryOf = isNativeTreasuryOf;
exports.isSerumMultisigSigner = isSerumMultisigSigner;
exports.parseSerumMultisig = parseSerumMultisig;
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
 * hard that is. Read only, at most WORST_CASE_READS (41) reads per address:
 *   3   the address, its programdata, and the upgrade authority
 *   17  finding who controls an authority that is a program derived address: its signature list (up to 10 pages of
 *       1,000, back to its first use) + up to 6 transactions (the 2 oldest, then the 4 newest) + the controller's account
 *   18  the same once more for a Squads v4 multisig's config authority
 *   3   when a DAO is found: the programdata of its governance program, to see who controls that program today, the
 *       governance account behind that control, for its wait, and the programdata of the copy that account runs on
 * Nothing deeper is read; a path that would need more says `unproven=yes`, and a SEARCH line says how far it went.
 *
 * A CONTROLLER IS PROVEN BY SEED DERIVATION ONLY, never by a name list:
 *   Squads v4 vault       ["multisig", multisig, "vault", index u8] under SQDS4ep65...
 *   Squads v3 authority   ["squad", multisig, index u32 LE, "authority"] under SMPLecH5...
 *   Serum multisig signer [multisig, nonce u8] under msigmtwz..., with the nonce the multisig's own account stores.
 *   DAO native treasury   ["native-treasury", governance] under the program that owns the governance account, AND that
 *                         program must be one of GOVERNANCE_PROGRAMS. Seeds alone prove nothing: any program can sign
 *                         for addresses it derives, so a one-key program could otherwise pass as a DAO.
 *   DAO governance        the authority is itself a governance account OWNED by one of GOVERNANCE_PROGRAMS (the older
 *                         program governance): only that program can sign for it.
 * WHO CONTROLS THE GOVERNANCE PROGRAM MATTERS TOO: whoever can upgrade it can act as every DAO on it. So each listed
 * program is pinned to the upgrade authority it had when it was checked, and its programdata is read again on every run.
 * A changed authority proves nothing any more (pda_other); no authority at all is fine, nobody can change the program.
 * While the pin holds, the wait of the DAO behind it is read too, and the shorter of the two waits is the one that counts.
 * WHICH TRANSACTIONS ARE READ: a DAO treasury is named beside its governance account in the transaction that created
 * it, and a busy account's newest transactions are often unsolicited token drops. So the list is paged back to the
 * account's first use, and the TWO OLDEST are read first, then the newest four.
 *
 * Lines: PROGRAM, PATH (one per hop), CONTROL (the grade and a reason), or NOT-CHECKED when a read failed (exit 2).
 */
exports.SQUADS_V3_PROGRAM = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';
/**
 * Frozen Serum / Coral multisig program (it has no upgrade authority).
 */
exports.SERUM_MULTISIG_PROGRAM = 'msigmtwzgXJHj2ext4XJjCDmpbcMuufFb5cHuwg6Xdt';
/**
 * The only SPL Governance deployments whose treasuries count as a DAO, each with the upgrade authority it is pinned to.
 * Source: the Realms registry (solana-labs/governance-ui public/realms/mainnet-beta.json), 33 programs. Read on mainnet
 * on 2026-12-23; a program is listed only when the vote of a DAO controls the program itself.
 *   GovER5   the default spl-governance instance, which most DAOs run on. Its authority is the native treasury of a
 *            governance on GoVERLMG..., the Realms security council's own copy of the program, which holds that copy too
 *   jtogv, dgov7   their upgrade authority is the native treasury of a governance on the same program
 *   the rest       their upgrade authority is a governance account of the same program
 * The DAO that controls a listed program is often a small council (4 to 7 tokens) with no wait after its vote. That is why
 * its wait is read on every run and the shorter one is the wait printed (see daoPath).
 * The other programs of that registry are not listed: one or a few keys can upgrade them, or what controls them is not proven.
 */
exports.GOVERNANCE_AUTHORITIES = new Map([
    ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', 'HF7gCq7BMB6cFfhharTGGm31sqDdpmvLTgF4WEoW8y9n'],
    ['dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf', 'A1eC8n2tQBHPodn8sZHsc5XWciunZy9B1VgmcHgK1xhP'],
    ['jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx', '4ivLcnNLhe4cKdpV9b4jyEmxgbYWFgktHcTyyBvYavsD'],
    ['Ghope52FuF6HU3AAhJuAAyS2fiqbVhkAotb7YprL5tdS', '9RDUKDYq13zKEFjQby9G5VU1k7CFAAtzdDL1VMK5e1Ka'],
    ['GqTPL6qRf5aUuqscLh8Rg2HTxPUXfhhAXDptTLhp1t2J', '7Sn4TN4ZkMghVBAhZ88UkyzXoYkMScaE6qtk9eWV3rJz'],
    ['gUAedF544JeE6NYbQakQvribHykUNgaPJqcgf3UQVnY', '2MBnDMwgXUTH26aoD5fhKcCkH546EaZDuQv4FSqXPm32'],
    ['GovHgfDPyQ1GwazJTDY2avSVY8GGcpmCapmmCsymRaGe', 'G7wEQhJbJSfL2bxxPEprULPQA9xqigzrXVvJDjnDpk68'],
    ['pytGY6tWRgGinSCvRLnSv4fHfBTMoiDGiCsesmHWM6U', 'HVx4oW785bu8QDQ8AwSVfD7H4iuH51ttakc2G5f9XTX8'],
    ['J9uWvULFL47gtCPvgR3oN7W357iehn5WF2Vn9MJvcSxz', '7VZTFBDyJK5pdoQWzi8gEHDuqdmHW8xwghbyQKUxjqVt'],
    ['JPGov2SBA6f7XSJF5R4Si5jEJekGiyrwP2m7gSEqLUs', '7R6FjP2HfXAgKQjURC4tCBrUmRQLCgEUeX2berrfU4ox'],
    ['5hAykmD4YGcQ7Am3N7nC9kyELq6CThAkU82nhNKDJiCy', 'BKdo1xpr3GF9VtPyB94dbQVFMHfXn6ruRSqTizevSK1F'],
    ['GmtpXy362L8cZfkRmTZMYunWVe8TyRjX5B7sodPZ63LJ', 'CYk9EVF6hMJyqhwKEv3rmqEoSrKfvN8vXZ7KbuNAxZKV'],
    ['GMpXgTSJt2nJ7zjD1RwbT2QyPhKqD2MjAZuEaLsfPYLF', '3XjZXcLZXG1FDpseE6TJMzcnNRnaJ8FL2Lh1MH2PUA6c'],
    ['5sGZEdn32y8nHax7TxEyoHuPS3UXfPWtisgm8kqxat8H', 'FnzacDK2FZ7ifcMdxTKqugH3Gd7cs5ospnAHa4X7wQmZ'],
    ['GovMaiHfpVPw8BAM1mbdzgmSZYDw2tdP32J2fapoQoYs', '6egAu2HDLcSgeUYmiBvNLgp7Bd4nPk16gX9MvWuJpeX2'],
    ['GCockTxUjxuMdojHiABVZ5NKp6At8eTKDiizbPjiCo4m', '6A4xHcFSG4PqF1wkyQrZwZmpDwpZx8FmSg2g8HVpKbHK'],
    ['GRNPT8MPw3LYY6RdjsgKeFji5kMiG1fSxnxDjDBu4s73', '8F2st41o2y5JTJaTZSQexeCLxHEMJ9cdF7p22VzL8Ucy'],
    ['jdaoDN37BrVRvxuXSeyR7xE5Z9CAoQApexGrQJbnj6V', '8iWnYEaeYqcb5i8rKm7Jav5MvVMFmaG9eYjKEcGFH4D6'],
    ['GMnke6kxYvqoAXgbFGnu84QzvNHoqqTnijWSXYYTFQbB', 'A9RPUD5EYVWztXsEpzy6XBaR3wySJYH6sMDZXjBqDr3b'],
]);
exports.GOVERNANCE_PROGRAMS = [...exports.GOVERNANCE_AUTHORITIES.keys()];
/**
 * The governance account that signs as a pinned authority, and the program that owns it, where the pin is that account's
 * native treasury. For every other listed program the pin is the governance account itself, on the listed program.
 */
exports.GOVERNANCE_CONTROLLERS = new Map([
    ['GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw', { governance: '6rFUnQik5dhUsxJaxN2dKGJRD3cX8kQM3cyLD1kbaoCF', program: 'GoVERLMGbGF8kwAwhyNgF1BQ2uyQPawHCWbnFRmLZCf' }],
    ['dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf', { governance: 'EJ5kEb9XkQC4rbc7uM45xoLM8TiagGCLad5YpGtMyz4', program: 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf' }],
    ['jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx', { governance: 'EA4eoKGvoHK7ouJ2HnFbZPm18LuhUsoYVJEmETCVduvs', program: 'jtogvBNH3WBSWDYD5FJfQP2ZxNTuf82zL8GkEhPeaJx' }],
]);
exports.LIMITS = { signaturePages: 10, pageSize: 1000, oldest: 2, newest: 4 };
const DISCOVERY_READS = exports.LIMITS.signaturePages + exports.LIMITS.oldest + exports.LIMITS.newest + 1;
exports.WORST_CASE_READS = 3 + DISCOVERY_READS + (1 + DISCOVERY_READS) + 3;
const LOADER = decode_1.PROGRAMS.loaderV3;
/** Loaders whose programs cannot be upgraded at all: no upgrade instruction exists for them. */
const FIXED_LOADERS = ['BPFLoader1111111111111111111111111111111111', 'BPFLoader2111111111111111111111111111111111'];
/** Built-in programs: only a validator software upgrade, adopted by the network, changes them. */
const NATIVE_LOADER = 'NativeLoader1111111111111111111111111111111';
const SQUADS_V3_MS_DISC = (0, node_crypto_1.createHash)('sha256').update('account:Ms').digest().subarray(0, 8);
const SERUM_MS_DISC = (0, node_crypto_1.createHash)('sha256').update('account:Multisig').digest().subarray(0, 8);
/** GovernanceV1 and its program, mint and token twins, then the same four in their V2 form. */
const GOVERNANCE_TYPES = [3, 4, 9, 10, 18, 19, 20, 21];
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
/** Whether `signer` is a signer of this Serum multisig: with the nonce its account stores, or with any nonce when none is given. */
function isSerumMultisigSigner(signer, multisig, nonce) {
    const ms = keyBytes(multisig);
    const want = keyBytes(signer);
    const program = keyBytes(exports.SERUM_MULTISIG_PROGRAM);
    if (!ms || !want || !program || (0, curve_1.isOnCurve)(signer) !== false)
        return false;
    // The nonce is chosen by whoever creates the multisig, so it need not be the highest one that works.
    const nonces = nonce === undefined ? Array.from({ length: 256 }, (_, i) => 255 - i) : [nonce];
    return nonces.some((n) => (0, node_crypto_1.createHash)('sha256').update(ms).update(Uint8Array.of(n)).update(program).update('ProgramDerivedAddress').digest().equals(Buffer.from(want)));
}
/**
 * Serum / Coral `Multisig`: disc 8, owners Vec<Pubkey>, threshold u64, nonce u8, owner_set_seqno u32. The members are the
 * DIFFERENT owners that can sign: older multisigs hold the same owner twice, an approval marks one slot only, and nobody
 * holds the all-zero key, so counting slots would show more keys than there are (coral-xyz/multisig lib.rs `approve`).
 */
function parseSerumMultisig(b) {
    const buf = Buffer.from(b);
    if (buf.length < 25 || !buf.subarray(0, 8).equals(SERUM_MS_DISC))
        return null;
    const n = buf.readUInt32LE(8);
    const at = 12 + n * 32;
    if (n > 1000 || buf.length < at + 13)
        return null;
    const threshold = buf.readBigUInt64LE(at);
    if (threshold > 1000n)
        return null;
    const members = new Set();
    for (let i = 0; i < n; i += 1)
        members.add((0, base58_1.base58Encode)(Uint8Array.from(buf.subarray(12 + i * 32, 44 + i * 32))));
    members.delete(keySafety_1.ZERO_KEY);
    return { threshold: Number(threshold), members: [...members], nonce: buf[at + 8] };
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
/** The V1 and V2 governance accounts, whose first fields sit at the same places: account type, realm 32, seed or governed account 32, u32, vote threshold (tag 0/1 + u8, or tag 2), min weight u64, hold-up u32, voting time u32. */
function parseGovernanceTimes(b) {
    const buf = Buffer.from(b);
    if (buf.length < 1 || !GOVERNANCE_TYPES.includes(buf[0]))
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
            if (ix.programId === exports.SERUM_MULTISIG_PROGRAM && isSerumMultisigSigner(target, candidate))
                return { kind: 'serum', multisig: candidate };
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
/** Who can upgrade a governance program today: the pinned authority, nobody at all, or anyone else (or it did not read). */
async function governanceProgramHeldBy(rpc, program, pinned) {
    const id = keyBytes(program);
    const data = id === null ? null : pda([id], LOADER);
    const acct = data === null ? null : await readAccount(rpc, data);
    const state = acct && acct.owner === LOADER ? (0, drift_1.parseProgramData)(acct.bytes) : null;
    if (state === null)
        return 'other';
    return state.authority === null ? 'nobody' : state.authority === pinned ? 'pinned' : 'other';
}
/**
 * The wait after a vote of the DAO that can upgrade a listed governance program: seconds, null when that DAO's account did
 * not parse, Infinity when nobody can upgrade the program, false when it is no longer held as the list says.
 */
async function governanceProgramWait(rpc, program) {
    const pinned = exports.GOVERNANCE_AUTHORITIES.get(program);
    if (pinned === undefined)
        return false;
    const held = await governanceProgramHeldBy(rpc, program, pinned);
    if (held !== 'pinned')
        return held === 'nobody' ? Infinity : false;
    const by = exports.GOVERNANCE_CONTROLLERS.get(program) ?? { governance: pinned, program };
    // The controlling DAO can run on another copy of the program. Whoever holds that copy holds this one.
    if (by.program !== program && (await governanceProgramHeldBy(rpc, by.program, pinned)) === 'other')
        return false;
    const acct = await readAccount(rpc, by.governance);
    return acct && acct.owner === by.program ? (parseGovernanceTimes(acct.bytes)?.holdUpSeconds ?? null) : null;
}
/**
 * The DAO path of a governance account on a listed governance program, or null when it does not prove one. A DAO that can
 * change the governance program can act as every DAO on it, so the SHORTER of the two waits is the wait of the path.
 */
async function daoPath(rpc, target, governance, acct, rows) {
    const times = parseGovernanceTimes(acct.bytes);
    const programWait = times === null ? false : await governanceProgramWait(rpc, acct.owner);
    if (times === null || programWait === false)
        return null;
    rows.push({ role: 'governance', address: governance, path: { kind: 'dao_pda', address: target, holdUpSeconds: times.holdUpSeconds, votingSeconds: times.votingSeconds } });
    if (programWait !== Infinity)
        rows.push({ role: 'governance-program', address: acct.owner, path: { kind: 'dao_pda', address: acct.owner, holdUpSeconds: programWait } });
    return { kind: 'dao_pda', address: target, holdUpSeconds: programWait === null ? null : Math.min(times.holdUpSeconds, programWait), votingSeconds: times.votingSeconds };
}
/** A Serum multisig has no time lock, and only its own signer can change its owners, so it has no config authority. */
function serumPath(multisig, ms, rows) {
    const path = { kind: 'multisig', threshold: ms.threshold, voters: ms.members.length, timeLockSeconds: 0, configAuthority: null, programVoters: (0, keySafety_1.countProgramVoters)(ms.members) };
    rows.push({ role: 'multisig', address: multisig, path });
    for (const m of ms.members)
        rows.push({ role: 'member', address: m, path: (0, keySafety_1.classifyAuthorityAddress)(m), voter: true });
    return path;
}
async function resolvePda(rpc, target, rows, followConfig, searches) {
    const found = await discoverController(rpc, target, searches);
    if (found === null)
        return { kind: 'pda_other', address: target };
    if (found.kind === 'governance') {
        const g = await readAccount(rpc, found.governance);
        return (g && g.owner === found.program ? await daoPath(rpc, target, found.governance, g, rows) : null) ?? { kind: 'pda_other', address: target };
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
    if (found.kind === 'serum') {
        const serum = ms && ms.owner === exports.SERUM_MULTISIG_PROGRAM ? parseSerumMultisig(ms.bytes) : null;
        if (serum === null || !isSerumMultisigSigner(target, found.multisig, serum.nonce))
            return { kind: 'pda_other', address: target };
        return serumPath(found.multisig, serum, rows);
    }
    if (!ms || ms.owner !== decode_1.PROGRAMS.squadsV4 || (0, drift_1.parseMultisig)(ms.bytes) === null)
        return { kind: 'pda_other', address: target };
    return resolveMultisig(rpc, found.multisig, ms, rows, followConfig, searches);
}
/** An off-curve authority whose account was already read: a governance account on a listed program answers for itself. */
async function resolveAuthority(rpc, target, acct, rows, followConfig, searches) {
    if (acct !== null && exports.GOVERNANCE_PROGRAMS.includes(acct.owner))
        return (await daoPath(rpc, target, target, acct, rows)) ?? { kind: 'pda_other', address: target };
    return resolvePda(rpc, target, rows, followConfig, searches);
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
                cfgPath = await resolveAuthority(rpc, cfg, inner, rows, false, searches);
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
            root = authAcct && authAcct.owner === decode_1.PROGRAMS.squadsV4 && (0, drift_1.parseMultisig)(authAcct.bytes) !== null ? await resolveMultisig(rpc, auth, authAcct, rows, true, searches) : await resolveAuthority(rpc, auth, authAcct, rows, true, searches);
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
    if (acct.owner === exports.SERUM_MULTISIG_PROGRAM) {
        const serum = parseSerumMultisig(acct.bytes);
        if (serum !== null)
            return { address, inputKind: 'multisig', programData: null, upgradeAuthority: null, rows, root: serumPath(address, serum, rows), searches };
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
    const root = plain.kind === 'pda_other' && (acct.owner === keySafety_1.ZERO_KEY || exports.GOVERNANCE_PROGRAMS.includes(acct.owner)) ? await resolveAuthority(rpc, address, acct, rows, true, searches) : plain;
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
/**
 * The plain reason printed with a grade. `ownWait`: the wait of the
 * DAO itself, when the wait of the path is shorter (or did not read) because of who can change its governance program.
 */
function reasonOf(grade, keys, windowSeconds, unproven, note, ownWait) {
    if (grade === 'dao_pda' && ownWait !== undefined) {
        const start = `A DAO vote controls it, then a wait of ${durationWords(ownWait)}. But another DAO can change the governance program it runs on`;
        const votes = 'Who can vote and how many votes it needs were not read';
        if (windowSeconds === null)
            return `${start}, and the wait after that vote did not read. ${votes}, so it counts as weak.`;
        return windowSeconds > 0 ? `${start}, after its own vote and a shorter wait of ${durationWords(windowSeconds)}. ${votes}.` : `${start}, with no wait after its own vote. ${votes}, so it counts as weak.`;
    }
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
            const dao = r.rows.find((row) => row.role === 'governance')?.path;
            const daoWait = dao?.kind === 'dao_pda' ? (dao.holdUpSeconds ?? 0) : 0;
            const ownWait = g.grade === 'dao_pda' && daoWait > (g.windowSeconds ?? 0) ? daoWait : undefined;
            if ((0, keySafety_1.isWeakControl)(g, io.waitFloor ?? 0))
                weak += 1;
            io.say(`CONTROL ${a} grade=${g.grade} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} unproven=${unprovenWord(g)} reason=${JSON.stringify(reasonOf(g.grade, g.keysToTake, g.windowSeconds, g.settingsUnproven ?? g.unproven, r.note, ownWait) + programVotersWords(g.programVoters ?? 0) + ((g.paths ?? []).some((p) => (0, keySafety_1.isMinorityCouncil)(p, io.waitFloor ?? 0)) ? ' Fewer than half of its voters can approve, so it counts as weak.' : ''))}`);
        }
        catch (e) {
            unread += 1;
            io.say(`NOT-CHECKED ${a} ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    io.say(io.failOnWeak ? `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${weak} weak, ${unread} not checked` : `CHECK program: ${addresses.length} asked, ${addresses.length - unread} checked, ${unread} not checked`);
    return unread > 0 ? 2 : io.failOnWeak && weak > 0 ? 1 : 0;
}
