"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fieldWords = void 0;
exports.firstOf = firstOf;
exports.alertsOf = alertsOf;
exports.judge = judge;
exports.programDataOf = programDataOf;
exports.replayIncident = replayIncident;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const cctp_1 = require("../cctp");
const rpc_1 = require("../rpc");
const rules_1 = require("../rules");
const layout_1 = require("../realms/layout");
const base58_1 = require("../base58");
const tx_1 = require("../tx");
const wallet_1 = require("../wallet");
const fieldWords = (f) => Object.keys(f)
    .sort()
    .map((k) => `${k}=${f[k]}`)
    .join(' ');
exports.fieldWords = fieldWords;
/** The FIRST line's numbers from alert times and the attack time, all in seconds. */
function firstOf(times, attackS) {
    const known = times.filter((t) => typeof t === 'number').sort((a, b) => a - b);
    const first = known[0] ?? null;
    return { first, lead: first !== null && attackS !== null ? attackS - first : null, count: times.length, before: attackS === null ? 0 : known.filter((t) => t < attackS).length };
}
/** The alerts this repository's rules make for one transaction. */
function alertsOf(inc, programData, tx, knownStake) {
    return judge(inc, programData, tx, knownStake).alerts;
}
/** The alerts, and the instructions the rules could not read (printed as MALFORMED, never dropped; grant bug hunt L9). */
function judge(inc, programData, tx, knownStake) {
    const watched = {
        programs: inc.watch.programs.filter((p) => programData[p]).map((p) => ({ program: p, programData: programData[p] })),
        mints: inc.watch.mints,
        multisigs: inc.watch.multisigs,
        councilKeys: inc.watch.councilKeys,
    };
    const out = [];
    const judged = (0, rules_1.evaluateSolana)({ watched, seen: new Set(), firedNonces: new Set(), transactions: [tx], options: rules_1.RULES_AS_BUILT });
    const malformed = judged.malformed.map((m) => `sig=${m.signature} program=${m.programId} ${m.detail}`);
    for (const e of judged.events) {
        out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${(0, exports.fieldWords)(e.fields)}`, follow: [] });
    }
    for (const wallet of inc.watch.wallets) {
        const events = (0, wallet_1.walletEvents)(wallet, tx, knownStake ? { knownStake } : {});
        const burns = events.some((e) => e.kind === 'WALLET_OUTFLOW') ? (0, wallet_1.cctpBurnsBy)(wallet, tx) : [];
        events.forEach((e, i) => out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${(0, exports.fieldWords)(e.fields)}`, follow: i === 0 ? burns.map((b) => (0, cctp_1.burnLine)((0, rpc_1.iso)(tx.blockTime), tx.signature, b)) : [], ...(e.fields.amount === 'not-read' ? { amountUnread: true } : {}) }));
    }
    return { alerts: out, malformed };
}
/** A program account's programdata address (loader-v3 Program state: u32 2, then 32 bytes), or null. */
async function programDataOf(rpc, program) {
    const a = await (0, rpc_1.accountBytes)(rpc, program);
    if (!a || a.bytes.length < 36 || a.bytes.readUInt32LE(0) !== 2)
        return null;
    return (0, base58_1.base58Encode)(Uint8Array.from(a.bytes.subarray(4, 36)));
}
async function replayIncident(inc, io) {
    const { rpc, say } = io;
    say(`INCIDENT ${inc.id} ${inc.name}`);
    try {
        const w = inc.watch;
        say(`WATCH ${inc.id} wallets=${w.wallets.join(',') || 'none'} programs=${w.programs.join(',') || 'none'} mints=${w.mints.join(',') || 'none'}${io.knownStake && io.knownStake.size > 0 ? ` stake=${[...io.knownStake].join(',')}` : ''}`);
        const programData = {};
        let unread = 0;
        for (const p of w.programs) {
            const pd = await programDataOf(rpc, p);
            if (pd)
                programData[p] = pd;
            else
                unread += 1;
            say(`PROGRAMDATA ${inc.id} ${p} ${pd ?? 'not read (its program account is not an upgradeable program, or did not read)'}`);
        }
        const sigs = new Map();
        for (const s of inc.signatures)
            sigs.set(s.sig, s.label);
        const listed = new Set(inc.signatures.map((s) => s.sig));
        say(`READ ${inc.id} listed txs=${sigs.size} complete`);
        // Each window's listing, kept to check it against the listed transactions read below (grant break g8, 2026-12-18).
        const listings = [];
        for (const win of inc.windows) {
            const toS = Date.parse(win.to) / 1000;
            if (win.before) {
                // The start point must read, and be after the window's end, or the listing could start inside the window.
                const b = await rpc('getTransaction', [win.before, { encoding: 'json', maxSupportedTransactionVersion: rpc_1.MAX_TX_VERSION, commitment: 'confirmed' }]);
                // A start handed over at a newer version is never trusted, not even its block time (AG CC438 F1, 2026-12-19).
                (0, tx_1.refuseNewerTxVersion)(b);
                const bt = b && typeof b === 'object' && typeof b.blockTime === 'number' ? b.blockTime : null;
                if (bt === null || bt <= toS) {
                    unread += 1;
                    say(`START ${inc.id} ${win.address} before=${win.before} not read${bt !== null ? ` (its block time ${(0, rpc_1.iso)(bt)} is not after ${win.to})` : ''}`);
                    continue;
                }
                say(`START ${inc.id} ${win.address} before=${win.before} time=${(0, rpc_1.iso)(bt)}`);
            }
            const r = await (0, rpc_1.windowOf)(rpc, win.address, Date.parse(win.from) / 1000, toS, 200, win.before, (page, n, oldest) => say(`PROGRESS ${inc.id} signatures ${win.address} page=${page} in-window=${n} oldest-seen=${(0, rpc_1.iso)(oldest)}`));
            listings.push({ address: win.address, fromS: Date.parse(win.from) / 1000, toS, sigs: new Set(r.rows.map((x) => x.signature)) });
            const rows = [...r.rows].reverse();
            const capped = rows.length > io.maxTx;
            for (const row of rows.slice(0, io.maxTx))
                if (!sigs.has(row.signature))
                    sigs.set(row.signature, win.address);
            say(`READ ${inc.id} ${win.address} txs=${Math.min(rows.length, io.maxTx)} ${capped ? 'CAP' : r.status}`);
            // A window cut at the cap is not read whole either (grant break g7, 2026-12-18).
            if (capped || r.status === 'PARTIAL' || r.status === 'UNTIMED')
                unread += 1;
        }
        const alerts = [];
        let attackS = null;
        let seen = 0;
        let txUnread = 0;
        for (const [sig, label] of sigs) {
            if (seen > 0 && seen % rpc_1.PROGRESS_EVERY === 0)
                say(`PROGRESS ${inc.id} transactions read=${seen} of ${sigs.size}`);
            seen += 1;
            const raw = await rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: rpc_1.MAX_TX_VERSION, commitment: 'confirmed' }]);
            if (!raw) {
                txUnread += 1;
                say(`SKIP ${inc.id} sig=${sig} not found`);
                continue;
            }
            let tx;
            try {
                tx = (0, tx_1.readTransaction)(sig, raw);
            }
            catch (e) {
                if (!(e instanceof tx_1.TxReadError) || e instanceof tx_1.TxVersionReadError)
                    throw e;
                txUnread += 1;
                say(`SKIP ${inc.id} sig=${sig} ${e.message}`);
                continue;
            }
            if (tx.innerUnread)
                say((0, tx_1.innerUnreadLine)(sig));
            const t = tx.blockTime ?? null;
            // A listed transaction that names a window's address inside that window must be in that window's listing; if it
            // is not, the listing did not read whole, whatever its status word says.
            if (listed.has(sig) && t !== null) {
                const named = new Set([...(tx.signers ?? []), ...tx.instructions.flatMap((ix) => [ix.programId, ...ix.accounts]), ...(tx.balances?.keys ?? [])]);
                for (const l of listings)
                    if (t >= l.fromS && t <= l.toS && named.has(l.address) && !l.sigs.has(sig)) {
                        unread += 1;
                        say(`LISTING ${inc.id} ${l.address} not read whole: it does not hold the listed transaction ${sig}, which names it inside the window`);
                    }
            }
            if (label === inc.attack && t !== null)
                attackS = t;
            const j = judge(inc, programData, tx, io.knownStake);
            // An alert whose amount did not read is printed (never silent) but earns no alert time, and an instruction the rules
            // could not read (MALFORMED) or inner instructions the node did not record leave the transaction not read whole
            // (grant break g2, g6, 2026-12-18).
            for (const a of j.alerts) {
                if (!a.amountUnread)
                    alerts.push({ t, line: a.line });
                say(`ALERT ${inc.id} ${(0, rpc_1.iso)(t)} ${a.line}${a.amountUnread ? ' (not counted: its amount did not read)' : ''}`);
                for (const f of a.follow)
                    say(`FOLLOW ${inc.id} ${f}`);
            }
            for (const m of j.malformed)
                say(`MALFORMED ${inc.id} ${m}`);
            if (tx.innerUnread || j.malformed.length > 0 || j.alerts.some((a) => a.amountUnread))
                txUnread += 1;
        }
        if (inc.realmsProposal) {
            const a = await (0, rpc_1.accountBytes)(rpc, inc.realmsProposal);
            if (a) {
                const p = (0, layout_1.decodeProposal)(a.bytes);
                say(`DAO ${inc.id} proposal=${inc.realmsProposal} drafted=${(0, rpc_1.iso)(p.draftAt)} lead-to-attack=${attackS === null ? 'none' : attackS - p.draftAt}`);
            }
            else {
                unread += 1;
                say(`DAO ${inc.id} proposal=${inc.realmsProposal} not read`);
            }
        }
        const f = firstOf(alerts.map((a) => a.t), attackS);
        const notRead = unread + txUnread;
        say(`FIRST ${inc.id} attack=${(0, rpc_1.iso)(attackS)} first-alert=${(0, rpc_1.iso)(f.first)} lead=${f.lead === null ? 'none' : f.lead} alerts=${f.count} before-attack=${f.before}${notRead > 0 ? ` not-read=${notRead}` : ''}`);
        if (inc.note)
            say(`NOTE ${inc.id} ${inc.note}`);
        if (notRead > 0) {
            say(`INCIDENT ${inc.id} not read: ${txUnread} of ${sigs.size} transactions${unread > 0 ? `, and ${unread} other read${unread === 1 ? '' : 's'} (a programdata account, a window listing or the DAO proposal)` : ''}`);
            return false;
        }
        say(`INCIDENT ${inc.id} done`);
        return true;
    }
    catch (e) {
        say(`INCIDENT ${inc.id} stopped: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
}
