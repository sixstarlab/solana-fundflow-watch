// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `check mint`, from made-up accounts in the token programs' own layouts. No real token or key.
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { checkMints } from '../src/commands/mint';
import { PROGRAMS } from '../src/decode';
import { ROLE_WORDS, fewestKeys, parseMint, parseTokenMultisig } from '../src/mint';
import { LOADER, SQUADS_V4, governanceProgram, memberKeys, nativeTreasury, offKey, programAccount, programDataAccount, squadsV4Multisig, governanceAccount, GOV, v4Vault } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, keyBytes, u16, u32, u64 } from './helpers';

const TOKEN = PROGRAMS.splToken;
const T22 = PROGRAMS.token2022;
const [A, B, C, D] = memberKeys('mint-key', 4) as [string, string, string, string];
const MINT = key('mint');
type Accounts = Record<string, readonly [string, Uint8Array]>;

const option = (k: string | null): Buffer => (k === null ? Buffer.alloc(36) : Buffer.concat([u32(1), keyBytes(k)]));
const mint = (o: { mint?: string | null; freeze?: string | null; supply?: number; init?: number }): Buffer => Buffer.concat([option(o.mint ?? null), u64(o.supply ?? 1000), Buffer.from([6, o.init ?? 1]), option(o.freeze ?? null)]);
const ext = (type: number, value: Uint8Array): Buffer => Buffer.concat([u16(type), u16(value.length), value]);
const mint22 = (base: Buffer, ...entries: readonly Buffer[]): Buffer => Buffer.concat([base, Buffer.alloc(83), Buffer.from([1]), ...entries]);
const NONE = Buffer.alloc(32);
const tokenMultisig = (m: number, signers: readonly string[], init = 1): Buffer => Buffer.concat([Buffer.from([m, signers.length, init]), ...signers.map(keyBytes), Buffer.alloc((11 - signers.length) * 32)]);

/** An account as the node gives it. A program account (loader tag 2) is executable. */
const info = (accounts: Accounts, a: unknown) => {
  const found = accounts[a as string];
  if (found === undefined) return { context: { slot: 1 }, value: null };
  const r = accountInfo(found[0], found[1]);
  return found[0] === LOADER && found[1][0] === 2 ? { ...r, value: { ...r.value, executable: true } } : r;
};
const rpcOf = (accounts: Accounts) =>
  fakeRpc({
    getAccountInfo: ([a]) => info(accounts, a),
    getSignaturesForAddress: () => [],
  });
const check = async (accounts: Accounts, mints: readonly string[] = [MINT]) => {
  const out: string[] = [];
  const code = await checkMints(mints, { rpc: rpcOf(accounts), say: (l) => out.push(l) });
  return { code, out, text: out.join('\n'), key: (power: string) => out.find((l) => l.startsWith(`KEY power=${power} `)) ?? '' };
};

describe('what the mint names', () => {
  it('no key at all: said in plain words, exit 0', async () => {
    const r = await check({ [MINT]: [TOKEN, mint({})] });
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe(`MINT ${MINT} program=token decimals=6 supply=1000 powers=0 extensions=none all-extensions-known=yes says="No key can make more of this token, freeze it or change its rules."`);
  });
  it('one key makes more, another one freezes', async () => {
    const r = await check({ [MINT]: [TOKEN, mint({ mint: A, freeze: B })] });
    expect(r.key('mint')).toBe(`KEY power=mint address=${A} via=key grade=one_key_no_window keys-to-take=1 window=0s unproven=no says="Can make more tokens. One key controls it, with no waiting time."`);
    expect(r.key('freeze')).toContain(`address=${B}`);
    expect(r.code).toBe(0);
  });
  it('a freeze key and no mint key: no one can make more', async () => {
    expect((await check({ [MINT]: [TOKEN, mint({ freeze: B })] })).out[0]).toContain('says="No one can make more of this token."');
  });
  it('every Token-2022 extension with a key is listed, more than eight of them too', async () => {
    const one = (t: number) => ext(t, keyBytes(A));
    const entries = [ext(1, Buffer.concat([keyBytes(A), keyBytes(B), Buffer.alloc(44)])), one(3), one(4), one(10), one(12), ext(14, Buffer.concat([keyBytes(A), NONE])), one(16), one(18), one(19), one(20), one(21), one(22), one(25), one(26), one(28)];
    const m = parseMint(T22, mint22(mint({ mint: A, freeze: A }), ...entries))!;
    const roles = m.authorities.map((a) => a.role);
    // Every role but the hook program, which is all zero here and so means nobody.
    expect(new Set(roles)).toEqual(new Set(Object.keys(ROLE_WORDS).filter((r) => r !== 'transfer-hook-program')));
    const r = await check({ [MINT]: [T22, mint22(mint({ mint: A, freeze: A }), ...entries)] });
    expect(r.out.filter((l) => l.startsWith('KEY '))).toHaveLength(18);
    expect(r.code).toBe(0);
  });
  it('an extension that is not known: said, exit 2, and never "no key"', async () => {
    const r = await check({ [MINT]: [T22, mint22(mint({}), ext(99, Buffer.alloc(4)))] });
    expect(r.code).toBe(2);
    expect(r.out[0]).toContain('extensions=unknown-99 all-extensions-known=no');
    expect(r.out[0]).not.toContain('No key can');
    expect(r.out[1]).toContain('there may be more keys than are listed here');
  });
  it('bytes that are not a whole mint do not parse', () => {
    const good = mint22(mint({ mint: A }), ext(12, keyBytes(B)));
    expect(parseMint(T22, good)!.authorities).toHaveLength(2);
    const bad: readonly (readonly [string, string, Buffer])[] = [
      ['cut in an extension', T22, good.subarray(0, good.length - 1)],
      ['an extension shorter than its key', T22, mint22(mint({ mint: A }), ext(12, Buffer.alloc(31)))],
      ['a token account, not a mint', T22, Buffer.concat([mint({}), Buffer.alloc(83), Buffer.from([2])])],
      ['padding that is not empty', T22, Buffer.concat([mint({}), Buffer.alloc(82, 1), Buffer.from([0, 1])])],
      ['bytes after the end mark', T22, mint22(mint({}), Buffer.alloc(4), ext(12, keyBytes(B)))],
      ['a long account of the first token program', TOKEN, good],
      ['not initialized', TOKEN, mint({ mint: A, init: 0 })],
      ['an option tag that is not 0 or 1', TOKEN, Buffer.concat([u32(2), mint({ mint: A }).subarray(4)])],
      ['another program', key('someone'), mint({ mint: A })],
    ];
    for (const [why, owner, b] of bad) expect(parseMint(owner, b), why).toBe(null);
  });
});

describe('who controls a key', () => {
  it('a token multisig, by the fewest different keys that can act', async () => {
    const ms = offKey('token-ms');
    const r = await check({ [MINT]: [TOKEN, mint({ mint: ms })], [ms]: [TOKEN, tokenMultisig(2, [A, B, C])] });
    expect(r.key('mint')).toContain('via=token-multisig grade=few_keys_no_window keys-to-take=2 window=0s unproven=no');
  });
  it('one key in two places of a 2 of 3 is one key', async () => {
    const ms = offKey('token-ms');
    const r = await check({ [MINT]: [TOKEN, mint({ mint: ms })], [ms]: [TOKEN, tokenMultisig(2, [A, A, C])] });
    expect(r.key('mint')).toContain('grade=one_key_no_window keys-to-take=1');
    expect(r.key('mint')).toContain('One key controls it');
  });
  it('fewestKeys: places, the zero key and programs', () => {
    const all = (): boolean => true;
    expect(fewestKeys({ m: 3, signers: [A, A, B, C] }, all)).toBe(2);
    expect(fewestKeys({ m: 2, signers: [A, B, '11111111111111111111111111111111'] }, all)).toBe(2);
    expect(fewestKeys({ m: 3, signers: [A, B, D] }, (k) => k !== D)).toBe(null);
    // The zero key can never sign, so its places fill nothing.
    const zero = '11111111111111111111111111111111';
    expect(fewestKeys({ m: 2, signers: [zero, zero, A] }, all)).toBe(null);
    expect(fewestKeys({ m: 2, signers: [zero, zero, A, B] }, all)).toBe(2);
  });
  it('places held by programs only: it does not claim a number', async () => {
    const ms = offKey('token-ms');
    const r = await check({ [MINT]: [TOKEN, mint({ mint: ms })], [ms]: [TOKEN, tokenMultisig(2, [offKey('p1'), offKey('p2'), A])] });
    expect(r.key('mint')).toContain('grade=unknown');
    expect(r.key('mint')).toContain('Programs hold too many of its places');
  });
  it('the original program does not read a Token-2022 multisig; Token-2022 reads one of the original program', async () => {
    const other = await check({ [MINT]: [TOKEN, mint({ mint: A })], [A]: [T22, tokenMultisig(3, [B, C, D])] });
    expect(other.key('mint')).toContain('via=key grade=one_key');
    const own = await check({ [MINT]: [T22, mint22(mint({ mint: A }))], [A]: [TOKEN, tokenMultisig(2, [B, C, D])] });
    expect(own.key('mint')).toContain('via=token-multisig');
    expect(own.key('mint')).toContain('keys-to-take=2');
  });
  it('a multisig that is not set up: nobody is named, and the token is not checked in full', async () => {
    for (const ms of [offKey('token-ms'), A]) {
      const r = await check({ [MINT]: [TOKEN, mint({ mint: ms })], [ms]: [TOKEN, tokenMultisig(1, [B], 0)] });
      expect(r.key('mint')).toContain('grade=unknown keys-to-take=none window=none unproven=yes');
      expect(r.code).toBe(2);
    }
    expect(parseTokenMultisig(TOKEN, tokenMultisig(3, [A, B]))).toBe(null);
  });
  it('a wallet still signs when something else is stored at its address', async () => {
    for (const owner of [PROGRAMS.system, TOKEN, T22, key('any-program')])
      for (const size of [0, 80, 165, 355])
        for (const role of ['mint', 'metadata'] as const) {
          if (role === 'mint' && size === 355 && owner !== key('any-program') && owner !== PROGRAMS.system) continue;
          const m = role === 'mint' ? mint22(mint({ mint: A })) : mint22(mint({}), ext(19, Buffer.concat([keyBytes(A), Buffer.alloc(60)])));
          const r = await check({ [MINT]: [T22, m], [A]: [owner, Buffer.alloc(size, 1)] });
          expect(r.key(role), `${owner} ${size}`).toContain('via=key grade=one_key');
          expect(r.code).toBe(0);
        }
  });
  it('a holder nobody could name makes the exit code 2', async () => {
    for (const accounts of [{ [MINT]: [TOKEN, mint({ mint: offKey('nothing') })] }, { [MINT]: [T22, mint22(mint({}), ext(14, Buffer.concat([NONE, keyBytes(D)])))], [D]: [key('any-program'), Buffer.alloc(80, 3)] }] as Accounts[]) {
      const r = await check(accounts);
      expect(r.text).toContain('grade=unknown keys-to-take=none window=none unproven=yes');
      expect(r.text).toContain('0 checked, 1 not checked in full');
      expect(r.code).toBe(2);
    }
  });
  it('a token multisig cannot sign for the metadata: it is not shown as one there', async () => {
    const ms = offKey('token-ms');
    const r = await check({ [MINT]: [T22, mint22(mint({ mint: ms }), ext(19, keyBytes(ms)))], [ms]: [T22, tokenMultisig(1, [A])] });
    expect(r.key('mint')).toContain('via=token-multisig');
    expect(r.key('metadata')).not.toContain('via=token-multisig');
    expect(r.key('metadata')).toContain('keys-to-take=none');
    const signs = await check({ [MINT]: [T22, mint22(mint({ mint: A }), ext(19, keyBytes(A)))], [A]: [T22, tokenMultisig(3, [B, C, D])] });
    expect(signs.key('mint')).toContain('keys-to-take=3');
    expect(signs.key('metadata')).toContain('keys-to-take=1');
  });
  it('the vault of a Squads multisig is judged by the multisig', async () => {
    const squad = offKey('squad');
    const vault = v4Vault(squad, 0);
    const accounts: Accounts = { [MINT]: [TOKEN, mint({ mint: vault })], [squad]: [SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 86400, members: [A, B, C].map((k) => [k, 7] as const) })] };
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => info(accounts, a),
      getSignaturesForAddress: () => [{ signature: 's1', slot: 1, err: null, blockTime: 1 }],
      getTransaction: () => ({ slot: 1, blockTime: 1, meta: { err: null, innerInstructions: [] }, transaction: { signatures: ['s1'], message: { header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 }, accountKeys: [A, squad, vault, SQUADS_V4], instructions: [{ programIdIndex: 3, accounts: [1, 2], data: '' }] } } }),
    });
    const out: string[] = [];
    await checkMints([MINT], { rpc, say: (l) => out.push(l) });
    expect(out[1]).toContain('via=squads grade=few_keys_with_window keys-to-take=2 window=86400s');
    expect(out[1]).toContain('2 keys together control it, after a wait of 1 day.');
  });
  it('the address of a program or of a multisig itself does not say who can use the power', async () => {
    const program = key('a-program');
    const data = key('its-data');
    const squad = offKey('squad');
    for (const [a, extra, word] of [
      [program, { [program]: [LOADER, programAccount(data)], [data]: [LOADER, programDataAccount(A)] }, 'program'],
      [squad, { [squad]: [SQUADS_V4, squadsV4Multisig({ threshold: 2, timeLock: 0, members: [A, B, C].map((k) => [k, 7] as const) })] }, 'multisig'],
    ] as const) {
      const r = await check({ [MINT]: [TOKEN, mint({ mint: a })], ...(extra as unknown as Accounts) });
      expect(r.key('mint')).toContain('grade=unknown');
      expect(r.key('mint')).toContain(`This is the address of a ${word} itself`);
    }
  });
  it('the program of a transfer hook is judged by who can change that program', async () => {
    const hook = key('hook-program');
    const data = key('hook-data');
    const at = (authority: string | null) => ({ [MINT]: [T22, mint22(mint({}), ext(14, Buffer.concat([NONE, keyBytes(hook)])))] as const, [hook]: [LOADER, programAccount(data)] as const, [data]: [LOADER, programDataAccount(authority)] as const });
    expect((await check(at(A))).key('transfer-hook-program')).toContain('via=program grade=one_key_no_window');
    expect((await check(at(null))).key('transfer-hook-program')).toContain('Nobody can change this program.');
  });
  it('a DAO', async () => {
    const gov = offKey('governance');
    const vault = nativeTreasury(gov, GOV);
    const r = await check({ [MINT]: [TOKEN, mint({ mint: vault })], [gov]: [GOV, governanceAccount(172800, 259200)], ...governanceProgram(GOV) });
    // Without a transaction that shows the governance account the treasury cannot be followed, and that is said.
    expect(r.key('mint')).toMatch(/grade=(unknown|pda_other|dao_pda)/);
    expect(r.key('mint')).not.toContain('via=key');
  });
  it('a key that a program this tool does not know holds: could not prove which one, exit 2', async () => {
    const held = offKey('held-by-a-program');
    const r = await check({ [MINT]: [TOKEN, mint({ mint: held })], [held]: [key('some-program'), Buffer.alloc(40)] });
    expect(r.key('mint')).toContain('grade=pda_other');
    expect(r.key('mint')).toContain('unproven=yes');
    expect(r.key('mint')).toContain('Another program controls it, and this check could not prove which one.');
    expect(r.out.at(-1)).toBe('CHECK mint: 1 asked, 0 checked, 1 not checked in full');
    expect(r.code).toBe(2);
  });
  it('an address that has a private key and holds a program: it is not called a wallet', async () => {
    const r = await check({ [MINT]: [TOKEN, mint({ mint: A })], [A]: [LOADER, programAccount(key('a-data'))], [key('a-data')]: [LOADER, programDataAccount(B)] });
    expect(r.key('mint')).not.toContain('via=key');
    expect(r.key('mint')).toContain('This is the address of a program itself');
    expect(r.code).toBe(2);
  });
  it('nothing at an address that has no private key: could not tell', async () => {
    const r = await check({ [MINT]: [TOKEN, mint({ mint: offKey('nothing') })] });
    expect(r.key('mint')).toMatch(/grade=(unknown|pda_other)/);
  });
});

describe('it fails closed', () => {
  it('a key that did not read is said, exit 2, and the others are still shown', async () => {
    const rpc = fakeRpc({
      getAccountInfo: ([a]) => {
        if (a === MINT) return accountInfo(TOKEN, mint({ mint: A, freeze: B }));
        if (a === A) throw new Error('node said no');
        return { context: { slot: 1 }, value: null };
      },
    });
    const out: string[] = [];
    expect(await checkMints([MINT], { rpc, say: (l) => out.push(l) })).toBe(2);
    expect(out[1]).toBe(`KEY power=mint address=${A} NOT-READ (node said no) says="Can make more tokens."`);
    expect(out[2]).toContain('via=key');
    expect(out.at(-1)).toBe('CHECK mint: 1 asked, 0 checked, 1 not checked in full');
  });
  it('an address that is no mint: said, exit 2, the next one is still checked', async () => {
    const r = await check({ [MINT]: [TOKEN, mint({})] }, [key('gone'), MINT]);
    expect(r.code).toBe(2);
    expect(r.out[0]).toBe(`NOT-CHECKED ${key('gone')} no account`);
    expect(r.out[1]).toContain('No key can make more');
  });
});

describe('the command line', () => {
  it('asks for one to twenty token addresses', async () => {
    for (const a of [[], Array.from({ length: 21 }, (_, i) => key(`m${i}`)), ['not-an-address']]) {
      const out: string[] = [];
      expect(await run(['check', 'mint', ...a, '--rpc', 'https://node.invalid'], { say: (l) => out.push(l), fetch: null as never, stdinLine: async () => '', makeRpc: () => rpcOf({}) })).toBe(2);
      expect(out.join('\n')).toContain('error:');
    }
  });
});
