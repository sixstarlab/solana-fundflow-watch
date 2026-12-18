// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { rawPublicKey } from '../src/pack';
import { type FetchLike, readOnlyRpc } from '../src/rpc';
import { LOADER, programAccount, programDataAccount } from './fixtures/accounts';
import { accountInfo, key, txJson } from './helpers';

const NODE = 'https://node.invalid/secret-path-part';
const now = () => new Date('2026-12-13T12:00:00.000Z');
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'ffw-pack-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function keys(dir: string): { priv: string; pubPem: string; pubRaw: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const priv = path.join(dir, 'operator.pem');
  writeFileSync(priv, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const pubPem = path.join(dir, 'operator.pub.pem');
  writeFileSync(pubPem, publicKey.export({ format: 'pem', type: 'spki' }));
  const pubRaw = path.join(dir, 'operator.pub.b64');
  writeFileSync(pubRaw, `${rawPublicKey(privateKey)}\n`);
  return { priv, pubPem, pubRaw };
}

/** A made-up node: one getTransaction answer, and a 429 on the first call so a refused answer can be seen not kept. */
function fakeNode(): { fetch: FetchLike; sent: string[] } {
  const sent: string[] = [];
  let calls = 0;
  const tx = txJson({ signer: key('payer'), blockTime: 1665526753, instructions: [{ program: key('some-program'), accounts: [key('w')], data: Buffer.from([1, 2, 3]) }] });
  const fetch: FetchLike = async (_url, init) => {
    calls += 1;
    const asked = JSON.parse(init?.body ?? '{}') as { method: string };
    if (calls === 1) return { ok: false, status: 429, json: async () => ({}), text: async () => '{"error":"slow down"}', headers: { get: () => null } };
    // The watched Mango program and its programdata read, so the incident is read whole (a programdata account that does
    // not read makes the incident "not read" since the grant bug hunt H1, 2026-12-18).
    const acct = (asked as { params?: unknown[] }).params?.[0];
    const result =
      asked.method === 'getTransaction' ? tx
      : asked.method === 'getSignaturesForAddress' ? []
      : acct === 'mv3ekLzLbnVPNxjSKvqBpU3ZeZXPQdEC3bp5MDEBG68' ? accountInfo(LOADER, programAccount(key('mango-programdata')))
      : acct === key('mango-programdata') ? accountInfo(LOADER, programDataAccount(key('mango-authority')))
      : { value: null };
    const text = JSON.stringify({ jsonrpc: '2.0', result, id: 1 });
    sent.push(text);
    return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text, headers: { get: () => null } };
  };
  return { fetch, sent };
}

async function cli(args: string[], fetch: FetchLike = fakeNode().fetch): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const code = await run(args, { say: (l) => out.push(l), fetch, stdinLine: async () => '', now, makeRpc: (u, f) => readOnlyRpc(u, f, 0, 3, async () => {}) });
  return { code, out };
}

async function makePack(): Promise<{ dir: string; k: ReturnType<typeof keys>; sent: string[]; out: string[] }> {
  const base = tmp();
  const k = keys(base);
  const dir = path.join(base, 'pack');
  const node = fakeNode();
  const { code, out } = await cli(['replay', 'incident', 'mango', '--rpc', NODE, '--pack', dir, '--key', k.priv, '--node-label', 'test-node'], node.fetch);
  expect(code).toBe(0);
  return { dir, k, sent: node.sent, out };
}

// A small JSON Schema check for the keywords schema v0.1 uses.
const schema = JSON.parse(readFileSync(path.join(__dirname, '..', 'schema', 'evidence-pack-v0.1.schema.json'), 'utf8')) as Record<string, unknown>;
type S = Record<string, unknown>;
function check(v: unknown, s: S, at: string, errs: string[]): void {
  if (typeof s.$ref === 'string') return check(v, (schema.$defs as Record<string, S>)[s.$ref.replace('#/$defs/', '')]!, at, errs);
  if ('const' in s && v !== s.const) errs.push(`${at}: not ${JSON.stringify(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.includes(v)) errs.push(`${at}: not one of ${s.enum.join(',')}`);
  if (s.type === 'string' && typeof v !== 'string') errs.push(`${at}: not a string`);
  if (s.type === 'integer' && !Number.isInteger(v)) errs.push(`${at}: not an integer`);
  if (typeof s.pattern === 'string' && (typeof v !== 'string' || !new RegExp(s.pattern).test(v))) errs.push(`${at}: does not match ${s.pattern}`);
  if (typeof s.minimum === 'number' && (typeof v !== 'number' || v < s.minimum)) errs.push(`${at}: below ${s.minimum}`);
  if (s.type === 'array') {
    if (!Array.isArray(v)) errs.push(`${at}: not an array`);
    else if (s.items) v.forEach((x, i) => check(x, s.items as S, `${at}[${i}]`, errs));
  }
  if (s.type === 'object') {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return void errs.push(`${at}: not an object`);
    const o = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, S>;
    for (const r of (s.required ?? []) as string[]) if (!(r in o)) errs.push(`${at}: missing ${r}`);
    for (const [k2, x] of Object.entries(o)) {
      if (props[k2]) check(x, props[k2]!, `${at}.${k2}`, errs);
      else if (s.additionalProperties === false) errs.push(`${at}: extra ${k2}`);
    }
  }
}

describe('evidence pack writer', () => {
  it('writes the node answers byte for byte, the printed lines, a manifest and pack.json, and verify passes', async () => {
    const { dir, k, sent, out } = await makePack();
    expect(out.some((l) => l.startsWith('PACK written files=4 node-answers=2 manifest-sha256='))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['MANIFEST.sha256', 'output.txt', 'pack.json', 'rpc']);
    expect(readdirSync(path.join(dir, 'rpc')).sort()).toEqual(['0001-getAccountInfo.json', '0002-getTransaction.json', 'index.json']);
    expect(sent).toHaveLength(2);
    expect(readFileSync(path.join(dir, 'rpc', '0001-getAccountInfo.json'), 'utf8')).toBe(sent[0]);
    expect(readFileSync(path.join(dir, 'rpc', '0002-getTransaction.json'), 'utf8')).toBe(sent[1]);
    expect(readFileSync(path.join(dir, 'output.txt'), 'utf8')).toContain('RULES-REPLAY incidents: 1 of 1 read\n');
    const v = await cli(['pack', 'verify', dir, '--public-key', k.pubPem]);
    expect(v.code).toBe(0);
    expect(v.out).toEqual(['OK output.txt', 'OK rpc/0001-getAccountInfo.json', 'OK rpc/0002-getTransaction.json', 'OK rpc/index.json', 'PACK-JSON matches', 'UNSIGNED pack.json pack.createdUtc, pack.tool, custody.signedUtc and incident (the signature covers MANIFEST.sha256 and the files it names)', 'SIGNATURE ok key=from --public-key', 'VERIFY ok files=4']);
    expect((await cli(['pack', 'verify', dir, '--public-key', k.pubRaw])).code).toBe(0);
  });

  it('keeps a refused (429) answer out of the pack', async () => {
    const { dir, sent } = await makePack();
    const index = JSON.parse(readFileSync(path.join(dir, 'rpc', 'index.json'), 'utf8')) as { method: string; nodeLabel: string; readUtc: string }[];
    expect(index).toHaveLength(sent.length);
    expect(index.map((i) => i.method)).toEqual(['getAccountInfo', 'getTransaction']);
    expect(index[1]).toMatchObject({ nodeLabel: 'test-node', readUtc: '2026-12-13T12:00:00Z' });
    for (const f of readdirSync(path.join(dir, 'rpc'))) expect(readFileSync(path.join(dir, 'rpc', f), 'utf8')).not.toContain('slow down');
  });

  it('pack.json follows schema v0.1 and names no node URL anywhere in the pack', async () => {
    const { dir } = await makePack();
    const doc = JSON.parse(readFileSync(path.join(dir, 'pack.json'), 'utf8')) as Record<string, unknown>;
    const errs: string[] = [];
    check(doc, schema, '$', errs);
    expect(errs).toEqual([]);
    expect(doc.incident).toEqual({ filledBy: '', stillMoving: 'unknown' });
    expect(doc.transfers).toEqual([]);
    const all = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of all(dir)) expect(readFileSync(f, 'utf8')).not.toContain('node.invalid');
  });

  it('verify fails on a changed, missing or extra file, an edited pack.json, or another key', async () => {
    const changed = await makePack();
    appendFileSync(path.join(changed.dir, 'output.txt'), 'one more line\n');
    const a = await cli(['pack', 'verify', changed.dir]);
    expect(a.code).toBe(1);
    expect(a.out).toContain('CHANGED output.txt');
    expect(a.out.at(-1)).toBe('VERIFY FAILED problems=1');

    const missing = await makePack();
    rmSync(path.join(missing.dir, 'rpc', 'index.json'));
    expect((await cli(['pack', 'verify', missing.dir])).out).toContain('MISSING rpc/index.json');

    const extra = await makePack();
    mkdirSync(path.join(extra.dir, 'notes'));
    writeFileSync(path.join(extra.dir, 'notes', 'added.txt'), 'x');
    const e = await cli(['pack', 'verify', extra.dir]);
    expect(e.code).toBe(1);
    expect(e.out).toContain('EXTRA notes/added.txt');

    const edited = await makePack();
    const p = path.join(edited.dir, 'pack.json');
    writeFileSync(p, readFileSync(p, 'utf8').replace('"output.txt"', '"output2.txt"'));
    expect((await cli(['pack', 'verify', edited.dir])).out).toContain('PACK-JSON differs');

    const other = await makePack();
    const stranger = keys(tmp());
    const s = await cli(['pack', 'verify', other.dir, '--public-key', stranger.pubPem]);
    expect(s.code).toBe(1);
    expect(s.out).toContain('SIGNATURE BAD key=from --public-key');
  });

  it('verify fails when the manifest is changed, even if pack.json is changed to match', async () => {
    const { dir, k } = await makePack();
    const out = path.join(dir, 'output.txt');
    const before = createHash('sha256').update(readFileSync(out)).digest('hex');
    appendFileSync(out, 'x\n');
    const after = createHash('sha256').update(readFileSync(out)).digest('hex');
    for (const f of ['MANIFEST.sha256', 'pack.json']) writeFileSync(path.join(dir, f), readFileSync(path.join(dir, f), 'utf8').split(before).join(after));
    const v = await cli(['pack', 'verify', dir, '--public-key', k.pubPem]);
    expect(v.code).toBe(1);
    expect(v.out).toContain('OK output.txt');
    expect(v.out).toContain('PACK-JSON matches');
    expect(v.out).toContain('SIGNATURE BAD key=from --public-key');
  });

  it('says where the key came from when no --public-key is given', async () => {
    const { dir } = await makePack();
    const v = await cli(['pack', 'verify', dir]);
    expect(v.code).toBe(0);
    expect(v.out).toContain("SIGNATURE ok key=from the pack (to trust it, get the operator's public key from the operator and pass --public-key)");
  });

  it('refuses a pack with all, without a key, into a folder that has files, or with a key that is not Ed25519', async () => {
    const base = tmp();
    const k = keys(base);
    expect((await cli(['replay', 'incident', 'all', '--rpc', NODE, '--pack', path.join(base, 'p1'), '--key', k.priv])).code).toBe(2);
    expect((await cli(['replay', 'incident', 'mango', '--rpc', NODE, '--pack', path.join(base, 'p2')])).out[0]).toBe('error: --pack needs --key <file>, the Ed25519 private key that signs the manifest');
    expect((await cli(['replay', 'incident', 'mango', '--rpc', NODE, '--pack', base, '--key', k.priv])).out[0]).toBe('error: --pack must name a new or empty folder');
    const ec = path.join(base, 'ec.pem');
    writeFileSync(ec, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
    expect((await cli(['replay', 'incident', 'mango', '--rpc', NODE, '--pack', path.join(base, 'p3'), '--key', ec])).out[0]).toBe('error: --key must be an Ed25519 private key');
    expect((await cli(['replay', 'cctp', '--rpc', NODE, '--recent', '--pack', path.join(base, 'p4'), '--key', k.priv])).code).toBe(2);
    expect((await cli(['replay', 'incident', 'mango', '--rpc', NODE, '--pack', path.join(base, 'p5'), '--key', k.priv, '--node-label', 'https://x'])).code).toBe(2);
    expect((await cli(['pack', 'verify', path.join(base, 'nothing-here')])).out[0]).toBe('error: no MANIFEST.sha256 in that folder');
  });

  it('a run without --pack writes nothing and records nothing', async () => {
    const { code, out } = await cli(['replay', 'incident', 'mango', '--rpc', NODE]);
    expect(code).toBe(0);
    expect(out.some((l) => l.startsWith('PACK'))).toBe(false);
  });
});
