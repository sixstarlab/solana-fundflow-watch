"use strict";
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
Object.defineProperty(exports, "__esModule", { value: true });
exports.iso = exports.printed = exports.scrub = exports.PROGRESS_EVERY = exports.txVersionHandedLine = exports.txVersionLine = exports.TX_VERSION_REFUSED_CODE = exports.MAX_TX_VERSION = exports.RATE_LIMIT_TRIES = exports.RATE_LIMIT_MAX_WAIT_MS = exports.RpcError = exports.READ_METHODS = void 0;
exports.refusedTxVersion = refusedTxVersion;
exports.unreadableTxVersion = unreadableTxVersion;
exports.scrubFor = scrubFor;
exports.rpcUrl = rpcUrl;
exports.post = post;
exports.readOnlyRpc = readOnlyRpc;
exports.utcSeconds = utcSeconds;
exports.windowOf = windowOf;
exports.accountBytes = accountBytes;
/**
 * THE ONLY WAY THIS TOOL TALKS TO A NODE. Every call goes through `readOnlyRpc`, which refuses any method outside
 * READ_METHODS before anything leaves the process. There is no method here that sends, signs or simulates a transaction.
 */
exports.READ_METHODS = [
    'getAccountInfo',
    'getMultipleAccounts',
    'getSignaturesForAddress',
    'getTransaction',
    'getProgramAccounts',
    'getFirstAvailableBlock',
    'getSlot',
    'getBlockTime',
    'getBlock',
];
class RpcError extends Error {
    /** True when the node said it is rate limiting (HTTP 429, or JSON-RPC code 429 / -32429). */
    rateLimited = false;
    /** The node's Retry-After, in milliseconds, when it sent one. */
    retryAfterMs = null;
    /** The node's JSON-RPC error code, when it answered one. */
    code = null;
    /**
     * The transaction version the node refused to hand over (-32015), when that was the refusal. Such a read never mends
     * by waiting, so it is not retried, and its message says this tool must be updated.
     */
    txVersion = null;
    constructor(message) {
        super(message);
        this.name = 'RpcError';
    }
}
exports.RpcError = RpcError;
/** The longest single wait on a rate-limited node, and how many attempts such a read gets in all. */
exports.RATE_LIMIT_MAX_WAIT_MS = 60000;
exports.RATE_LIMIT_TRIES = 8;
/**
 * The newest transaction version every read asks for. A node refuses (-32015) a transaction newer than this, so a lower
 * number skips real transactions; every getTransaction and getBlock passes this one value.
 */
exports.MAX_TX_VERSION = 1;
/** The JSON-RPC code a node answers when a transaction is newer than the reader's maxSupportedTransactionVersion. */
exports.TX_VERSION_REFUSED_CODE = -32015;
/**
 * The version a -32015 refusal names ("Transaction version (N) is not supported ..."), or MAX_TX_VERSION + 1 when the
 * node gives the code without those words; null for any other error.
 */
function refusedTxVersion(code, message) {
    if (code !== exports.TX_VERSION_REFUSED_CODE)
        return null;
    const m = /Transaction version \((\d{1,3})\) is not supported/.exec(String(message ?? ''));
    return m ? Number(m[1]) : exports.MAX_TX_VERSION + 1;
}
/** The line every read prints when a node refused a transaction for its version (TO-3571, signed 2026-12-18). */
const txVersionLine = (method, version) => `${method} was refused a version ${version} transaction: this tool reads up to version ${exports.MAX_TX_VERSION}, so it cannot read it until solana-fundflow-watch is updated (node code ${exports.TX_VERSION_REFUSED_CODE})`;
exports.txVersionLine = txVersionLine;
/**
 * The line for a node that did NOT refuse a newer transaction but handed it over anyway (it ignored
 * maxSupportedTransactionVersion). The answer is never decoded, since its layout is not known to this tool.
 * TO-3584, signed 2026-12-18 (grant thread break pass o1).
 */
const txVersionHandedLine = (method, version) => `${method} was handed a version ${version} transaction it did not ask for: this tool reads up to version ${exports.MAX_TX_VERSION}, so it cannot read it until solana-fundflow-watch is updated (the node did not refuse it)`;
exports.txVersionHandedLine = txVersionHandedLine;
/**
 * The version an answer's `version` field names when this tool cannot read it: null for "legacy", for 0 to
 * MAX_TX_VERSION, and for no field at all (an old node); a higher whole number as itself; any other value as
 * MAX_TX_VERSION + 1, so an odd value is never read as a known layout.
 */
function unreadableTxVersion(v) {
    if (v === undefined || v === 'legacy')
        return null;
    if (Number.isSafeInteger(v) && v >= 0 && v <= exports.MAX_TX_VERSION)
        return null;
    return Number.isSafeInteger(v) && v > exports.MAX_TX_VERSION ? v : exports.MAX_TX_VERSION + 1;
}
/** A PROGRESS line every this many transactions, so a long run is never mistaken for a hang. */
exports.PROGRESS_EVERY = 100;
const limited = (e, retryAfter) => {
    e.rateLimited = true;
    const n = retryAfter ? Number(retryAfter) : NaN;
    e.retryAfterMs = Number.isFinite(n) && n >= 0 ? Math.min(n * 1000, exports.RATE_LIMIT_MAX_WAIT_MS) : null;
    return e;
};
/** Every URL in a line replaced with [url], so a node address (which may carry a key) is never printed. */
const scrub = (line) => String(line).replace(/https?:\/\/\S+/g, '[url]');
exports.scrub = scrub;
/**
 * A line as it is printed: URLs out, and every control character, line break and mark that turns the reading direction
 * becomes a space. Words that come from the node or the chain can then never make a line of their own, or hide one.
 */
const printed = (line) => (0, exports.scrub)(line).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ');
exports.printed = printed;
/**
 * `scrub`, and also every part of the node's own URL that could carry a key: its host, each path part and each query
 * value of 6 or more characters, wherever they appear without the scheme (grant bug hunt L7, 2026-12-18).
 */
function scrubFor(url, line) {
    let out = (0, exports.scrub)(line);
    let u;
    try {
        u = new URL(url);
    }
    catch {
        return out;
    }
    const parts = [u.host, ...u.pathname.split('/'), ...[...u.searchParams.values()], u.username, u.password]
        .map((p) => {
        try {
            return decodeURIComponent(p);
        }
        catch {
            return p;
        }
    })
        .filter((p) => p.length >= 3)
        .sort((a, b) => b.length - a.length);
    // The whole URL first, then each part: 6 characters or more wherever it stands, 3 to 5 only where it stands alone
    // (between characters that cannot be part of a key), so a short key in a path or query is scrubbed too without
    // rubbing out ordinary words (grant break, 2026-12-18).
    out = out.split(url).join('[url]');
    const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const p of parts)
        out = p.length >= 6 ? out.split(p).join('[url]') : out.replace(new RegExp(`(?<![A-Za-z0-9_-])${esc(p)}(?![A-Za-z0-9_-])`, 'g'), '[url]');
    return out;
}
/** An https URL, or an error. Plain http is refused. */
function rpcUrl(v) {
    if (typeof v !== 'string' || !/^https:\/\/[^\s/]+\S*$/.test(v))
        throw new RpcError('--rpc takes an https:// URL of a Solana node you choose');
    return v;
}
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One JSON-RPC POST. Errors carry the method and the node's code, never the URL. */
async function post(url, fetchImpl, method, params) {
    if (!exports.READ_METHODS.includes(method))
        throw new RpcError(`refused: ${method} is not a read method`);
    let res;
    try {
        res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    }
    catch (e) {
        // The node is named by the flag that gave it, never by its URL: a node URL can carry a key.
        throw new RpcError(scrubFor(url, `${method} could not reach the node given with --rpc: ${e instanceof Error ? e.message : 'the request threw'}. Check the URL and the network.`));
    }
    const retryAfter = res.headers?.get('retry-after');
    let body;
    try {
        body = await res.json();
    }
    catch {
        const e = new RpcError(`${method} answered no JSON (HTTP ${res.status})`);
        throw res.status === 429 ? limited(e, retryAfter) : e;
    }
    if (isRecord(body) && isRecord(body.error)) {
        const v = refusedTxVersion(body.error.code, body.error.message);
        if (v !== null) {
            // A newer transaction format: named in plain words and never retried, since waiting does not mend it.
            const t = new RpcError((0, exports.txVersionLine)(method, v));
            t.code = exports.TX_VERSION_REFUSED_CODE;
            t.txVersion = v;
            throw t;
        }
        const e = new RpcError(scrubFor(url, `${method} refused (HTTP ${res.status}): ${String(body.error.code)} ${String(body.error.message ?? '')}`).slice(0, 200));
        if (typeof body.error.code === 'number')
            e.code = body.error.code;
        throw res.status === 429 || body.error.code === 429 || body.error.code === -32429 ? limited(e, retryAfter) : e;
    }
    if (res.status === 429)
        throw limited(new RpcError(`${method} was rate limited (HTTP 429)`), retryAfter);
    if (!res.ok)
        throw new RpcError(`${method} did not answer (HTTP ${res.status})`);
    if (!isRecord(body) || !('result' in body))
        throw new RpcError(`${method} answered no result`);
    return body.result;
}
/**
 * A read-only RPC with patience for a public node: a pause before each call, and up to `tries` attempts with a growing
 * wait (1, 2, 4, 8 s). A node that says it is rate limiting gets up to RATE_LIMIT_TRIES attempts with longer waits
 * (its Retry-After when it sends one, else 2, 4, 8 ... s, each at most a minute). A refused method is never retried, and
 * neither is a transaction the node refuses for its version.
 */
function readOnlyRpc(url, fetchImpl, pauseMs = 150, tries = 5, wait = sleep, onBusy) {
    return async (method, params) => {
        if (!exports.READ_METHODS.includes(method))
            throw new RpcError(`refused: ${method} is not a read method`);
        let last;
        for (let i = 0;; i += 1) {
            try {
                await wait(pauseMs * (i + 1));
                return await post(url, fetchImpl, method, params);
            }
            catch (e) {
                last = e;
                if (e instanceof RpcError && e.txVersion !== null)
                    break;
                const rl = e instanceof RpcError && e.rateLimited;
                const most = rl ? Math.max(tries, exports.RATE_LIMIT_TRIES) : tries;
                if (i + 1 >= most)
                    break;
                const ms = rl ? (e.retryAfterMs ?? Math.min(2000 * 2 ** i, exports.RATE_LIMIT_MAX_WAIT_MS)) : 1000 * 2 ** i;
                if (rl && onBusy)
                    onBusy(`WAIT the node is busy (HTTP 429) on ${method}, trying again in ${Math.ceil(ms / 1000)} s (try ${i + 2} of ${most})`);
                await wait(ms);
            }
        }
        throw last;
    };
}
/** A whole UTC second, YYYY-MM-DDTHH:MM:SSZ, as seconds; anything else throws. */
function utcSeconds(v, name) {
    // A date that does not exist (30 February, hour 24) is refused, never rolled over (grant bug hunt L3, 2026-12-18).
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(Date.parse(v)).toISOString().replace('.000Z', 'Z') !== v)
        throw new RpcError(`${name} takes a UTC time like 2026-04-01T16:00:00Z, not ${JSON.stringify(v)}`);
    return Date.parse(v) / 1000;
}
const iso = (s) => (typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString().replace('.000Z', 'Z') : 'none');
exports.iso = iso;
/**
 * Signatures of `address` with block time in [fromS, toS], NEWEST first, paged back from `before`. `status`: complete
 * (the listing reached a signature older than the window), ENDED (it ran out first), EMPTY (no signature at all), or
 * PARTIAL (stopped at `maxPages`), or UNTIMED (a listed row had no block time or was not in the shape, so it could not be
 * placed in or out of the window; grant bug hunt L2, 2026-12-18). An ENDED, EMPTY or UNTIMED window is never read as a
 * clean one.
 */
async function windowOf(rpc, address, fromS, toS, maxPages, before, onPage) {
    const rows = [];
    let untimed = 0;
    const end = (pages, status) => ({ rows, pages, status: untimed > 0 && status !== 'PARTIAL' ? 'UNTIMED' : status, oldestSeen });
    let cursor = before;
    let oldestSeen = null;
    for (let page = 1; page <= maxPages; page += 1) {
        const got = await rpc('getSignaturesForAddress', [address, { limit: 1000, commitment: 'confirmed', ...(cursor ? { before: cursor } : {}) }]);
        // An answer that is not a list is a listing that did not read, never an empty window (grant break g3, 2026-12-18).
        if (!Array.isArray(got))
            throw new RpcError(`getSignaturesForAddress answered no list for ${address}`);
        if (got.length === 0)
            return end(page, page === 1 ? 'EMPTY' : 'ENDED');
        for (const g of got) {
            if (!isRecord(g) || typeof g.signature !== 'string' || typeof g.blockTime !== 'number') {
                untimed += 1;
                continue;
            }
            const t = g.blockTime;
            if (t !== null && t >= fromS && t <= toS)
                rows.push({ signature: g.signature, slot: Number(g.slot), blockTime: t, failed: g.err !== null && g.err !== undefined });
        }
        const oldest = got[got.length - 1];
        if (isRecord(oldest) && typeof oldest.blockTime === 'number')
            oldestSeen = oldest.blockTime;
        if (isRecord(oldest) && typeof oldest.blockTime === 'number' && oldest.blockTime < fromS)
            return end(page, 'complete');
        if (got.length < 1000)
            return end(page, 'ENDED');
        // A full page and more to come: say so, so a long listing is never mistaken for a hang.
        onPage?.(page, rows.length, oldestSeen);
        cursor = String(oldest.signature);
    }
    return end(maxPages, 'PARTIAL');
}
/**
 * An account's owner and bytes (base64 encoding), or null when the node says it does not exist (value null). Any other
 * answer that is not in the shape throws: it did not read, and is never taken as "no account" (grant break g3 sibling,
 * 2026-12-18).
 */
async function accountBytes(rpc, address) {
    const r = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
    if (!isRecord(r) || !('value' in r))
        throw new RpcError(`getAccountInfo answered no value for ${address}`);
    const v = r.value;
    if (v === null)
        return null;
    if (!isRecord(v) || !Array.isArray(v.data) || typeof v.data[0] !== 'string' || typeof v.owner !== 'string')
        throw new RpcError(`getAccountInfo for ${address} is not in the expected shape`);
    return { owner: v.owner, bytes: Buffer.from(v.data[0], 'base64') };
}
