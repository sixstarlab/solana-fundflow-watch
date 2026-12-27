"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.v3Vault = exports.v3Instruction = exports.v3Transaction = exports.v4Vault = exports.v4BatchItem = exports.v4Proposal = exports.v4Transaction = exports.STATUSES = exports.VOTE = exports.SQUADS_V3 = void 0;
exports.parseMultisigState = parseMultisigState;
exports.parseProposal = parseProposal;
exports.parseStoredTransaction = parseStoredTransaction;
exports.parseBatchItem = parseBatchItem;
exports.parseV3Transaction = parseV3Transaction;
exports.parseV3Instruction = parseV3Instruction;
exports.belongsTo = belongsTo;
exports.canStillRun = canStillRun;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const base58_1 = require("../base58");
const curve_1 = require("../curve");
const decode_1 = require("../decode");
/**
 * WHAT SQUADS KEEPS ON THE CHAIN, v4 and v3. Pure: bytes in, typed fields out. Nothing here reads a chain.
 *
 * Layouts, each read from public source:
 *   Squads v4   Squads-Protocol/v4 programs/squads_multisig_program/src/state: multisig.rs, proposal.rs,
 *               vault_transaction.rs, config_transaction.rs, batch.rs, and seeds.rs for the addresses
 *   Squads v3   Squads-Protocol/squads-mpl @ 3440b743 programs/squads-mpl/src: state.rs (Ms, MsTransaction,
 *               MsInstruction) and account.rs (the seeds)
 * Every parser answers null for bytes that do not fit whole. Nothing is ever filled in with a default.
 */
exports.SQUADS_V3 = 'SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu';
const disc = (name) => (0, node_crypto_1.createHash)('sha256').update(name).digest().subarray(0, 8).toString('hex');
const V4 = { multisig: disc('account:Multisig'), proposal: disc('account:Proposal'), vault: disc('account:VaultTransaction'), config: disc('account:ConfigTransaction'), batch: disc('account:Batch'), batchItem: disc('account:VaultBatchTransaction') };
const V3 = { multisig: disc('account:Ms'), transaction: disc('account:MsTransaction'), instruction: disc('account:MsInstruction') };
const discOf = (b) => Buffer.from(b.subarray(0, 8)).toString('hex');
/** A forward reader. A read past the end throws `Short`, which `whole` turns into null. */
class Short extends Error {
}
class Reader {
    b;
    at;
    constructor(b, at = 0) {
        this.b = b;
        this.at = at;
    }
    take(n) {
        if (this.b.length - this.at < n)
            throw new Short();
        this.at += n;
        return this.b.subarray(this.at - n, this.at);
    }
    u8() {
        return this.take(1)[0];
    }
    u16() {
        return this.take(2).readUInt16LE(0);
    }
    u32() {
        return this.take(4).readUInt32LE(0);
    }
    u64() {
        return this.take(8).readBigUInt64LE(0);
    }
    i64() {
        return this.take(8).readBigInt64LE(0);
    }
    key() {
        return (0, base58_1.base58Encode)(Uint8Array.from(this.take(32)));
    }
    /** A Borsh Vec: its length, then its items. The length is checked against the bytes left before anything is built. */
    list(size, read) {
        const n = this.u32();
        if (n * size > this.b.length - this.at)
            throw new Short();
        return Array.from({ length: n }, read);
    }
    bytes() {
        return Uint8Array.from(this.take(this.u32()));
    }
}
function whole(b, kind, read) {
    if (b.length < 8 || discOf(b) !== kind)
        return null;
    try {
        return read(new Reader(Buffer.from(b), 8));
    }
    catch (e) {
        if (e instanceof Short)
            return null;
        throw e;
    }
}
/** The Vote permission of a v4 member (Initiate 1, Vote 2, Execute 4). */
exports.VOTE = 2;
function parseMultisigState(owner, b) {
    if (owner === decode_1.PROGRAMS.squadsV4)
        return whole(b, V4.multisig, (r) => {
            r.key();
            const authority = r.key();
            const threshold = r.u16();
            const timeLock = r.u32();
            const newest = r.u64();
            const stale = r.u64();
            if (r.u8() === 1)
                r.key();
            r.u8();
            const members = r.list(33, () => ({ key: r.key(), votes: (r.u8() & exports.VOTE) !== 0 }));
            return { squads: 'v4', threshold, timeLock, newest, stale, voters: members.filter((m) => m.votes).map((m) => m.key), members: members.length, configAuthority: authority === decode_1.PROGRAMS.system ? null : authority };
        });
    if (owner === exports.SQUADS_V3)
        return whole(b, V3.multisig, (r) => {
            const threshold = r.u16();
            r.u16();
            const newest = BigInt(r.u32());
            const stale = BigInt(r.u32());
            r.u8();
            r.key();
            r.u8();
            const keys = r.list(32, () => r.key());
            return { squads: 'v3', threshold, timeLock: 0, newest, stale, voters: keys, members: keys.length, configAuthority: null };
        });
    return null;
}
exports.STATUSES = ['draft', 'active', 'rejected', 'approved', 'executing', 'executed', 'cancelled'];
const V3_STATUSES = ['draft', 'active', 'approved', 'executed', 'rejected', 'cancelled'];
/** The last second a date can hold (ECMAScript time values, 8.64e15 milliseconds), less the longest waiting time that can be added. */
const LAST_SECOND = 8.64e12 - 2 ** 32;
/** The approvals a proposal holds, each voter once. */
const distinct = (keys) => new Set(keys).size;
function parseProposal(b) {
    return whole(b, V4.proposal, (r) => {
        const multisig = r.key();
        const index = r.u64();
        const status = exports.STATUSES[r.u8()];
        if (status === undefined)
            return null;
        const since = status === 'executing' ? null : Number(r.i64());
        // A number no clock can show was never written by Squads, so these bytes are not a proposal.
        if (since !== null && Math.abs(since) > LAST_SECOND)
            return null;
        r.u8();
        const approvals = distinct(r.list(32, () => r.key()));
        r.list(32, () => r.key());
        r.list(32, () => r.key());
        return { multisig, index, status, since, approvals };
    });
}
/** VaultTransactionMessage as the program keeps it: signer counts, keys, compiled instructions, lookups. Null when an index points past the accounts. */
function storedMessage(r) {
    r.take(3);
    const keys = r.list(32, () => r.key());
    const compiled = r.list(9, () => ({ program: r.u8(), accounts: r.bytes(), data: r.bytes() }));
    const lookups = r.list(40, () => ({ table: r.key(), writable: r.bytes(), readonly: r.bytes() }));
    const all = [...keys, ...lookups.flatMap((l) => [...l.writable].map((n) => `lookup:${l.table}:writable:${n}`)), ...lookups.flatMap((l) => [...l.readonly].map((n) => `lookup:${l.table}:readonly:${n}`))];
    const out = [];
    for (const c of compiled) {
        const programId = all[c.program];
        const accounts = [...c.accounts].map((n) => all[n]);
        if (programId === undefined || accounts.some((a) => a === undefined))
            return null;
        out.push({ programId, accounts: accounts, data: c.data });
    }
    return out;
}
const CONFIG_CREATE = (0, node_crypto_1.createHash)('sha256').update('global:config_transaction_create').digest().subarray(0, 8);
function parseStoredTransaction(b) {
    const head = (r) => ({ multisig: r.key(), creator: r.key(), index: r.u64() });
    const vault = whole(b, V4.vault, (r) => {
        const h = head(r);
        r.u8();
        const vaultIndex = r.u8();
        r.u8();
        r.bytes();
        const instructions = storedMessage(r);
        return instructions === null ? null : { kind: 'vault', ...h, vaultIndex, instructions };
    });
    if (vault !== null)
        return vault;
    const batch = whole(b, V4.batch, (r) => {
        const h = head(r);
        r.u8();
        const vaultIndex = r.u8();
        r.u8();
        return { kind: 'batch', ...h, vaultIndex, size: r.u32(), executed: r.u32() };
    });
    if (batch !== null)
        return batch;
    return whole(b, V4.config, (r) => {
        const h = head(r);
        r.u8();
        // The actions are kept as `config_transaction_create` took them, so its decoder reads them: the same Vec, then no memo.
        const data = Uint8Array.from([...CONFIG_CREATE, ...b.subarray(81), 0]);
        try {
            const d = (0, decode_1.decodeInstruction)({ programId: decode_1.PROGRAMS.squadsV4, accounts: [h.multisig, h.multisig, h.creator], data }, { squadsProposals: true });
            return d.kind === 'SquadsConfigProposal' ? { kind: 'config', ...h, actions: d.actions } : null;
        }
        catch (e) {
            if (e instanceof decode_1.SolDecodeError)
                return null;
            throw e;
        }
    });
}
/** One transaction of a v4 batch. */
function parseBatchItem(b) {
    return whole(b, V4.batchItem, (r) => {
        r.u8();
        r.bytes();
        return storedMessage(r);
    });
}
function parseV3Transaction(b) {
    return whole(b, V3.transaction, (r) => {
        const creator = r.key();
        const multisig = r.key();
        const index = BigInt(r.u32());
        const authorityIndex = r.u32();
        r.u8();
        const status = V3_STATUSES[r.u8()];
        const instructions = r.u8();
        r.u8();
        const approvals = distinct(r.list(32, () => r.key()));
        return status === undefined ? null : { creator, multisig, index, authorityIndex, status, since: null, instructions, approvals };
    });
}
function parseV3Instruction(b) {
    return whole(b, V3.instruction, (r) => {
        const programId = r.key();
        const accounts = r.list(34, () => {
            const k = r.key();
            r.take(2);
            return k;
        });
        const data = r.bytes();
        return { n: r.u8(), instruction: { programId, accounts, data } };
    });
}
/** The multisig a proposal or transaction account belongs to, and its number; null for any other account. */
function belongsTo(owner, b) {
    if (owner === exports.SQUADS_V3)
        return parseV3Transaction(b);
    if (owner !== decode_1.PROGRAMS.squadsV4)
        return null;
    return whole(b, V4.proposal, (r) => ({ multisig: r.key(), index: r.u64() })) ?? ([V4.vault, V4.config, V4.batch].includes(discOf(b)) ? whole(b, discOf(b), (r) => ({ multisig: r.key(), index: (r.key(), r.u64()) })) : null);
}
const bytesOf = (address) => {
    const b = (0, base58_1.base58Decode)(address);
    if (b === undefined || b.length !== 32)
        throw new Error(`not an address: ${address}`);
    return b;
};
const le = (n, size) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b.subarray(0, size);
};
const text = (s) => Buffer.from(s, 'utf8');
/** The addresses Squads derives from a multisig and a number. */
const v4Transaction = (multisig, index) => (0, curve_1.findProgramAddress)([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8)], decode_1.PROGRAMS.squadsV4).address;
exports.v4Transaction = v4Transaction;
const v4Proposal = (multisig, index) => (0, curve_1.findProgramAddress)([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8), text('proposal')], decode_1.PROGRAMS.squadsV4).address;
exports.v4Proposal = v4Proposal;
const v4BatchItem = (multisig, index, n) => (0, curve_1.findProgramAddress)([text('multisig'), bytesOf(multisig), text('transaction'), le(index, 8), text('batch_transaction'), le(BigInt(n), 4)], decode_1.PROGRAMS.squadsV4).address;
exports.v4BatchItem = v4BatchItem;
const v4Vault = (multisig, index) => (0, curve_1.findProgramAddress)([text('multisig'), bytesOf(multisig), text('vault'), Uint8Array.of(index)], decode_1.PROGRAMS.squadsV4).address;
exports.v4Vault = v4Vault;
const v3Transaction = (multisig, index) => (0, curve_1.findProgramAddress)([text('squad'), bytesOf(multisig), le(index, 4), text('transaction')], exports.SQUADS_V3).address;
exports.v3Transaction = v3Transaction;
const v3Instruction = (transaction, n) => (0, curve_1.findProgramAddress)([text('squad'), bytesOf(transaction), Uint8Array.of(n), text('instruction')], exports.SQUADS_V3).address;
exports.v3Instruction = v3Instruction;
const v3Vault = (multisig, index) => (0, curve_1.findProgramAddress)([text('squad'), bytesOf(multisig), le(BigInt(index), 4), text('authority')], exports.SQUADS_V3).address;
exports.v3Vault = v3Vault;
/**
 * Whether a proposal can still run. After a change of settings Squads refuses votes on every older proposal and refuses to
 * run an older config transaction, approved or not. An older vault transaction or batch that was approved in time STILL runs
 * (vault_transaction_execute.rs, batch_execute_transaction.rs and config_transaction_execute.rs say so in their checks).
 */
function canStillRun(status, index, stale, isConfig) {
    if (status === 'approved' || status === 'executing')
        return index > stale || !isConfig;
    return (status === 'active' || status === 'draft') && index > stale;
}
