#!/usr/bin/env node
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UsageError = exports.HELP = exports.VERSION = void 0;
exports.parseArgs = parseArgs;
exports.windowCase = windowCase;
exports.cctpArgs = cctpArgs;
exports.loadIncidents = loadIncidents;
exports.fileState = fileState;
exports.run = run;
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const base58_1 = require("./base58");
const check_1 = require("./commands/check");
const mint_1 = require("./commands/mint");
const node_1 = require("./commands/node");
const program_1 = require("./commands/program");
const cctp_1 = require("./commands/cctp");
const drift_1 = require("./commands/drift");
const incident_1 = require("./commands/incident");
const proposals_1 = require("./commands/proposals");
const realms_1 = require("./commands/realms");
const pack_1 = require("./pack");
const rpc_1 = require("./rpc");
exports.VERSION = '0.1.11';
exports.HELP = `solana-fundflow-watch ${exports.VERSION}
Read-only tools for following funds and control changes on Solana.
It reads public chain data from a Solana node you choose. It never signs or sends a transaction.

Usage:
  solana-fundflow-watch replay cctp --rpc <url> --from <utc> --to <utc> [--min-usdc <n>] [--max-tx <n>] [--iris <n>] [--state <file>]
  solana-fundflow-watch replay cctp --rpc <url> --sigs <sig>,<sig>      [--iris <n>]
  solana-fundflow-watch replay cctp --rpc <url> --recent [--limit <n>]  [--iris <n>]
  solana-fundflow-watch replay incident <name|all> --rpc <url> [--stake <a>,<a>]
  solana-fundflow-watch replay incident <name> --rpc <url> --pack <folder> --key <file> [--node-label <name>]
  solana-fundflow-watch replay window --program <address> --rpc <url> --from <utc> --to <utc> [--also <address>,<address>] [--max-pages <n>]
  solana-fundflow-watch pack verify <folder> [--public-key <file>] [--quiet]
  solana-fundflow-watch realms proposal <address> --rpc <url>
  solana-fundflow-watch check multisig <address> [<address>...] --rpc <url> [--wait-floor <seconds>]
  solana-fundflow-watch check program <address> [<address>...] --rpc <url> [--fail-on-weak [--wait-floor <seconds>]]
  solana-fundflow-watch check proposals <multisig> --rpc <url> [--last <n>] [--all] [--wait-floor <seconds>]
  solana-fundflow-watch check mint <token> [<token>...] --rpc <url>
  solana-fundflow-watch check node --rpc <url>

Commands:
  replay cctp        Every CCTP burn on Solana in a time window, with the destination chain and recipient read
                     from the burn. Totals per burner and per recipient. --iris <n> compares the first n burns
                     with Circle's public attestation service. Exit code 2 when a transaction it listed or was
                     asked for, or an Iris answer, could not be read; such a window is never complete.
  replay incident    Runs this repository's rules over a past incident's real transactions.
                     Names: drift, bonkdao-bip76, wormhole, raydium, loopscale, mango, or all.
                     The rules were written after these incidents.
                     With --pack, one incident's run is also written as an evidence pack: every node answer it
                     relied on, byte for byte, the lines it printed, a SHA-256 manifest and an Ed25519 signature
                     over the manifest made with your own key file (--key, an Ed25519 private key in PEM).
                     Each time window starts from a signature just after its end (kept in cases/incidents.json),
                     printed on a START line; a start that does not read, or is not after the window, is not read.
                     An incident with a transaction, an account, a start or a window that did not read ends
                     "not read", and the exit code is 2. An alert whose amount did not read is printed with
                     "(not counted: its amount did not read)" and earns no alert time.
  replay window      The control replay that replay incident drift runs, for any upgradeable program and time
                     window. It finds who controls the program on the chain (its upgrade authority, the Squads
                     multisigs named in their transactions and those multisigs' members), reads their transactions
                     in the window, and runs the control rules twice: "off" with the base rules only, "on" with
                     the Squads proposal, durable nonce and nonce scan rules added. Exit code 2 when a
                     transaction, a listing or a nonce scan could not be read.
  pack verify        Re-hashes every file in an evidence pack against its manifest and checks the signature.
                     Exit code 0 when everything matches, 1 on any changed, missing or extra file or a bad
                     signature. Pass the operator's public key with --public-key to check it was their key.
                     pack.json must say what the signed files say; a line names the fields the signature
                     does not cover.
  realms proposal    A Realms (SPL Governance) proposal and every instruction it stores, with the money or
                     control each one moves, and "not read" for instructions this tool does not decode.
                     Exit code 2 when the proposal or a transaction it holds could not be read.
  check multisig     Squads v4 or v3 multisig settings, flagged when check program would call the same settings
                     weak (one key; two or three keys with no time lock; or no time lock and fewer than half
                     of the voters can act), or when one real key can change the settings alone,
                     directly or through a config authority that is a program address.
                     Exit code 1 when one is flagged, 2 when one could not be read.
  check program      Who can take control of a program: one key, a Squads multisig (threshold and time lock),
                     a Serum multisig (an older kind, which has no time lock), or a DAO on an allow-listed
                     governance program. Prints each step of that path, then a grade and a reason. Also takes a
                     multisig or wallet address. Exit code 2 when one could not be checked. A DAO's voters are
                     not read, so a DAO with no wait after the vote, or a wait that did not read, counts as
                     weak; with --wait-floor, so does a DAO whose wait is shorter than the floor. A council where fewer than half of the voters can
                     act, with no wait, counts as weak too. A member that cannot vote is marked voter=no.
  check proposals    What each proposal of a Squads v4 or v3 multisig would change, read from the chain: every step
                     that this tool decodes, in plain words, with a risk. Give the multisig, or one of its
                     proposals. Changes of members, approvals and waiting time are judged by the council they
                     leave behind, also together with other proposals that wait, and are high risk when that
                     council is weak or its new voters alone can approve. For an upgrade it prints the
                     SHA-256 of the new code and who can still rewrite it. Shows the ones that can still run.
                     Exit code 1 when one of those is high risk or holds a step this tool does not decode,
                     2 when a part could not be read.
  check mint         Every key with power over a token: who can make more, freeze it, take it from holders or change
                     its rules, and who controls each key. SPL Token and Token-2022. Exit code 2 when a token
                     could not be read or this tool cannot tell who controls one of its keys.
  check node         Whether this tool can still read what the chain carries: it reads one recent block, counts
                     its transaction versions, and says what a reader that asks for an older version would miss.
                     Exit code 2 when the block holds a version newer than this tool reads, or could not be read.

Options:
  --rpc <url>        An https URL of a Solana JSON-RPC node. Required; there is no default.
                     "--rpc -" reads the URL from the first line of standard input, so a URL that carries
                     a key stays out of your shell history. The URL is never printed.
  --from, --to       Whole UTC seconds, like 2026-04-01T16:00:00Z.
  --min-usdc <n>     Print burns of at least n USDC (default 1000000).
  --max-tx <n>       Read at most n transactions (default 12000).
  --sigs <s>,<s>     replay cctp: up to 10 transaction signatures to read.
  --recent           replay cctp: reads the newest signatures of the CCTP v2 program and shows at most the first 3
                     burns among them.
  --limit <n>        With --recent: how many of the newest signatures to read, 1 to 1000 (default 100).
                     It is not the number of burns shown.
  --state <file>     replay cctp over a window only: keeps progress in this file. If the run stops (for example a
                     node that keeps refusing), the same command with the same file goes on from where it stopped.
  --pack <folder>    replay incident, one incident only: write an evidence pack into a new or empty folder.
  --key <file>       With --pack: the Ed25519 private key file (PEM) that signs the manifest. Never printed.
  --node-label <n>   With --pack: the name the pack gives the node (default "node"). The URL is never written.
  --public-key <f>   pack verify: the operator's Ed25519 public key (PEM, or the 32 bytes as base64).
  --quiet            pack verify: leave out the OK line of each matching file; problems and the summary still print.
  --program <a>      replay window: the upgradeable program to replay.
  --also <a>,<a>     replay window: up to 20 more addresses whose transactions in the window are read too, such as
                     a protocol's admin key.
  --stake <a>,<a>    replay incident: up to 20 stake accounts that belong to a watched wallet. A wallet that is a
                     program address (a Squads vault, a DAO treasury) signs only through its program, and the
                     transaction does not show that signature, so its stake alerts (SA-617, SA-618) count only for
                     stake accounts named here.
  --max-pages <n>    replay window: pages of 1000 signatures read per address (default 20, at most 200).
  --last <n>         check proposals: how many of the newest transactions of the multisig to look at, 1 to ${proposals_1.LAST_MAX}
                     (default ${proposals_1.LAST_DEFAULT}). Older ones are counted, not read.
  --all              check proposals: print the proposals that cannot run any more too.
  --fail-on-weak     check program only: exit with code 1 when any checked address has weak or unproven control.
  --wait-floor <s>   check multisig, check proposals and check program: treat a waiting time shorter than s
                     seconds as no waiting time when judging weak control (default 0: only no waiting time at
                     all counts; for check proposals the default is 3600). We suggest 3600, one hour: a wait of a
                     few seconds gives no one time to step in.
  --help             This text.
  --version          The version.
`;
class UsageError extends Error {
}
exports.UsageError = UsageError;
function parseArgs(argv) {
    const words = [];
    const opts = new Map();
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith('--')) {
            words.push(a);
            continue;
        }
        const eq = a.indexOf('=');
        const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
        if (opts.has(name))
            throw new UsageError(`--${name} is given twice`);
        if (eq > 0)
            opts.set(a.slice(2, eq), a.slice(eq + 1));
        else if (i + 1 < argv.length && (!argv[i + 1].startsWith('--') || argv[i + 1] === '-'))
            opts.set(a.slice(2), argv[++i]);
        else
            opts.set(a.slice(2), true);
    }
    return { words, opts };
}
/** After the count of what a control replay did not read (grant bug hunt M2, 2026-12-18). */
const NOT_READ_PARTS = 'part(s) not read (see the MISSING, NOT-READ, COVERAGE and DISCOVERY lines)';
const KNOWN = new Set(['rpc', 'from', 'to', 'min-usdc', 'max-tx', 'iris', 'sigs', 'recent', 'limit', 'state', 'pack', 'key', 'node-label', 'public-key', 'fail-on-weak', 'wait-floor', 'program', 'also', 'max-pages', 'stake', 'quiet', 'last', 'all', 'help', 'version']);
const WINDOW_ONLY = ['program', 'also', 'max-pages'];
/** --wait-floor's largest value: 30 days, in seconds. */
const WAIT_FLOOR_MAX = 2_592_000;
/** Every option each command reads. Any other known option is refused, so nothing a user types is silently ignored. */
const USES = {
    'pack verify': ['public-key', 'quiet'],
    'replay cctp': ['rpc', 'from', 'to', 'min-usdc', 'max-tx', 'iris', 'sigs', 'recent', 'limit', 'state'],
    'replay incident': ['rpc', 'pack', 'key', 'node-label', 'stake'],
    'replay window': ['rpc', 'program', 'also', 'max-pages', 'from', 'to'],
    'realms proposal': ['rpc'],
    'check multisig': ['rpc', 'wait-floor'],
    'check program': ['rpc', 'fail-on-weak', 'wait-floor'],
    'check proposals': ['rpc', 'last', 'all', 'wait-floor'],
    'check mint': ['rpc'],
    'check node': ['rpc'],
};
function refuseUnused(cmd, opts) {
    const uses = USES[cmd] ?? [];
    for (const k of opts.keys())
        if (!uses.includes(k))
            throw new UsageError(`--${k} does not work with ${cmd}`);
}
/** `replay window`'s case: the Drift replay's shape with no admin accounts and no named multisigs or council keys. */
function windowCase(opts) {
    const program = opts.get('program');
    if (typeof program !== 'string' || !(0, base58_1.isKey)(program))
        throw new UsageError('replay window needs --program <address>');
    const from = String(opts.get('from') ?? '');
    const to = String(opts.get('to') ?? '');
    if ((0, rpc_1.utcSeconds)(to, '--to') <= (0, rpc_1.utcSeconds)(from, '--from'))
        throw new UsageError('--to must be after --from');
    const alsoRaw = opts.get('also');
    if (alsoRaw === true)
        throw new UsageError('--also takes addresses');
    const also = typeof alsoRaw === 'string' ? alsoRaw.split(',').filter((s) => s !== '') : [];
    // An empty --also= is refused like any other list outside 1 to 20 (grant bug hunt L12, 2026-12-18).
    if ((typeof alsoRaw === 'string' && also.length === 0) || also.length > 20 || !also.every(base58_1.isKey))
        throw new UsageError('--also takes 1 to 20 addresses, comma separated');
    return { id: 'W', slug: 'window', name: `window ${program}`, kind: 'program-control', program, from, to, maxPagesPerAddress: num(opts, 'max-pages', 20, 200, 1), adminAccounts: [], extraAddresses: also, multisigs: [], councilKeys: [], mints: [] };
}
function num(opts, key, fallback, max, min = 0) {
    const v = opts.get(key);
    if (v === undefined)
        return fallback;
    if (typeof v !== 'string' || !/^\d+$/.test(v) || Number(v) > max || Number(v) < min)
        throw new UsageError(min > 0 ? `--${key} takes a whole number from ${min} to ${max}` : `--${key} takes a whole number up to ${max}`);
    return Number(v);
}
/** Names the first value that is not an address, cut to 20 characters, so a typo is not mistaken for a wrong count. */
function requireKeys(what, values) {
    for (const v of values)
        if (!(0, base58_1.isKey)(v))
            throw new UsageError(`${what}: ${JSON.stringify(String(v).slice(0, 20))} is not a Solana address`);
}
function cctpArgs(opts) {
    const sigsRaw = opts.get('sigs');
    const sigs = typeof sigsRaw === 'string' ? sigsRaw.split(',').filter((s) => s !== '') : [];
    for (const s of sigs) {
        const shown = JSON.stringify(s.slice(0, 20));
        if (!(0, base58_1.isSignature)(s))
            throw new UsageError(`--sigs holds a value that is not a signature: ${shown}`);
    }
    const ways = [opts.has('sigs'), opts.has('recent'), opts.has('from') || opts.has('to')].filter(Boolean).length;
    if (ways > 1)
        throw new UsageError('replay cctp runs one way at a time: give --sigs, --recent, or --from with --to');
    if (opts.has('recent') && opts.get('recent') !== true)
        throw new UsageError('--recent takes no value');
    const mode = opts.has('sigs') ? 'sigs' : opts.has('recent') ? 'recent' : 'window';
    const reads = { sigs: [], recent: ['limit'], window: ['min-usdc', 'max-tx'] };
    const label = mode === 'window' ? '--from/--to' : `--${mode}`;
    for (const k of ['limit', 'min-usdc', 'max-tx'])
        if (opts.has(k) && !reads[mode].includes(k))
            throw new UsageError(`--${k} does not work with replay cctp ${label}`);
    if (mode === 'sigs' && (sigs.length === 0 || sigs.length > 10))
        throw new UsageError('--sigs takes 1 to 10 signatures');
    const from = String(opts.get('from') ?? '');
    const to = String(opts.get('to') ?? '');
    if (mode === 'window') {
        if ((0, rpc_1.utcSeconds)(to, '--to') <= (0, rpc_1.utcSeconds)(from, '--from'))
            throw new UsageError('--to must be after --from');
    }
    return { mode, from, to, minUsdc: num(opts, 'min-usdc', 1000000, 1000000000), maxTx: num(opts, 'max-tx', 12000, 50000, 1), limit: num(opts, 'limit', 100, 1000, 1), iris: num(opts, 'iris', 0, 10), sigs };
}
function loadIncidents(file = node_path_1.default.join(__dirname, '..', 'cases', 'incidents.json')) {
    return JSON.parse((0, node_fs_1.readFileSync)(file, 'utf8'));
}
/** A progress file, written whole to a temporary name and then renamed, so a stop mid-write never leaves half a file. */
function fileState(file) {
    return {
        load: () => ((0, node_fs_1.existsSync)(file) ? (0, node_fs_1.readFileSync)(file, 'utf8') : null),
        save: (text) => {
            (0, node_fs_1.writeFileSync)(`${file}.tmp`, text);
            (0, node_fs_1.renameSync)(`${file}.tmp`, file);
        },
    };
}
/** The whole CLI. Returns the exit code; never throws. */
async function run(argv, io) {
    const say = (l) => io.say((0, rpc_1.printed)(l));
    try {
        const { words, opts } = parseArgs(argv);
        for (const k of opts.keys())
            if (!KNOWN.has(k))
                throw new UsageError(`unknown option --${k}`);
        if (opts.has('version')) {
            say(exports.VERSION);
            return 0;
        }
        if (opts.has('help') || words.length === 0 || words[0] === 'help') {
            io.say(exports.HELP);
            return 0;
        }
        const cmd = words.slice(0, 2).join(' ');
        if (cmd === 'pack verify') {
            const dir = words[2];
            if (words.length !== 3 || !dir)
                throw new UsageError('pack verify takes one folder');
            refuseUnused(cmd, opts);
            const pk = opts.get('public-key');
            if (pk === true)
                throw new UsageError('--public-key takes a file');
            if (opts.has('quiet') && opts.get('quiet') !== true)
                throw new UsageError('--quiet takes no value');
            const r = (0, pack_1.verifyPack)(dir, typeof pk === 'string' ? (0, pack_1.loadPublicKey)(pk) : null);
            for (const l of r.lines)
                if (!(opts.has('quiet') && l.startsWith('OK ')))
                    say(l);
            return r.ok ? 0 : 1;
        }
        if (!['replay cctp', 'replay incident', 'replay window', 'realms proposal', 'check multisig', 'check program', 'check proposals', 'check mint', 'check node'].includes(cmd))
            throw new UsageError(`unknown command: ${cmd}`);
        for (const k of WINDOW_ONLY)
            if (opts.has(k) && cmd !== 'replay window')
                throw new UsageError(`--${k} works with replay window only`);
        if (opts.has('quiet'))
            throw new UsageError('--quiet works with pack verify only');
        if (opts.has('stake') && cmd !== 'replay incident')
            throw new UsageError('--stake works with replay incident only');
        const stakeRaw = opts.get('stake');
        const stakeList = typeof stakeRaw === 'string' ? stakeRaw.split(',').filter((s) => s !== '') : [];
        if (stakeRaw !== undefined && (stakeList.length === 0 || stakeList.length > 20 || !stakeList.every(base58_1.isKey)))
            throw new UsageError('--stake takes 1 to 20 stake account addresses, comma separated');
        if (opts.has('state') && cmd !== 'replay cctp')
            throw new UsageError('--state <file> works with replay cctp --from and --to only');
        const raw = opts.get('rpc');
        if (raw === undefined || raw === true)
            throw new UsageError('--rpc <url> is required: give the https URL of a Solana node you choose');
        const url = (0, rpc_1.rpcUrl)(raw === '-' ? (await io.stdinLine()).trim() : raw);
        const rest = words.slice(2);
        if (opts.has('fail-on-weak') && (cmd !== 'check program' || opts.get('fail-on-weak') !== true))
            throw new UsageError('--fail-on-weak works with check program only');
        const packDir = opts.get('pack');
        if ((packDir !== undefined || opts.has('key') || opts.has('node-label')) && (cmd !== 'replay incident' || rest[0] === 'all' || typeof packDir !== 'string'))
            throw new UsageError('--pack <folder> works with replay incident and one incident name');
        const keyFile = opts.get('key');
        const label = opts.get('node-label') ?? 'node';
        if (typeof packDir === 'string' && typeof keyFile !== 'string')
            throw new UsageError('--pack needs --key <file>, the Ed25519 private key that signs the manifest');
        if (typeof label !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(label))
            throw new UsageError('--node-label takes a short name of letters, digits, dot, dash or underscore');
        refuseUnused(cmd, opts);
        if (stakeList.length > 0) {
            const watching = loadIncidents().incidents.filter((i) => i.kind !== 'program-control' && i.watch.wallets.length > 0).map((i) => i.slug);
            if (rest.length !== 1 || !watching.includes(rest[0]))
                throw new UsageError(`--stake works with one incident that watches a wallet: ${watching.join(', ')}`);
        }
        const signingKey = typeof keyFile === 'string' ? (0, pack_1.loadSigningKey)(keyFile) : null;
        if (typeof packDir === 'string' && (0, node_fs_1.existsSync)(packDir) && (0, node_fs_1.readdirSync)(packDir).length > 0)
            throw new UsageError('--pack must name a new or empty folder');
        const now = io.now ?? (() => new Date());
        const rec = typeof packDir === 'string' ? (0, pack_1.recordingFetch)(io.fetch, now) : null;
        const f = rec ? rec.fetch : io.fetch;
        const rpc = io.makeRpc ? io.makeRpc(url, f) : (0, rpc_1.readOnlyRpc)(url, f, undefined, undefined, undefined, say);
        const printed = [];
        const sayRun = rec ? (l) => { const c = (0, rpc_1.printed)(l); printed.push(c); io.say(c); } : say;
        if (cmd === 'replay cctp') {
            if (rest.length > 0)
                throw new UsageError('replay cctp takes no address');
            const a = cctpArgs(opts);
            const statePath = opts.get('state');
            if (statePath !== undefined && (typeof statePath !== 'string' || a.mode !== 'window'))
                throw new UsageError('--state <file> works with replay cctp --from and --to only');
            say(`MODE ${a.mode}${a.mode === 'window' ? ` WINDOW ${a.from} to ${a.to} min-usdc=${a.minUsdc}` : a.mode === 'sigs' ? ` sigs=${a.sigs.length}` : ` limit=${a.limit}`}`);
            const r = await (0, cctp_1.replayCctp)(a, { rpc, fetch: io.fetch, say, ...(typeof statePath === 'string' ? { state: io.stateStore ? io.stateStore(statePath) : fileState(statePath) } : {}) });
            return r.notRead > 0 ? 2 : 0;
        }
        if (cmd === 'replay incident') {
            const name = rest[0];
            const file = loadIncidents();
            const list = name === 'all' ? file.incidents : file.incidents.filter((i) => i.slug === name);
            if (rest.length !== 1 || list.length === 0)
                throw new UsageError(`replay incident takes one of: ${file.incidents.map((i) => i.slug).join(', ')}, all`);
            let ok = 0;
            for (const inc of list) {
                if (inc.kind === 'program-control') {
                    sayRun(`INCIDENT ${inc.id} ${inc.name}`);
                    try {
                        const r = await (0, drift_1.replayDrift)(inc, { rpc, say: sayRun });
                        if (r.notRead > 0)
                            sayRun(`INCIDENT ${inc.id} not read: ${r.notRead} ${NOT_READ_PARTS}`);
                        else {
                            sayRun(`INCIDENT ${inc.id} done`);
                            ok += 1;
                        }
                    }
                    catch (e) {
                        sayRun(`INCIDENT ${inc.id} stopped: ${e instanceof Error ? e.message : String(e)}`);
                    }
                }
                else if (await (0, incident_1.replayIncident)(inc, { rpc, say: sayRun, maxTx: file.maxTx, ...(stakeList.length > 0 ? { knownStake: new Set(stakeList) } : {}) }))
                    ok += 1;
            }
            sayRun(`RULES-REPLAY incidents: ${ok} of ${list.length} read`);
            if (rec && signingKey && typeof packDir === 'string') {
                const w = (0, pack_1.writePack)({ dir: packDir, snapshots: rec.snapshots, lines: printed, key: signingKey, nodeLabel: label, toolVersion: exports.VERSION, now });
                say(`PACK written files=${w.files} node-answers=${rec.snapshots.length} manifest-sha256=${w.manifestSha256}`);
                say('PACK check it with: solana-fundflow-watch pack verify <folder>');
            }
            // Not read is exit 2, as for every other command that could not read (grant break, 2026-12-18).
            return ok === list.length ? 0 : 2;
        }
        if (cmd === 'replay window') {
            if (rest.length > 0)
                throw new UsageError('replay window takes no address; give the program with --program');
            const w = windowCase(opts);
            say(`RUN replay window program=${w.program}`);
            const r = await (0, drift_1.replayDrift)(w, { rpc, say });
            if (r.notRead > 0) {
                say(`RUN replay window not read: ${r.notRead} ${NOT_READ_PARTS}`);
                return 2;
            }
            say('RUN replay window done');
            return 0;
        }
        if (cmd === 'realms proposal') {
            if (rest.length !== 1)
                throw new UsageError('realms proposal takes one proposal address');
            requireKeys('realms proposal', rest);
            return (0, realms_1.realmsProposal)(rest[0], { rpc, say });
        }
        if (cmd === 'check node') {
            if (rest.length > 0)
                throw new UsageError('check node takes no address');
            return await (0, node_1.checkNode)({ rpc, say });
        }
        if (cmd === 'check proposals') {
            if (rest.length !== 1)
                throw new UsageError('check proposals takes one multisig, proposal or transaction address');
            requireKeys('check proposals', rest);
            if (opts.has('all') && opts.get('all') !== true)
                throw new UsageError('--all takes no value');
            return await (0, proposals_1.checkProposals)(rest[0], { rpc, say, last: num(opts, 'last', proposals_1.LAST_DEFAULT, proposals_1.LAST_MAX, 1), all: opts.has('all'), waitFloor: num(opts, 'wait-floor', proposals_1.WAIT_FLOOR_DEFAULT, WAIT_FLOOR_MAX) });
        }
        if (cmd === 'check mint') {
            if (rest.length === 0 || rest.length > 20)
                throw new UsageError('check mint takes 1 to 20 token addresses');
            requireKeys('check mint', rest);
            return await (0, mint_1.checkMints)(rest, { rpc, say });
        }
        if (cmd === 'check program') {
            if (rest.length === 0 || rest.length > 20)
                throw new UsageError('check program takes 1 to 20 addresses');
            requireKeys('check program', rest);
            // The grant thread's p3 (2026-12-17): without --fail-on-weak the floor changes no line and no exit code, so it is
            // refused rather than silently ignored. Signed as TO-3520.
            if (opts.has('wait-floor') && opts.get('fail-on-weak') !== true)
                throw new UsageError('--wait-floor on check program needs --fail-on-weak');
            return await (0, program_1.checkPrograms)(rest, { rpc, say, ...(opts.get('fail-on-weak') === true ? { failOnWeak: true } : {}), waitFloor: num(opts, 'wait-floor', 0, WAIT_FLOOR_MAX) });
        }
        if (rest.length === 0 || rest.length > 50)
            throw new UsageError('check multisig takes 1 to 50 multisig addresses');
        requireKeys('check multisig', rest);
        return await (0, check_1.checkMultisigs)(rest, { rpc, say, waitFloor: num(opts, 'wait-floor', 0, WAIT_FLOOR_MAX) });
    }
    catch (e) {
        if (e instanceof UsageError || e instanceof pack_1.PackError || (e instanceof Error && e.name === 'RpcError')) {
            say(`error: ${e.message}`);
            // A node that did not answer is not a usage mistake, so it gets no usage line (AG CC438 W2, 2026-12-19).
            if (!(e instanceof Error && e.name === 'RpcError'))
                say('Run with --help for usage.');
            return 2;
        }
        say(`stopped: ${e instanceof Error ? e.message : String(e)}`);
        return 2;
    }
}
async function readStdinLine() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? '';
}
if (require.main === module) {
    run(process.argv.slice(2), { say: (l) => console.log(l), fetch: globalThis.fetch, stdinLine: readStdinLine }).then((code) => {
        process.exitCode = code;
    });
}
