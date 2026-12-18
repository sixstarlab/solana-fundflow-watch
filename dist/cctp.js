"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.replaceLine = exports.USDC_MINT = exports.REPLACE_DEPOSIT_FOR_BURN_DISC = exports.DEPOSIT_FOR_BURN_WITH_CALLER_DISC = exports.DEPOSIT_FOR_BURN_WITH_HOOK_DISC = exports.DEPOSIT_FOR_BURN_DISC = exports.domainName = exports.CCTP_DOMAINS = exports.FAST_FINALITY_MAX = exports.SOLANA_DOMAIN = exports.TMM_V2 = exports.TMM_V1 = void 0;
exports.evmAddressOf = evmAddressOf;
exports.decodeBurn = decodeBurn;
exports.decodeReplace = decodeReplace;
exports.replacesIn = replacesIn;
exports.burnsIn = burnsIn;
exports.usdc = usdc;
exports.burnLine = burnLine;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const base58_1 = require("./base58");
const decode_1 = require("./decode");
/**
 * CCTP BURNS ON SOLANA. Pure: bytes in, typed fields out.
 *
 * Program ids, from Circle's pages developers.circle.com/cctp/v1/solana-programs and
 * developers.circle.com/cctp/references/solana-programs:
 *   TokenMessengerMinter V1  CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3
 *   TokenMessengerMinterV2   CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe
 *
 * V2 layout: circlefin/solana-cctp-contracts @ ec16e95d28ee47f7832df4203ae07b5981d146fc
 *   (programs/v2/token-messenger-minter-v2: deposit_for_burn.rs, deposit_for_burn_with_hook.rs).
 *   After the 8 byte Anchor discriminator: amount u64, destination_domain u32, mint_recipient Pubkey,
 *   destination_caller Pubkey, max_fee u64, min_finality_threshold u32. Account 0 is the owner, 3 the burned token
 *   account, 10 the mint. With hook: a u32 length and non-empty hook bytes follow.
 * V1 layout: circlefin/solana-cctp-contracts master, programs/token-messenger-minter (deposit_for_burn.rs,
 *   deposit_for_burn_with_caller.rs, replace_deposit_for_burn.rs; read 2026-12-18). deposit_for_burn: amount u64,
 *   destination_domain u32, mint_recipient Pubkey after the discriminator. deposit_for_burn_with_caller: the same, then
 *   destination_caller Pubkey. Both take the same accounts: 0 the owner (read as the burner), 9 the burned mint.
 *   replace_deposit_for_burn: original_message Vec<u8>, original_attestation Vec<u8>, new_destination_caller Pubkey,
 *   new_mint_recipient Pubkey; it changes the recipient of an earlier burn, so it is printed as a REPLACE line
 *   (grant bug hunt H3, 2026-12-18).
 * The burned mint is compared with USDC: a burn of any other token prints its mint (grant bug hunt L11).
 *
 * The destination is read from the BURN itself, on Solana. Whether and when the funds arrived on the destination chain
 * is NOT read here.
 */
exports.TMM_V1 = 'CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3';
exports.TMM_V2 = 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe';
/** Circle: Solana is CCTP domain 5. */
exports.SOLANA_DOMAIN = 5;
/** Circle: a V2 burn whose minFinalityThreshold is at most 1000 asks for the faster finality level. */
exports.FAST_FINALITY_MAX = 1000;
/**
 * CCTP domain numbers named in Circle's docs ("Supported blockchains and domains", developers.circle.com, read
 * 2026-12-17; 4 Noble is on its CCTP V1 (Legacy) only list). Any other prints as its number.
 */
exports.CCTP_DOMAINS = {
    0: 'Ethereum',
    1: 'Avalanche',
    2: 'OP Mainnet',
    3: 'Arbitrum',
    4: 'Noble',
    5: 'Solana',
    6: 'Base',
    7: 'Polygon PoS',
    8: 'Sui',
    9: 'Aptos',
    10: 'Unichain',
    11: 'Linea',
    12: 'Codex',
    13: 'Sonic',
    14: 'World Chain',
    15: 'Monad',
    16: 'Sei',
    17: 'BNB Smart Chain',
    18: 'XDC',
    19: 'HyperEVM',
    21: 'Ink',
    22: 'Plume',
    25: 'Starknet',
    26: 'Arc',
    27: 'Stellar',
    28: 'EDGE',
    29: 'Injective',
    30: 'Morph',
    31: 'Pharos',
    32: 'Cronos',
    33: 'Plasma',
    37: 'X Layer',
};
const domainName = (d) => exports.CCTP_DOMAINS[d] ?? `CCTP domain ${d}`;
exports.domainName = domainName;
const disc = (preimage) => new Uint8Array((0, node_crypto_1.createHash)('sha256').update(preimage).digest().subarray(0, 8));
exports.DEPOSIT_FOR_BURN_DISC = disc('global:deposit_for_burn');
exports.DEPOSIT_FOR_BURN_WITH_HOOK_DISC = disc('global:deposit_for_burn_with_hook');
exports.DEPOSIT_FOR_BURN_WITH_CALLER_DISC = disc('global:deposit_for_burn_with_caller');
exports.REPLACE_DEPOSIT_FOR_BURN_DISC = disc('global:replace_deposit_for_burn');
/** Circle's USDC mint on Solana. */
exports.USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const V1_MINT_ACCOUNT = 9;
const V2_END = 8 + 8 + 4 + 32 + 32 + 8 + 4;
const V2_MIN_ACCOUNTS = 18;
const V1_END = 8 + 8 + 4 + 32;
const V1_CALLER_END = V1_END + 32;
function startsWith(data, prefix) {
    if (data.length < prefix.length)
        return false;
    for (let i = 0; i < prefix.length; i += 1)
        if (data[i] !== prefix[i])
            return false;
    return true;
}
/** 32 bytes with 12 leading zeros as a lowercase 0x address, else null. */
function evmAddressOf(bytes32) {
    if (bytes32.length !== 32)
        return null;
    for (let i = 0; i < 12; i += 1)
        if (bytes32[i] !== 0)
            return null;
    return `0x${Buffer.from(bytes32.subarray(12)).toString('hex')}`;
}
const recipientOf = (b) => evmAddressOf(b) ?? (0, base58_1.base58Encode)(b);
/**
 * One instruction as a burn, or null when it is not a CCTP deposit_for_burn. A burn instruction too short to read
 * throws SolDecodeError MALFORMED.
 */
function decodeBurn(ix) {
    const { data, accounts } = ix;
    if (ix.programId === exports.TMM_V2) {
        const withHook = startsWith(data, exports.DEPOSIT_FOR_BURN_WITH_HOOK_DISC);
        if (!withHook && !startsWith(data, exports.DEPOSIT_FOR_BURN_DISC))
            return null;
        if (accounts.length < V2_MIN_ACCOUNTS)
            throw new decode_1.SolDecodeError('MALFORMED', `v2 deposit_for_burn needs ${V2_MIN_ACCOUNTS} accounts, got ${accounts.length}`);
        if (data.length < V2_END)
            throw new decode_1.SolDecodeError('MALFORMED', `v2 deposit_for_burn needs ${V2_END} bytes, got ${data.length}`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (withHook) {
            if (data.length < V2_END + 4)
                throw new decode_1.SolDecodeError('MALFORMED', 'v2 deposit_for_burn_with_hook has no hook length');
            const hookLen = view.getUint32(V2_END, true);
            if (hookLen === 0 || V2_END + 4 + hookLen > data.length)
                throw new decode_1.SolDecodeError('MALFORMED', `v2 deposit_for_burn_with_hook hook length ${hookLen} does not fit`);
        }
        const caller = data.subarray(52, 84);
        return {
            version: 'v2',
            withHook,
            burner: accounts[0],
            mint: accounts[10],
            amount: view.getBigUint64(8, true),
            domain: view.getUint32(16, true),
            recipient: recipientOf(data.subarray(20, 52)),
            minFinality: view.getUint32(92, true),
            anyoneMayRelay: caller.every((b) => b === 0),
        };
    }
    if (ix.programId === exports.TMM_V1) {
        const withCaller = startsWith(data, exports.DEPOSIT_FOR_BURN_WITH_CALLER_DISC);
        if (!withCaller && !startsWith(data, exports.DEPOSIT_FOR_BURN_DISC))
            return null;
        const name = withCaller ? 'deposit_for_burn_with_caller' : 'deposit_for_burn';
        const end = withCaller ? V1_CALLER_END : V1_END;
        if (data.length < end || accounts.length < 1)
            throw new decode_1.SolDecodeError('MALFORMED', `v1 ${name} too short (${data.length} bytes, ${accounts.length} accounts)`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        return { version: 'v1', withHook: false, burner: accounts[0], mint: accounts[V1_MINT_ACCOUNT] ?? null, amount: view.getBigUint64(8, true), domain: view.getUint32(16, true), recipient: recipientOf(data.subarray(20, 52)), minFinality: null, anyoneMayRelay: withCaller ? data.subarray(V1_END, V1_CALLER_END).every((b) => b === 0) : null };
    }
    return null;
}
/** One instruction as a V1 replace_deposit_for_burn, or null. Too short to read throws SolDecodeError MALFORMED. */
function decodeReplace(ix) {
    if (ix.programId !== exports.TMM_V1 || !startsWith(ix.data, exports.REPLACE_DEPOSIT_FOR_BURN_DISC))
        return null;
    const d = ix.data;
    const bad = () => {
        throw new decode_1.SolDecodeError('MALFORMED', `v1 replace_deposit_for_burn too short (${d.length} bytes, ${ix.accounts.length} accounts)`);
    };
    if (ix.accounts.length < 1 || d.length < 12)
        bad();
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let at = 8;
    for (let i = 0; i < 2; i += 1) {
        if (at + 4 > d.length)
            bad();
        at += 4 + view.getUint32(at, true);
    }
    if (at + 64 > d.length)
        bad();
    return { owner: ix.accounts[0], recipient: recipientOf(d.subarray(at + 32, at + 64)) };
}
/** Every V1 replace_deposit_for_burn in a successful transaction, top level and inner. One that does not read is left out
 * here: burnsIn reports it as bad. */
function replacesIn(tx) {
    if (!tx.success)
        return [];
    const out = [];
    for (const ix of tx.instructions) {
        try {
            const r = decodeReplace(ix);
            if (r)
                out.push(r);
        }
        catch (e) {
            if (!(e instanceof decode_1.SolDecodeError))
                throw e;
        }
    }
    return out;
}
/** One REPLACE line: an earlier V1 burn now goes to another recipient. */
const replaceLine = (utc, sig, r) => `REPLACE ${utc} v1 sig=${sig} owner=${r.owner} new-recipient=${r.recipient} (an earlier burn of this owner is sent here instead)`;
exports.replaceLine = replaceLine;
/** Every burn in a successful transaction, top level and inner; a burn that does not read is returned in `bad`. */
function burnsIn(tx) {
    const burns = [];
    const bad = [];
    if (!tx.success)
        return { burns, bad };
    for (const ix of tx.instructions) {
        try {
            const b = decodeBurn(ix);
            if (b)
                burns.push(b);
            else
                decodeReplace(ix);
        }
        catch (e) {
            if (!(e instanceof decode_1.SolDecodeError))
                throw e;
            bad.push(e.detail);
        }
    }
    return { burns, bad };
}
/** USDC base units (6 decimals) as a plain decimal string. */
function usdc(units) {
    const whole = units / 1000000n;
    const frac = (units % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
    return frac === '' ? whole.toString() : `${whole}.${frac}`;
}
/**
 * One BURN line. `finality-asked` is what the V2 burn REQUESTED (fast or full), n/a for V1. It is not how the transfer
 * settled: Circle can settle a burn that asked for fast at full finality, and only its attestation says which.
 */
function burnLine(utc, sig, b) {
    const asked = b.minFinality === null ? 'n/a' : b.minFinality <= exports.FAST_FINALITY_MAX ? 'fast' : 'full';
    const other = b.mint !== null && b.mint !== exports.USDC_MINT ? ` mint=${b.mint} (not USDC; amount= is in its smallest units divided by a million)` : '';
    return `BURN ${utc} ${b.version} sig=${sig} burner=${b.burner} amount=${usdc(b.amount)} domain=${b.domain} (${(0, exports.domainName)(b.domain)}) recipient=${b.recipient} finality-asked=${asked}${other}`;
}
