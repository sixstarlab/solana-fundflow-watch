"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fieldWords = void 0;
exports.firstOf = firstOf;
exports.alertsOf = alertsOf;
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
    const watched = {
        programs: inc.watch.programs.filter((p) => programData[p]).map((p) => ({ program: p, programData: programData[p] })),
        mints: inc.watch.mints,
        multisigs: inc.watch.multisigs,
        councilKeys: inc.watch.councilKeys,
    };
    const out = [];
    for (const e of (0, rules_1.evaluateSolana)({ watched, seen: new Set(), firedNonces: new Set(), transactions: [tx], options: rules_1.RULES_AS_BUILT }).events) {
        out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${(0, exports.fieldWords)(e.fields)}`, follow: [] });
    }
    for (const wallet of inc.watch.wallets) {
        const events = (0, wallet_1.walletEvents)(wallet, tx, knownStake ? { knownStake } : {});
        const burns = events.some((e) => e.kind === 'WALLET_OUTFLOW') ? (0, wallet_1.cctpBurnsBy)(wallet, tx) : [];
        events.forEach((e, i) => out.push({ line: `${e.alertId} ${e.kind} sig=${e.signature} ${(0, exports.fieldWords)(e.fields)}`, follow: i === 0 ? burns.map((b) => (0, cctp_1.burnLine)((0, rpc_1.iso)(tx.blockTime), tx.signature, b)) : [] }));
    }
    return out;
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
        for (const p of w.programs) {
            const pd = await programDataOf(rpc, p);
            if (pd)
                programData[p] = pd;
            say(`PROGRAMDATA ${inc.id} ${p} ${pd ?? 'none'}`);
        }
        const sigs = new Map();
        for (const s of inc.signatures)
            sigs.set(s.sig, s.label);
        say(`READ ${inc.id} listed txs=${sigs.size} complete`);
        for (const win of inc.windows) {
            const r = await (0, rpc_1.windowOf)(rpc, win.address, Date.parse(win.from) / 1000, Date.parse(win.to) / 1000, 200, undefined, (page, n, oldest) => say(`PROGRESS ${inc.id} signatures ${win.address} page=${page} in-window=${n} oldest-seen=${(0, rpc_1.iso)(oldest)}`));
            const rows = [...r.rows].reverse();
            const capped = rows.length > io.maxTx;
            for (const row of rows.slice(0, io.maxTx))
                if (!sigs.has(row.signature))
                    sigs.set(row.signature, win.address);
            say(`READ ${inc.id} ${win.address} txs=${Math.min(rows.length, io.maxTx)} ${capped ? 'CAP' : r.status}`);
        }
        const alerts = [];
        let attackS = null;
        let seen = 0;
        for (const [sig, label] of sigs) {
            if (seen > 0 && seen % rpc_1.PROGRESS_EVERY === 0)
                say(`PROGRESS ${inc.id} transactions read=${seen} of ${sigs.size}`);
            seen += 1;
            const raw = await rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: rpc_1.MAX_TX_VERSION, commitment: 'confirmed' }]);
            if (!raw) {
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
                say(`SKIP ${inc.id} sig=${sig} ${e.message}`);
                continue;
            }
            const t = tx.blockTime ?? null;
            if (label === inc.attack && t !== null)
                attackS = t;
            for (const a of alertsOf(inc, programData, tx, io.knownStake)) {
                alerts.push({ t, line: a.line });
                say(`ALERT ${inc.id} ${(0, rpc_1.iso)(t)} ${a.line}`);
                for (const f of a.follow)
                    say(`FOLLOW ${inc.id} ${f}`);
            }
        }
        if (inc.realmsProposal) {
            const a = await (0, rpc_1.accountBytes)(rpc, inc.realmsProposal);
            if (a) {
                const p = (0, layout_1.decodeProposal)(a.bytes);
                say(`DAO ${inc.id} proposal=${inc.realmsProposal} drafted=${(0, rpc_1.iso)(p.draftAt)} lead-to-attack=${attackS === null ? 'none' : attackS - p.draftAt}`);
            }
            else
                say(`DAO ${inc.id} proposal=${inc.realmsProposal} not read`);
        }
        const f = firstOf(alerts.map((a) => a.t), attackS);
        say(`FIRST ${inc.id} attack=${(0, rpc_1.iso)(attackS)} first-alert=${(0, rpc_1.iso)(f.first)} lead=${f.lead === null ? 'none' : f.lead} alerts=${f.count} before-attack=${f.before}`);
        if (inc.note)
            say(`NOTE ${inc.id} ${inc.note}`);
        say(`INCIDENT ${inc.id} done`);
        return true;
    }
    catch (e) {
        say(`INCIDENT ${inc.id} stopped: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
}
