"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WAIT_FLOOR_DEFAULT = exports.V3_STEPS_MAX = exports.BATCH_ITEMS_MAX = exports.GROUP = exports.LAST_MAX = exports.LAST_DEFAULT = void 0;
exports.readProposals = readProposals;
exports.upgradeCode = upgradeCode;
exports.changeWords = changeWords;
exports.checkProposals = checkProposals;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const base58_1 = require("../base58");
const decode_1 = require("../decode");
const rpc_1 = require("../rpc");
const judge_1 = require("../squads/judge");
const state_1 = require("../squads/state");
const check_1 = require("./check");
const program_1 = require("./program");
/**
 * `check proposals <address>`: what each proposal of a Squads multisig (v4 or v3) would change, read from the accounts Squads
 * keeps on the chain, never from a web page or a description. Give the multisig, one of its proposals or a transaction.
 *
 * HOW IT READS. Squads numbers every transaction and derives its address from the number, so the newest `--last` numbers are
 * read directly, in groups of 100 accounts. No history is searched. Older numbers are not read, and the last line says so.
 *
 * WHAT IT SAYS. A proposal that can still run is printed with every change it would make. One that cannot run any more is
 * counted, and printed with --all. Whatever did not read or is not decoded is said, never left out, and never shown as fine.
 *
 * Lines: MULTISIG, PROPOSAL, CHANGE (one for each step), CODE (the new code behind an upgrade), then CHECK.
 */
exports.LAST_DEFAULT = 100;
exports.LAST_MAX = 1000;
exports.GROUP = 100;
/** The most transactions of batches read in one run. What is past it is said, and the batch is not judged as fine. */
exports.BATCH_ITEMS_MAX = 500;
/** The most instruction accounts of v3 transactions read in one run. One v3 transaction can hold 255. What is past it is said. */
exports.V3_STEPS_MAX = 5000;
/** A waiting time shorter than an hour counts as none here unless --wait-floor says otherwise: a second gives no one time to step in. */
exports.WAIT_FLOOR_DEFAULT = 3600;
/** How often the reading starts again because the multisig itself changed meanwhile. */
const STARTS_AGAIN_MAX = 2;
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Accounts by address, in groups. An answer that is not in the shape throws: it did not read, and is never taken as "no account". */
async function readAll(node, addresses) {
    const out = new Map();
    const wanted = [...new Set(addresses)];
    for (let at = 0; at < wanted.length; at += exports.GROUP) {
        const group = wanted.slice(at, at + exports.GROUP);
        const r = await node.rpc('getMultipleAccounts', [group, { encoding: 'base64', commitment: 'confirmed', ...(node.slot > 0 ? { minContextSlot: node.slot } : {}) }]);
        if (!isRecord(r) || !Array.isArray(r.value) || r.value.length !== group.length)
            throw new rpc_1.RpcError('getMultipleAccounts answered no list of the asked length');
        const slot = isRecord(r.context) ? r.context.slot : null;
        if (typeof slot !== 'number' || !Number.isSafeInteger(slot))
            throw new rpc_1.RpcError('getMultipleAccounts did not say which slot it answered from');
        if (slot < node.slot)
            throw new rpc_1.RpcError(`the node answered from slot ${slot}, older than the ${node.slot} it answered from before`);
        node.slot = slot;
        r.value.forEach((v, i) => {
            if (v === null)
                out.set(group[i], null);
            else if (isRecord(v) && typeof v.owner === 'string' && Array.isArray(v.data) && typeof v.data[0] === 'string')
                out.set(group[i], { owner: v.owner, bytes: Buffer.from(v.data[0], 'base64') });
            else
                throw new rpc_1.RpcError(`getMultipleAccounts for ${group[i]} is not in the expected shape`);
        });
    }
    return out;
}
/** Something is stored at this address. SOL sent to an address that holds no account of its own leaves an empty system account. */
const isThere = (a) => a !== null && !(a.owner === decode_1.PROGRAMS.system && a.bytes.length === 0);
/** How many of each one's parts are read when all of them together may be `most`: by turn (0 first), then in order. */
function share(sizes, turns, most) {
    const out = sizes.map(() => 0);
    let room = most;
    for (const turn of [0, 1, 2, 3])
        sizes.forEach((n, i) => {
            if (turns[i] !== turn)
                return;
            out[i] = Math.min(n, room);
            room -= out[i];
        });
    return out;
}
const LOOKUP = /^lookup:([1-9A-HJ-NP-Za-km-z]{32,44}):(?:writable|readonly):(\d{1,3})$/;
const unread = (detail) => ({ code: 'not-read', risk: 'not-judged', detail });
/** The instructions with every account a lookup table names, where the table reads. A name that stays `lookup:...` was not found. */
async function named(node, lists) {
    const tables = new Set();
    for (const ix of lists.flat())
        for (const k of [ix.programId, ...ix.accounts])
            if (LOOKUP.test(k))
                tables.add(LOOKUP.exec(k)[1]);
    const read = await readAll(node, [...tables]);
    const names = new Map([...read].map(([t, a]) => [t, a === null ? null : (0, decode_1.lookupTableAddresses)(a.owner, Uint8Array.from(a.bytes))]));
    const name = (k) => {
        const m = LOOKUP.exec(k);
        return m === null ? k : (names.get(m[1])?.[Number(m[2])] ?? k);
    };
    return lists.map((ixs) => ixs.map((ix) => ({ programId: name(ix.programId), accounts: ix.accounts.map(name), data: ix.data })));
}
/** Whether a row can still run. One whose status did not read is counted with those that can, so it is never passed over. */
function isOpen(status, index, stale, isConfig) {
    if (status === 'not-read')
        return true;
    // A transaction whose proposal was never opened can still be opened and voted on, unless the settings changed after it.
    return status === 'not-opened' ? index > stale : (0, state_1.canStillRun)(status, index, stale, isConfig);
}
/**
 * Whose parts are read first when there are more than one run reads: what is approved, then what is being voted on, then what
 * only waits to be opened, then what cannot run. One member can make any number of drafts, and they never push out the rest.
 */
function turnOf(status, open) {
    if (!open)
        return 3;
    return status === 'draft' || status === 'not-opened' ? 2 : status === 'active' ? 1 : 0;
}
async function heldV4(node, multisig, indexes, stale) {
    const at = indexes.map((index) => ({ index, proposal: (0, state_1.v4Proposal)(multisig, index), transaction: (0, state_1.v4Transaction)(multisig, index) }));
    const accounts = await readAll(node, at.flatMap((a) => [a.proposal, a.transaction]));
    const mine = (a) => (a !== null && a.owner === decode_1.PROGRAMS.squadsV4 ? a : null);
    const found = at.flatMap((a) => {
        const pAccount = accounts.get(a.proposal) ?? null;
        const tAccount = accounts.get(a.transaction) ?? null;
        if (!isThere(pAccount) && !isThere(tAccount))
            return [];
        const p = mine(pAccount) === null ? null : (0, state_1.parseProposal)(pAccount.bytes);
        const t = mine(tAccount) === null ? null : (0, state_1.parseStoredTransaction)(tAccount.bytes);
        // An account at the right address that does not parse, or names another multisig or number, did not read.
        const pOk = p !== null && p.multisig === multisig && p.index === a.index;
        const tOk = t !== null && t.multisig === multisig && t.index === a.index;
        const badProposal = isThere(pAccount) && !pOk;
        // Without a status that read, nobody knows whether it can still run. That holds at any number, old ones too.
        const status = badProposal || (!isThere(pAccount) && !tOk) ? 'not-read' : pOk ? p.status : 'not-opened';
        return [{ ...a, p: pOk ? p : null, t: tOk ? t : null, badProposal, status }];
    });
    const sizes = found.map((f) => (f.t?.kind === 'batch' ? f.t.size : 0));
    const reads = share(sizes, found.map((f) => turnOf(f.status, isOpen(f.status, f.index, stale, false))), exports.BATCH_ITEMS_MAX);
    const items = found.map((f, i) => Array.from({ length: reads[i] }, (_, n) => (0, state_1.v4BatchItem)(multisig, f.index, n + 1)));
    const itemAccounts = await readAll(node, items.flat());
    const held = found.map((f, i) => {
        const base = { index: f.index, proposal: f.proposal, transaction: f.transaction, status: f.status, since: f.p?.since ?? null, approvals: f.p?.approvals ?? 0, creator: f.t?.creator ?? null, isConfig: false, vault: null, actions: [], parts: [] };
        const notes = f.badProposal ? [unread({ part: 'proposal' })] : [];
        if (f.t === null)
            return { ...base, notes: [...notes, unread({ part: 'transaction' })] };
        if (f.t.kind === 'config')
            return { ...base, isConfig: true, actions: f.t.actions, notes };
        const vault = (0, state_1.v4Vault)(multisig, f.t.vaultIndex);
        if (f.t.kind === 'vault')
            return { ...base, vault, parts: f.t.instructions, notes };
        const parts = [];
        items[i].forEach((address, n) => {
            const a = mine(itemAccounts.get(address) ?? null);
            const ixs = a === null ? null : (0, state_1.parseBatchItem)(a.bytes);
            if (ixs !== null)
                parts.push(...ixs);
            // A step that already ran can be closed; one that has yet to run did not read.
            else
                notes.push(n < f.t.executed ? { code: 'batch-step-closed', risk: 'low', detail: { step: n + 1 } } : unread({ part: 'batch-step', step: n + 1 }));
        });
        if (f.t.size === 0)
            notes.push({ code: 'batch-empty', risk: 'not-judged', detail: {} });
        if (items[i].length < f.t.size)
            notes.push(unread({ part: 'batch', read: items[i].length, size: f.t.size }));
        if (f.t.executed > 0)
            notes.push({ code: 'batch-partly-run', risk: 'low', detail: { executed: f.t.executed, size: f.t.size } });
        return { ...base, vault, parts, notes };
    });
    return { held, closed: indexes.length - found.length };
}
async function heldV3(node, multisig, indexes, stale) {
    const at = indexes.map((index) => ({ index, transaction: (0, state_1.v3Transaction)(multisig, index) }));
    const accounts = await readAll(node, at.map((a) => a.transaction));
    const found = at.flatMap((a) => {
        const acct = accounts.get(a.transaction) ?? null;
        if (!isThere(acct))
            return [];
        const t = acct.owner === state_1.SQUADS_V3 ? (0, state_1.parseV3Transaction)(acct.bytes) : null;
        const ok = t !== null && t.multisig === multisig && t.index === a.index;
        return [{ ...a, t: ok ? t : null, status: ok ? t.status : 'not-read' }];
    });
    const reads = share(found.map((f) => f.t?.instructions ?? 0), found.map((f) => turnOf(f.status, isOpen(f.status, f.index, stale, false))), exports.V3_STEPS_MAX);
    const steps = found.map((f, i) => Array.from({ length: reads[i] }, (_, n) => (0, state_1.v3Instruction)(f.transaction, n + 1)));
    const stepAccounts = await readAll(node, steps.flat());
    const held = found.map((f, i) => {
        const base = { index: f.index, proposal: f.transaction, transaction: f.transaction, status: f.status, since: null, approvals: f.t?.approvals ?? 0, creator: f.t?.creator ?? null, isConfig: false, actions: [] };
        if (f.t === null)
            return { ...base, vault: null, parts: [], notes: [unread({ part: 'transaction' })] };
        const parts = [];
        const notes = [];
        steps[i].forEach((address, n) => {
            const a = stepAccounts.get(address) ?? null;
            const ix = a !== null && a.owner === state_1.SQUADS_V3 ? (0, state_1.parseV3Instruction)(a.bytes) : null;
            if (ix !== null && ix.n === n + 1)
                parts.push(ix.instruction);
            else
                notes.push(unread({ part: 'instruction', step: n + 1 }));
        });
        if (steps[i].length < f.t.instructions)
            notes.push(unread({ part: 'instructions', read: steps[i].length, size: f.t.instructions }));
        if (f.t.instructions === 0)
            notes.push({ code: 'no-instructions', risk: 'not-judged', detail: {} });
        return { ...base, vault: (0, state_1.v3Vault)(multisig, f.t.authorityIndex), parts, notes };
    });
    return { held, closed: indexes.length - found.length };
}
/** Everything `check proposals` knows about one address. Null when it is not a Squads multisig, proposal or transaction. */
async function readProposals(rpc, address, o = {}) {
    const waitFloor = o.waitFloor ?? exports.WAIT_FLOOR_DEFAULT;
    const node = { rpc, slot: 0 };
    let acct = (await readAll(node, [address])).get(address) ?? null;
    if (acct === null)
        return null;
    let multisig = address;
    let asked = null;
    let state = (0, state_1.parseMultisigState)(acct.owner, acct.bytes);
    if (state === null) {
        const of = (0, state_1.belongsTo)(acct.owner, acct.bytes);
        if (of === null)
            return null;
        ({ multisig, index: asked } = of);
        acct = (await readAll(node, [multisig])).get(multisig) ?? null;
        state = acct === null ? null : (0, state_1.parseMultisigState)(acct.owner, acct.bytes);
        if (state === null)
            throw new rpc_1.RpcError(`the multisig ${multisig} did not read`);
    }
    const last = BigInt(o.last ?? exports.LAST_DEFAULT);
    for (let again = 0;; again += 1) {
        const read = await readNewest(node, multisig, state, last, asked);
        // The multisig once more, now that everything else is read. The first answer can come from a node that was behind, and then
        // a newer proposal was never looked for. When it changed, the reading starts again from it.
        const now = (await readAll(node, [multisig])).get(multisig) ?? null;
        if (now !== null && now.owner === acct.owner && now.bytes.equals(acct.bytes))
            return answer(rpc, node, { address, multisig, asked, state, acct: now, waitFloor, settled: true }, read);
        // What the last reading found is still told. Otherwise one member who keeps adding proposals would hide the others.
        if (again === STARTS_AGAIN_MAX)
            return answer(rpc, node, { address, multisig, asked, state, acct: acct, waitFloor, settled: false }, read);
        acct = now;
        state = now === null ? null : (0, state_1.parseMultisigState)(now.owner, now.bytes);
        if (state === null)
            throw new rpc_1.RpcError(`the multisig ${multisig} did not read`);
    }
}
/** The newest `last` transactions, and the one that was asked for. */
async function readNewest(node, multisig, state, last, asked) {
    const first = state.newest > last ? state.newest - last + 1n : 1n;
    const indexes = [];
    for (let i = state.newest; i >= first; i -= 1n)
        indexes.push(i);
    if (asked !== null && asked >= 1n && asked < first)
        indexes.push(asked);
    const { held, closed } = await (state.squads === 'v4' ? heldV4 : heldV3)(node, multisig, indexes, state.stale);
    return { held, parts: await named(node, held.map((h) => h.parts)), closed, older: first - 1n };
}
/** What was read, judged. */
async function answer(rpc, node, { address, multisig, asked, state, acct, waitFloor, settled }, { held, parts, closed, older }) {
    // The one that was asked for is judged or it is an error, never left out: the node can be behind, or it was closed meanwhile.
    if (asked !== null && !held.some((h) => h.proposal === address || h.transaction === address))
        throw new rpc_1.RpcError(`${address} is transaction ${asked}, and the node did not give it again with its multisig, whose newest is ${state.newest}`);
    const now = state;
    const judged = held.map((h, i) => {
        const actions = h.isConfig ? h.actions : (0, judge_1.ownSettings)(parts[i], multisig);
        const changes = [...(h.isConfig ? (0, judge_1.settingsChanges)(h.actions, now, waitFloor) : (0, judge_1.judgeInstructions)(parts[i], multisig, now, waitFloor)), ...h.notes];
        // An account whose name did not read can be anyone's, so the step that names it was not read in full.
        if (parts[i].some((ix) => [ix.programId, ...ix.accounts].some((k) => LOOKUP.test(k))))
            changes.push(unread({ part: 'lookup' }));
        return { h, actions, changes, open: isOpen(h.status, h.index, now.stale, h.isConfig) };
    });
    const waiting = judged.filter((j) => j.open);
    // Oldest first, so the answer does not depend on the order they were read in.
    const inOrder = [...waiting].sort((a, b) => (a.h.index < b.h.index ? -1 : 1));
    const together = (0, judge_1.judgeTogether)(inOrder.map((j) => ({ changes: j.changes, actions: j.actions, isConfig: j.h.isConfig })), now, waitFloor);
    const rows = judged.map(({ h, changes, open }) => {
        const n = inOrder.findIndex((j) => j.h === h);
        const all = n < 0 ? changes : together[n];
        return { index: h.index, proposal: h.proposal, transaction: h.transaction, status: h.status, since: h.since, approvals: h.approvals, creator: h.creator, vault: h.vault, open, risk: (0, judge_1.worst)(all.map((c) => c.risk)), changes: all, unread: all.filter((c) => c.code === 'not-read').length };
    });
    const settings = await (0, check_1.readMultisig)(rpc, multisig, acct, waitFloor).catch((e) => (e instanceof Error ? e.message : String(e)));
    return { multisig, state, settings: settings ?? 'not a Squads multisig', rows, closed, older, slot: node.slot, settled };
}
/** loader-v3 buffer: u32 1, Option<Pubkey> authority, then the code from byte 37. */
const CODE_AT = 37;
function upgradeCode(owner, b) {
    const buf = Buffer.from(b);
    if (owner !== decode_1.PROGRAMS.loaderV3 || buf.length <= CODE_AT || buf.readUInt32LE(0) !== 1 || buf[4] > 1)
        return null;
    let end = buf.length;
    while (end > CODE_AT && buf[end - 1] === 0)
        end -= 1;
    return { hash: (0, node_crypto_1.createHash)('sha256').update(buf.subarray(CODE_AT, end)).digest('hex'), writer: buf[4] === 1 ? (0, base58_1.base58Encode)(Uint8Array.from(buf.subarray(5, 37))) : null };
}
const units = (n, decimals) => {
    const s = n.padStart(decimals + 1, '0');
    const frac = decimals === 0 ? '' : s.slice(-decimals).replace(/0+$/, '');
    return `${decimals === 0 ? s : s.slice(0, -decimals)}${frac === '' ? '' : `.${frac}`}`;
};
const wait = (s) => (s === 0 ? 'none' : (0, program_1.durationWords)(s));
/** One change in a plain sentence. */
function changeWords(c) {
    const d = c.detail;
    const say = (() => {
        switch (c.code) {
            case 'threshold':
                return `Changes the approvals needed from ${d.from} to ${d.to}.`;
            case 'time-lock':
                return `Changes the waiting time from ${wait(Number(d.from))} to ${wait(Number(d.to))}.`;
            case 'member-add':
                return `Adds ${d.member} as a member.`;
            case 'member-remove':
                return `Removes ${d.member} as a member.`;
            case 'config-authority':
                return `Gives ${d.to} the power to change this multisig's settings without a vote.`;
            case 'config-authority-removed':
                return `Removes the address that could change this multisig's settings without a vote.`;
            case 'rent-collector':
                return d.to === null ? 'Removes the address that gets the account deposits back.' : `Sends the deposits of closed accounts to ${d.to}.`;
            case 'spending-limit-add':
                return `Lets ${d.members} member(s) spend up to ${d.amount} base units of ${d.mint === decode_1.PROGRAMS.system ? 'SOL' : `token ${d.mint}`} ${d.period === 'OneTime' ? 'once' : `every ${String(d.period).toLowerCase()}`} without a vote${d.destinations === 0 ? ', to any address' : ''}.`;
            case 'spending-limit-remove':
                return 'Removes a spending limit.';
            case 'program-upgrade':
                return `Replaces the code of program ${d.program}.`;
            case 'upgrade-authority':
                return d.to === null ? `Makes ${d.target} final: nobody can change its code any more.` : `Gives ${d.to} the power to change the code of ${d.target}.`;
            case 'token-authority':
                return d.to === null ? `Removes a control (${d.type}) of ${d.account}, a token or a token account, for good.` : `Gives ${d.to} a control (${d.type}) of ${d.account}, a token or a token account.`;
            case 'token-approve':
                return `Lets ${d.delegate} move up to ${d.amount} base units out of a token account.`;
            case 'token-revoke':
                return `Takes back an approval to spend from ${d.source}.`;
            case 'nonce-authority':
                return `Sets who controls a durable nonce, a way to sign now and send later: ${d.to}.`;
            case 'nonce-advance':
                return `Uses the durable nonce ${d.nonce}.`;
            case 'account-owner':
                return `Hands account ${d.account} to program ${d.to}.`;
            case 'stake-authority':
                return `Gives ${d.to} control (${d.role}) of stake account ${d.stake}.`;
            case 'stake-lockup':
                return `Changes the lockup of stake account ${d.stake}.`;
            case 'stake-withdraw':
                return `Takes ${units(String(d.lamports), 9)} SOL out of stake account ${d.stake}, to ${d.to}.`;
            case 'sol-transfer':
                return `Sends ${units(String(d.lamports), 9)} SOL to ${d.to}.`;
            case 'token-transfer':
                return typeof d.mint === 'string' && typeof d.decimals === 'number' ? `Sends ${units(String(d.amount), d.decimals)} of token ${d.mint} to token account ${d.to}.` : `Sends ${d.amount} base units of a token to token account ${d.to}.`;
            case 'token-account-open':
                return `Opens a token account for ${d.owner} for token ${d.mint}.`;
            case 'verified-build-record':
                return "Changes the public record of where a program's source code is published. It does not change any code.";
            case 'compute-budget':
                return 'Sets fee and size limits for the transaction. It changes nothing.';
            case 'other-multisig':
                return `Changes the settings (${d.change}) of another multisig, ${d.multisig}.`;
            case 'batch-empty':
                return 'This batch is empty. Transactions can be added while it is a draft.';
            case 'batch-partly-run':
                return `Already run: ${d.executed} of the ${d.size} transactions in this batch.`;
            case 'batch-step-closed':
                return `Transaction ${d.step} of this batch has run and its account is closed.`;
            case 'no-instructions':
                return 'It holds no instructions.';
            case 'not-read':
                return `Could not read ${d.part === 'batch' ? `more than ${d.read} of the ${d.size} transactions of this batch` : d.part === 'instructions' ? `more than ${d.read} of its ${d.size} instructions` : d.part === 'lookup' ? 'an address that it takes from a lookup table' : d.part === 'batch-step' ? `transaction ${d.step} of this batch` : d.part === 'instruction' ? `instruction ${d.step}` : `the ${d.part}`}.`;
            default:
                return `This tool does not decode this instruction of program ${d.program}, so it cannot say what it does.`;
        }
    })();
    if (!('leaves-threshold' in d))
        return d.together === 'not-every-order-tried' ? `${say} More changes of settings wait than this tool can try in every order, so check them together.` : say;
    const left = `${d['leaves-threshold']} of ${d['leaves-voters']} voters able to act, ${Number(d['leaves-time-lock']) > 0 ? `after ${wait(Number(d['leaves-time-lock']))}` : 'with no waiting time'}`;
    const fresh = Number(d['new-voters'] ?? 0);
    const who = fresh === 0 ? '' : fresh === 1 ? ' One of those voters is new, and that one alone can approve.' : ` ${fresh} of those voters are new, and they can approve without the others.`;
    return `${say} ${d.together === 'yes' ? 'Run with other proposals that wait, it leaves' : 'This leaves'} ${left}${d.weak === 'yes' ? ', which counts as weak' : ''}.${who}`;
}
const detailWords = (d) => Object.entries(d)
    .map(([k, v]) => ` ${k}=${v === null ? 'none' : v}`)
    .join('');
function proposalLine(a, r) {
    const at = r.status === 'approved' && r.since !== null ? ` can-run-from=${(0, rpc_1.iso)(r.since + a.state.timeLock)}` : '';
    return `PROPOSAL index=${r.index} status=${r.status} can-run=${r.status === 'not-read' ? 'unknown' : r.open ? 'yes' : 'no'} approvals=${r.approvals} of ${a.state.threshold} risk=${r.risk} since=${(0, rpc_1.iso)(r.since)}${at} creator=${r.creator ?? 'none'} vault=${r.vault ?? 'none'} proposal=${r.proposal} transaction=${r.transaction}`;
}
/** The code behind an upgrade that waits: its fingerprint, and whether anyone but the vault can still rewrite it. */
async function codeLines(node, r, say) {
    let notRead = 0;
    for (const c of r.changes.filter((x) => x.code === 'program-upgrade')) {
        const buffer = String(c.detail.buffer);
        const head = `CODE index=${r.index} program=${c.detail.program} buffer=${buffer}`;
        try {
            if (LOOKUP.test(buffer))
                throw new Error('its address is in a lookup table that did not read');
            const a = (await readAll(node, [buffer])).get(buffer) ?? null;
            const code = a === null ? null : upgradeCode(a.owner, a.bytes);
            if (code === null)
                throw new Error(a === null ? 'no account' : 'not a program buffer');
            const words = code.writer !== null && code.writer !== r.vault ? ` says=${JSON.stringify(`${code.writer} can still rewrite this code, so the fingerprint can change before the upgrade runs.`)}` : '';
            say(`${head} sha256=${code.hash} can-rewrite=${code.writer === null ? 'nobody' : code.writer === r.vault ? 'this vault' : code.writer}${words}`);
        }
        catch (e) {
            notRead += 1;
            say(`${head} NOT-READ (${e instanceof Error ? e.message : String(e)})`);
        }
    }
    return notRead;
}
/**
 * Exit code 0 when every proposal that can still run was read and none is high risk or undecoded, 1 when one is, 2 when
 * something did not read. Not read wins, as in the other checks.
 */
async function checkProposals(address, io) {
    let a;
    try {
        a = await readProposals(io.rpc, address, { ...(io.last === undefined ? {} : { last: io.last }), ...(io.waitFloor === undefined ? {} : { waitFloor: io.waitFloor }) });
    }
    catch (e) {
        io.say(`NOT-CHECKED ${address} ${e instanceof Error ? e.message : String(e)}`);
        return 2;
    }
    if (a === null) {
        io.say(`NOT-CHECKED ${address} not a Squads v4 or v3 multisig, proposal or transaction`);
        return 2;
    }
    const s = a.state;
    let notRead = 0;
    if (!a.settled) {
        notRead += 1;
        io.say(`NOT-CHECKED ${address} the multisig changed each time it was read, so a newer proposal can be missing. This is what the last reading found.`);
    }
    if (typeof a.settings === 'string') {
        notRead += 1;
        io.say(`MULTISIG ${a.multisig} NOT-READ (${a.settings})`);
    }
    else
        io.say(`${(0, check_1.multisigLine)(a.multisig, a.settings)} transactions=${a.state.newest}`);
    for (const r of a.rows) {
        const asked = r.proposal === address || r.transaction === address;
        if (!r.open && !asked && io.all !== true)
            continue;
        io.say(proposalLine(a, r));
        r.changes.forEach((c, i) => io.say(`CHANGE index=${r.index} step=${i + 1} what=${c.code} risk=${c.risk}${detailWords(c.detail)} says=${JSON.stringify(changeWords(c))}`));
        if (r.open)
            notRead += r.unread + (await codeLines({ rpc: io.rpc, slot: a.slot }, r, io.say));
    }
    const open = a.rows.filter((r) => r.open);
    const count = (risk) => open.filter((r) => r.risk === risk).length;
    io.say(`CHECK proposals: ${open.length} can still run (${count('high')} high, ${count('not-judged')} not judged, ${count('review')} review, ${count('low')} low), ${a.rows.length - open.length} finished or refused, ${a.closed} closed, ${a.older} older not looked at, ${notRead} part(s) not read`);
    return notRead > 0 ? 2 : count('high') + count('not-judged') > 0 ? 1 : 0;
}
