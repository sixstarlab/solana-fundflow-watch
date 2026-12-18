"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UNSIGNED_FIELDS = exports.PackError = exports.utcNow = exports.PACK_JSON = exports.MANIFEST = exports.PACK_SCHEMA = void 0;
exports.recordingFetch = recordingFetch;
exports.loadSigningKey = loadSigningKey;
exports.rawPublicKey = rawPublicKey;
exports.loadPublicKey = loadPublicKey;
exports.writePack = writePack;
exports.verifyPack = verifyPack;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
/**
 * The evidence pack writer and checker (schema v0.1, docs/EVIDENCE_PACK_SCHEMA.md).
 *
 * A pack is one folder:
 *   rpc/0001-<method>.json   every node answer the run relied on, byte for byte as the node sent it
 *   rpc/index.json           for each answer: the method, its parameters, the node label and the UTC second it was read
 *   output.txt               the lines the run printed
 *   MANIFEST.sha256          "<sha256>  <path>" for every file above, sorted by path
 *   pack.json                the v0.1 document: the parts above, the manifest, and the custody signature
 *
 * The custody signature is Ed25519 over the bytes of MANIFEST.sha256, made with the operator's own key file. It shows
 * the files are the ones the operator signed. It does not show who the operator is: get their public key from them.
 * The node's URL is never written; the pack names the node by a label.
 */
exports.PACK_SCHEMA = 'solana-fundflow-watch/evidence-pack';
exports.MANIFEST = 'MANIFEST.sha256';
exports.PACK_JSON = 'pack.json';
const utcNow = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
exports.utcNow = utcNow;
const sha256 = (b) => (0, node_crypto_1.createHash)('sha256').update(b).digest('hex');
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * A fetch that keeps every successful JSON-RPC answer (HTTP ok, a `result`, no `error`) as the exact text the node sent,
 * with the method and parameters asked for. Failed or refused answers are not kept: a pack holds what the run relied on.
 */
function recordingFetch(inner, now) {
    const snapshots = [];
    const fetch = async (url, init) => {
        const res = await inner(url, init);
        const text = await res.text();
        let body;
        try {
            body = JSON.parse(text);
        }
        catch {
            body = undefined;
        }
        let asked;
        try {
            asked = JSON.parse(init?.body ?? '');
        }
        catch {
            asked = undefined;
        }
        if (res.ok && isRecord(body) && 'result' in body && !('error' in body) && isRecord(asked) && typeof asked.method === 'string') {
            snapshots.push({ method: asked.method, params: Array.isArray(asked.params) ? asked.params : [], readUtc: (0, exports.utcNow)(now()), body: text });
        }
        return {
            ok: res.ok,
            status: res.status,
            headers: res.headers,
            text: async () => text,
            json: async () => JSON.parse(text),
        };
    };
    return { fetch, snapshots };
}
class PackError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PackError';
    }
}
exports.PackError = PackError;
/** An Ed25519 private key from a PEM file. Anything else is refused, and the key is never printed. */
function loadSigningKey(file) {
    let k;
    try {
        k = (0, node_crypto_1.createPrivateKey)((0, node_fs_1.readFileSync)(file));
    }
    catch {
        throw new PackError(`--key ${JSON.stringify(node_path_1.default.basename(file))} is not a readable private key file`);
    }
    if (k.asymmetricKeyType !== 'ed25519')
        throw new PackError('--key must be an Ed25519 private key');
    return k;
}
/** The 32 byte Ed25519 public key, base64. */
function rawPublicKey(k) {
    const der = (0, node_crypto_1.createPublicKey)(k).export({ format: 'der', type: 'spki' });
    return der.subarray(der.length - 32).toString('base64');
}
/** A public key from a PEM file, or from a file holding the 32 byte key as base64. */
function loadPublicKey(file) {
    const text = (0, node_fs_1.readFileSync)(file, 'utf8').trim();
    try {
        if (text.includes('-----')) {
            const k = (0, node_crypto_1.createPublicKey)(text);
            if (k.asymmetricKeyType === 'ed25519')
                return k;
        }
        else
            return publicKeyFromRaw(text);
    }
    catch {
        /* refused below */
    }
    throw new PackError('--public-key must be an Ed25519 public key (PEM, or the 32 byte key as base64)');
}
function publicKeyFromRaw(b64) {
    const raw = Buffer.from(b64, 'base64');
    if (raw.length !== 32)
        throw new PackError('a public key must be 32 bytes');
    const prefix = Buffer.from('302a300506032b6570032100', 'hex');
    return (0, node_crypto_1.createPublicKey)({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });
}
/** Writes a pack into `dir`, which must not exist or be empty. Returns the manifest's own SHA-256. */
function writePack(w) {
    if ((0, node_fs_1.existsSync)(w.dir) && (0, node_fs_1.readdirSync)(w.dir).length > 0)
        throw new PackError('--pack must name a new or empty folder');
    (0, node_fs_1.mkdirSync)(node_path_1.default.join(w.dir, 'rpc'), { recursive: true });
    const files = new Map();
    const index = w.snapshots.map((s, i) => {
        const file = `rpc/${String(i + 1).padStart(4, '0')}-${s.method}.json`;
        files.set(file, Buffer.from(s.body, 'utf8'));
        return { file, chain: 'solana', method: s.method, params: s.params, nodeLabel: w.nodeLabel, readUtc: s.readUtc };
    });
    files.set('rpc/index.json', Buffer.from(`${JSON.stringify(index, null, 2)}\n`, 'utf8'));
    files.set('output.txt', Buffer.from(w.lines.map((l) => `${l}\n`).join(''), 'utf8'));
    const sorted = [...files.keys()].sort();
    for (const f of sorted)
        (0, node_fs_1.writeFileSync)(node_path_1.default.join(w.dir, f), files.get(f));
    const entries = sorted.map((p) => ({ path: p, sha256: sha256(files.get(p)), bytes: files.get(p).length }));
    const manifest = Buffer.from(entries.map((e) => `${e.sha256}  ${e.path}\n`).join(''), 'utf8');
    (0, node_fs_1.writeFileSync)(node_path_1.default.join(w.dir, exports.MANIFEST), manifest);
    const createdUtc = (0, exports.utcNow)(w.now());
    const doc = {
        pack: { schema: exports.PACK_SCHEMA, version: '0.1', createdUtc, tool: { name: 'solana-fundflow-watch', version: w.toolVersion } },
        rpcSnapshots: index.map((s) => ({ file: { path: s.file, sha256: sha256(files.get(s.file)) }, chain: s.chain, method: s.method, params: s.params, nodeLabel: s.nodeLabel, readUtc: s.readUtc })),
        transfers: [],
        manifest: { algorithm: 'sha256', file: exports.MANIFEST, files: entries },
        custody: { meaning: 'chain-of-custody', signatureAlgorithm: 'ed25519', publicKey: rawPublicKey(w.key), signature: (0, node_crypto_1.sign)(null, manifest, w.key).toString('base64'), signedUtc: createdUtc },
        incident: { filledBy: '', stillMoving: 'unknown' },
    };
    (0, node_fs_1.writeFileSync)(node_path_1.default.join(w.dir, exports.PACK_JSON), `${JSON.stringify(doc, null, 2)}\n`);
    return { files: entries.length, manifestSha256: sha256(manifest) };
}
/** Every file under `dir`, and every empty folder as `<path>/` (an added folder is extra too; grant bug hunt L6). */
function listFiles(dir, rel = '') {
    const out = [];
    const names = (0, node_fs_1.readdirSync)(node_path_1.default.join(dir, rel)).sort();
    if (names.length === 0 && rel !== '')
        return [`${rel}/`];
    for (const name of names) {
        const r = rel === '' ? name : `${rel}/${name}`;
        if ((0, node_fs_1.statSync)(node_path_1.default.join(dir, r)).isDirectory())
            out.push(...listFiles(dir, r));
        else
            out.push(r);
    }
    return out;
}
/** The pack.json fields the signature does not cover: the signature is over MANIFEST.sha256, which names the files. */
exports.UNSIGNED_FIELDS = 'pack.createdUtc, pack.tool, custody.signedUtc and incident';
/**
 * Re-hashes every file in a pack and checks the signature. Lines:
 *   OK <path> | CHANGED <path> | MISSING <path> | EXTRA <path> (a file the manifest does not name)
 *   PACK-JSON <matches|differs> (pack.json's manifest and every snapshot entry against MANIFEST.sha256 and the signed
 *     rpc/index.json; a transfer in pack.json is not covered by the signature, so it is a problem; grant bug hunt M5)
 *   UNSIGNED pack.json <fields>: what the signature does not cover
 *   SIGNATURE <ok|BAD> key=<from --public-key|from the pack>
 *   VERIFY ok files=<n> | VERIFY FAILED problems=<n>
 */
function verifyPack(dir, publicKey) {
    const lines = [];
    let problems = 0;
    const bad = (l) => {
        problems += 1;
        lines.push(l);
    };
    const mPath = node_path_1.default.join(dir, exports.MANIFEST);
    if (!(0, node_fs_1.existsSync)(mPath))
        throw new PackError(`no ${exports.MANIFEST} in that folder`);
    const manifest = (0, node_fs_1.readFileSync)(mPath);
    const entries = [];
    for (const row of manifest.toString('utf8').split('\n')) {
        if (row === '')
            continue;
        const m = /^([0-9a-f]{64}) {2}([A-Za-z0-9._/-]+)$/.exec(row);
        if (!m || m[2].split('/').some((s) => s === '..' || s === '') || m[2] === exports.MANIFEST || m[2] === exports.PACK_JSON) {
            bad(`BAD-LINE in ${exports.MANIFEST}: ${JSON.stringify(row.slice(0, 80))}`);
            continue;
        }
        entries.push({ sha256: m[1], path: m[2] });
    }
    for (const e of entries) {
        const f = node_path_1.default.join(dir, e.path);
        if (!(0, node_fs_1.existsSync)(f))
            bad(`MISSING ${e.path}`);
        else if (!(0, node_fs_1.statSync)(f).isFile())
            bad(`NOT-A-FILE ${e.path}`);
        else if (sha256((0, node_fs_1.readFileSync)(f)) !== e.sha256)
            bad(`CHANGED ${e.path}`);
        else
            lines.push(`OK ${e.path}`);
    }
    const named = new Set(entries.map((e) => e.path));
    for (const f of listFiles(dir))
        if (f !== exports.MANIFEST && f !== exports.PACK_JSON && !named.has(f))
            bad(`EXTRA ${f}`);
    let doc = null;
    try {
        const d = JSON.parse((0, node_fs_1.readFileSync)(node_path_1.default.join(dir, exports.PACK_JSON), 'utf8'));
        if (isRecord(d))
            doc = d;
    }
    catch {
        doc = null;
    }
    if (!doc)
        bad(`PACK-JSON unreadable`);
    else {
        const want = entries.map((e) => `${e.path} ${e.sha256}`).join('\n');
        const files = isRecord(doc.manifest) && Array.isArray(doc.manifest.files) ? doc.manifest.files : [];
        const got = files.map((f) => (isRecord(f) ? `${String(f.path)} ${String(f.sha256)}` : '?')).join('\n');
        const snaps = Array.isArray(doc.rpcSnapshots) ? doc.rpcSnapshots : [];
        // Each snapshot entry must say what the signed rpc/index.json says, in the same order, and no more and no fewer.
        let index = null;
        const indexEntry = entries.find((e) => e.path === 'rpc/index.json');
        try {
            const f = node_path_1.default.join(dir, 'rpc/index.json');
            if (indexEntry && (0, node_fs_1.existsSync)(f) && (0, node_fs_1.statSync)(f).isFile() && sha256((0, node_fs_1.readFileSync)(f)) === indexEntry.sha256)
                index = JSON.parse((0, node_fs_1.readFileSync)(f, 'utf8'));
        }
        catch {
            index = null;
        }
        const signed = Array.isArray(index) ? index : null;
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const snapsOk = signed !== null &&
            snaps.length === signed.length &&
            snaps.every((s, i) => {
                const x = signed[i];
                if (!isRecord(s) || !isRecord(s.file) || !isRecord(x))
                    return false;
                const fp = s.file.path;
                return fp === x.file && entries.some((e) => e.path === fp && e.sha256 === s.file.sha256) && s.chain === x.chain && s.method === x.method && same(s.params, x.params) && s.nodeLabel === x.nodeLabel && s.readUtc === x.readUtc;
            });
        const transfers = Array.isArray(doc.transfers) ? doc.transfers : null;
        if (want === got && snapsOk)
            lines.push('PACK-JSON matches');
        else
            bad('PACK-JSON differs');
        if (transfers === null || transfers.length > 0)
            bad('PACK-JSON transfers are not covered by the signature (this version writes none)');
        lines.push(`UNSIGNED pack.json ${exports.UNSIGNED_FIELDS} (the signature covers ${exports.MANIFEST} and the files it names)`);
    }
    const custody = doc && isRecord(doc.custody) ? doc.custody : null;
    let key = publicKey;
    let from = 'from --public-key';
    if (!key) {
        from = 'from the pack (to trust it, get the operator\'s public key from the operator and pass --public-key)';
        try {
            key = custody && typeof custody.publicKey === 'string' ? publicKeyFromRaw(custody.publicKey) : null;
        }
        catch {
            key = null;
        }
    }
    const sig = custody && typeof custody.signature === 'string' ? Buffer.from(custody.signature, 'base64') : null;
    let sigOk = false;
    try {
        sigOk = key !== null && sig !== null && (0, node_crypto_1.verify)(null, manifest, key, sig);
    }
    catch {
        sigOk = false;
    }
    if (sigOk)
        lines.push(`SIGNATURE ok key=${from}`);
    else
        bad(`SIGNATURE BAD key=${from}`);
    lines.push(problems === 0 ? `VERIFY ok files=${entries.length}${publicKey ? '' : ' (the key was not checked: it came from the pack)'}` : `VERIFY FAILED problems=${problems}`);
    return { ok: problems === 0, lines };
}
