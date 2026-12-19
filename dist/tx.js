"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.innerUnreadLine = exports.TxVersionReadError = exports.TxReadError = void 0;
exports.refuseNewerTxVersion = refuseNewerTxVersion;
exports.readTransaction = readTransaction;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const base58_1 = require("./base58");
const rpc_1 = require("./rpc");
class TxReadError extends Error {
    constructor(what) {
        super(`a transaction did not read: ${what}`);
        this.name = 'TxReadError';
    }
}
exports.TxReadError = TxReadError;
/**
 * A transaction the node handed over at a version this tool cannot read (it did not refuse it). Still a TxReadError,
 * but no command may pass it over as one malformed transaction: every caller lets it through, so the command stops
 * with a non-zero exit exactly as it does on a -32015 refusal.
 */
class TxVersionReadError extends TxReadError {
    txVersion;
    constructor(version) {
        super(`version ${version}`);
        this.message = (0, rpc_1.txVersionHandedLine)('getTransaction', version);
        this.txVersion = version;
    }
}
exports.TxVersionReadError = TxVersionReadError;
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAmount = (v) => typeof v === 'string' && /^[0-9]{1,40}$/.test(v);
const isLamports = (v) => Number.isSafeInteger(v) && v >= 0;
/**
 * The line for a transaction whose inner instructions the node did not record. Each command that reads transactions
 * prints it and counts the transaction as not read whole (grant bug hunt L8, 2026-12-18: `null` was read as "none").
 */
const innerUnreadLine = (sig) => `INNER-NOT-READ sig=${sig} the node did not record this transaction's inner instructions, so what other programs did in it is not judged`;
exports.innerUnreadLine = innerUnreadLine;
/**
 * Throws TxVersionReadError when a `getTransaction` answer carries a version newer than this tool reads, at the top
 * level (where Solana puts it) or inside `transaction` (AG CC438 F2, 2026-12-19). Every `getTransaction` answer goes
 * through this before any part of it is used, its block time included (AG CC438 F1: the incident window start).
 */
function refuseNewerTxVersion(r) {
    if (!isRecord(r))
        return;
    for (const raw of [r.version, isRecord(r.transaction) ? r.transaction.version : undefined]) {
        const v = (0, rpc_1.unreadableTxVersion)(raw);
        if (v !== null)
            throw new TxVersionReadError(v);
    }
}
/** A `getTransaction` answer in the "json" encoding: keys resolved (lookup tables included), inner instructions flattened. */
function readTransaction(signature, r) {
    const bad = (what) => {
        throw new TxReadError(what);
    };
    refuseNewerTxVersion(r);
    if (!isRecord(r) || !isRecord(r.transaction) || !isRecord(r.transaction.message) || !isRecord(r.meta) || !Number.isSafeInteger(r.slot))
        return bad('shape');
    const message = r.transaction.message;
    if (!Array.isArray(message.accountKeys) || !message.accountKeys.every((k) => typeof k === 'string'))
        return bad('account keys');
    const keys = [...message.accountKeys];
    const loaded = isRecord(r.meta.loadedAddresses) ? r.meta.loadedAddresses : {};
    for (const part of [loaded.writable, loaded.readonly]) {
        if (part === undefined)
            continue;
        if (!Array.isArray(part) || !part.every((k) => typeof k === 'string'))
            return bad('loaded addresses');
        keys.push(...part);
    }
    const ix = (raw) => {
        if (!isRecord(raw) || !Number.isSafeInteger(raw.programIdIndex) || !Array.isArray(raw.accounts) || typeof raw.data !== 'string')
            return bad('instruction');
        const programId = keys[raw.programIdIndex];
        const data = (0, base58_1.base58Decode)(raw.data);
        const accounts = raw.accounts.map((i) => (Number.isSafeInteger(i) ? keys[i] : undefined));
        if (programId === undefined || data === undefined || accounts.some((a) => a === undefined))
            return bad('instruction index');
        return { programId, accounts: accounts, data };
    };
    if (!Array.isArray(message.instructions))
        return bad('instructions');
    const inner = Array.isArray(r.meta.innerInstructions) ? r.meta.innerInstructions : [];
    const flat = [];
    const isInner = [];
    message.instructions.forEach((t, i) => {
        flat.push(ix(t));
        isInner.push(false);
        for (const group of inner)
            if (isRecord(group) && group.index === i && Array.isArray(group.instructions))
                for (const g of group.instructions) {
                    flat.push(ix(g));
                    isInner.push(true);
                }
    });
    const header = isRecord(message.header) ? message.header : undefined;
    const required = header?.numRequiredSignatures;
    const signers = Number.isSafeInteger(required) && required >= 1 && required <= message.accountKeys.length ? message.accountKeys.slice(0, required) : undefined;
    const balances = readBalances(keys, r.meta);
    const balancesUnread = !balances && (r.meta.preBalances !== undefined || r.meta.postBalances !== undefined);
    const innerUnread = r.meta.innerInstructions === null;
    const blockTime = Number.isSafeInteger(r.blockTime) && r.blockTime > 0 ? r.blockTime : undefined;
    return { signature, slot: r.slot, success: r.meta.err === null || r.meta.err === undefined, instructions: flat, inner: isInner, ...(signers ? { signers } : {}), ...(balances ? { balances } : {}), ...(balancesUnread ? { balancesUnread: true } : {}), ...(innerUnread ? { innerUnread: true } : {}), ...(blockTime !== undefined ? { blockTime } : {}) };
}
function tokenBalances(raw, keyCount) {
    if (raw === undefined || raw === null)
        return [];
    if (!Array.isArray(raw))
        return undefined;
    const out = [];
    for (const t of raw) {
        if (!isRecord(t) || !Number.isSafeInteger(t.accountIndex) || t.accountIndex < 0 || t.accountIndex >= keyCount)
            return undefined;
        if (typeof t.mint !== 'string' || !isRecord(t.uiTokenAmount) || !isAmount(t.uiTokenAmount.amount) || !Number.isSafeInteger(t.uiTokenAmount.decimals))
            return undefined;
        out.push({ accountIndex: t.accountIndex, mint: t.mint, owner: typeof t.owner === 'string' ? t.owner : null, amount: BigInt(t.uiTokenAmount.amount), decimals: t.uiTokenAmount.decimals });
    }
    return out;
}
/**
 * The balances `meta` carries, or undefined when any part is not in the shape (nothing is then read from them). One
 * balance at or above 2^53 lamports is not held exactly by a JSON number: that one balance is null and the rest are read
 * (grant bug hunt M6, 2026-12-18: before, one such account anywhere in a transaction switched the outflow rule off).
 */
function readBalances(keys, meta) {
    const { fee, preBalances, postBalances } = meta;
    if (!isLamports(fee) || !Array.isArray(preBalances) || !Array.isArray(postBalances))
        return undefined;
    const isWhole = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
    if (preBalances.length !== keys.length || postBalances.length !== keys.length || !preBalances.every(isWhole) || !postBalances.every(isWhole))
        return undefined;
    const exact = (b) => (Number.isSafeInteger(b) ? BigInt(b) : null);
    const preTokens = tokenBalances(meta.preTokenBalances, keys.length);
    const postTokens = tokenBalances(meta.postTokenBalances, keys.length);
    if (!preTokens || !postTokens)
        return undefined;
    return { keys: [...keys], fee: BigInt(fee), pre: preBalances.map(exact), post: postBalances.map(exact), preTokens, postTokens };
}
