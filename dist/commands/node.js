"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NODE_SLOTS_TRIED = exports.NODE_BEHIND = void 0;
exports.versionCounts = versionCounts;
exports.checkNode = checkNode;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const rpc_1 = require("../rpc");
/**
 * `check node`: can this tool still read what the chain carries? It reads one recent finalized block with every
 * transaction's accounts at MAX_TX_VERSION and counts the transaction versions in it. A node that refuses the block for a
 * transaction's version (-32015) means the chain carries a format newer than this tool reads, so every other command would
 * miss transactions: that is exit code 2, never a pass. It also says what an older reader would get from the same block,
 * because a node refuses a whole block to a reader that asks for a lower version than one transaction in it.
 *
 * Its lines are signed: TO-3574 to TO-3577 and TO-3581 (2026-12-18); the usage, help and error lines are TO-3572,
 * TO-3573 and TO-3578 in src/cli.ts.
 */
/** How far behind the newest finalized slot the block is read, so the node surely still holds it. */
exports.NODE_BEHIND = 64;
/** Slots tried in all, going back one at a time, when a slot was skipped or its block is not available. */
exports.NODE_SLOTS_TRIED = 4;
/** Node codes for a slot with no block (skipped) or a block the node does not hold yet or any more. */
const NO_BLOCK_CODES = new Set([-32004, -32007, -32009]);
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Counts by version: legacy, then each number. A transaction with no version field is counted as unknown. */
function versionCounts(block) {
    const txs = isRecord(block) && Array.isArray(block.transactions) ? block.transactions : null;
    if (txs === null)
        throw new rpc_1.RpcError('getBlock answered no transaction list');
    const byVersion = new Map();
    let legacy = 0;
    let unknown = 0;
    for (const t of txs) {
        const v = isRecord(t) ? t.version : undefined;
        if (v === 'legacy')
            legacy += 1;
        else if (typeof v === 'number' && Number.isInteger(v) && v >= 0)
            byVersion.set(v, (byVersion.get(v) ?? 0) + 1);
        else
            unknown += 1;
    }
    return { total: txs.length, legacy, byVersion, unknown };
}
async function checkNode(io) {
    const { rpc, say } = io;
    const newest = Number(await rpc('getSlot', [{ commitment: 'finalized' }]));
    if (!Number.isInteger(newest) || newest <= exports.NODE_BEHIND)
        throw new rpc_1.RpcError('getSlot answered no slot');
    for (let i = 0; i < exports.NODE_SLOTS_TRIED; i += 1) {
        const slot = newest - exports.NODE_BEHIND - i;
        let block;
        try {
            block = await rpc('getBlock', [slot, { encoding: 'json', transactionDetails: 'accounts', rewards: false, maxSupportedTransactionVersion: rpc_1.MAX_TX_VERSION, commitment: 'finalized' }]);
        }
        catch (e) {
            if (e instanceof rpc_1.RpcError && e.txVersion !== null) {
                say(`NODE slot=${slot} REFUSED: the block holds a version ${e.txVersion} transaction and this tool reads up to version ${rpc_1.MAX_TX_VERSION}`);
                say('NODE every command of this tool would miss such transactions; update solana-fundflow-watch');
                say('CHECK node: not read (a newer transaction version)');
                return 2;
            }
            if (e instanceof rpc_1.RpcError && e.code !== null && NO_BLOCK_CODES.has(e.code))
                continue;
            throw e;
        }
        if (block === null)
            continue;
        const c = versionCounts(block);
        const newer = [...c.byVersion.entries()].filter(([v]) => v > rpc_1.MAX_TX_VERSION).reduce((n, [, k]) => n + k, 0);
        const parts = [`legacy=${c.legacy}`, ...[...c.byVersion.entries()].sort((a, b) => a[0] - b[0]).map(([v, k]) => `version-${v}=${k}`)];
        if (c.unknown > 0)
            parts.push(`no-version=${c.unknown}`);
        say(`NODE slot=${slot} transactions=${c.total} ${parts.join(' ')} reads-up-to=version-${rpc_1.MAX_TX_VERSION}`);
        // A block with no transactions shows nothing about what the chain carries: the next slot is tried (grant bug hunt L4).
        if (c.total === 0)
            continue;
        // What a reader that asks for a lower version would get: the node refuses it the whole block when one transaction
        // in it is newer than it asked for (measured on mainnet 2026-12-18).
        for (let v = rpc_1.MAX_TX_VERSION - 1; v >= 0; v -= 1) {
            const above = [...c.byVersion.entries()].filter(([k]) => k > v).reduce((n, [, k]) => n + k, 0);
            if (above > 0)
                say(`NODE a reader that asks for up to version ${v} is refused this block (${above} of ${c.total} transactions are newer)`);
        }
        if (c.byVersion.size > 0)
            say(`NODE a reader that asks for no version is refused this block (${c.total - c.legacy - c.unknown} of ${c.total} transactions are not legacy)`);
        if (newer > 0 || c.unknown > 0) {
            say(`CHECK node: not read (${newer + c.unknown} of ${c.total} transactions this tool cannot place)`);
            return 2;
        }
        say(`CHECK node: read, every transaction in the block is version ${rpc_1.MAX_TX_VERSION} or older`);
        return 0;
    }
    say(`CHECK node: not read (no block in ${exports.NODE_SLOTS_TRIED} slots from ${newest - exports.NODE_BEHIND})`);
    return 2;
}
