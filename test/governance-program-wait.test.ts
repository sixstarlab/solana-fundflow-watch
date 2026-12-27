// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The wait printed for a DAO is the SHORTER of two: its own, and the wait of the DAO that can upgrade the governance program
// it runs on (break pass, round 2, 2026-12-23). Before, a DAO with a day's wait printed that day although another DAO could
// change the program under it with no wait. The account bytes are real, read on mainnet (finalized) on 2026-12-23.
import { describe, expect, it } from 'vitest';
import { GOVERNANCE_AUTHORITIES, GOVERNANCE_CONTROLLERS, GOVERNANCE_PROGRAMS, checkPrograms, isNativeTreasuryOf, parseGovernanceTimes, reasonOf } from '../src/commands/program';
import { GOV, LOADER, SQUADS_V4, ZERO, governanceAccount, governanceProgram, memberKeys, nativeTreasury, offKey, programAccount, programDataAccount, squadsV4Multisig } from './fixtures/accounts';
import { accountInfo, fakeRpc, key, sig, txJson } from './helpers';

const COPY_A = 'GovMaiHfpVPw8BAM1mbdzgmSZYDw2tdP32J2fapoQoYs';
const COPY_B = 'jdaoDN37BrVRvxuXSeyR7xE5Z9CAoQApexGrQJbnj6V';
const COPY_D = 'dgov7NC8iaumWw3k8TkmLDybvZBCmd1qwxgLAGAsWxf';
const COPY_D_GOVERNANCE = 'EtdQJEMl0k1arz+CioA1+M49XU0ju3UjfYtmRt4+404+t7kkxdRa/TV97Gugf8x7hXNOqCgSb4PPH54RgT2h2MQAAAAAAAIAyBeoBAAAAIBRAQAARgUAAgIAHgEAAAAAAAAAAAIAowIAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const COPY_C = 'gUAedF544JeE6NYbQakQvribHykUNgaPJqcgf3UQVnY';
/** The governance account behind each program's pinned authority, as the chain held it. GovER5's lives on its own copy. */
const REAL: Readonly<Record<string, string>> = {
  [COPY_A]: 'E2oYHCgTvlJMvNSguAOdd9J7UJmNH1jJh2PXJTjd97bi6uRZgYiCUh6Q0WzS58StyLXO8dsC0sPF2Mc4Klha2sgAAAAAAAIAgMakfo0DAAAAAACA9AMAAgAyADIBAAAAAAAAAAECgFEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  [COPY_B]: 'E0V1g1Qyb+Zs2sVi6jqctzHlbWV3ZqbkPPJLA4vZxyRACuvCF8hQEktcXd13c0sVuhzjlnauFR3pSLdkiD5WYS4BAAAAAAEAoHJOGAkAAAAAAACAOgkAAgAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  [COPY_C]: 'E0ens6Y+pqMdkBoPS9lTqhq+2BR6Ycz7E5KvOIE7rsCcChxeX/UCn2uAwyWQArOU3A8pOfXpJSqMEUzm18k+rckBAAAAADwAEKXU6AAAAAAAAACA9AMAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  [GOV]: 'EhtwfDqUd95pc2NRr+RF7I+tGMendCg8u2q0PP1g8gGnoDWdBjiaJzGnB1J/MFxvN53ImJrPEzdYmhQC75JVvfcAAAAAAv//////////AAAAAID0AwACADwAPAEAAAAAAAAAAQKAUQEACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
};
const real = (p: string): Buffer => Buffer.from(REAL[p]!, 'base64');
const controllerOf = (p: string): { governance: string; program: string } => GOVERNANCE_CONTROLLERS.get(p) ?? { governance: GOVERNANCE_AUTHORITIES.get(p)!, program: p };

type Accounts = Record<string, readonly [string, Buffer, boolean?]>;
const PROGRAM = key('wait-program');
const PD = key('wait-programdata');
const prog = (authority: string | null): Accounts => ({ [PROGRAM]: [LOADER, programAccount(PD), true], [PD]: [LOADER, programDataAccount(authority)] });

async function check(accounts: Accounts, txs: Record<string, Record<string, unknown>> = {}, sigsBy: Record<string, string[]> = {}, waitFloor = 0) {
  const out: string[] = [];
  const rpc = fakeRpc({
    getAccountInfo: ([a]) => {
      const acc = accounts[a as string];
      return acc ? { context: { slot: 1 }, value: { ...accountInfo(acc[0], acc[1]).value, executable: acc[2] === true } } : { context: { slot: 1 }, value: null };
    },
    getSignaturesForAddress: ([a]) => (sigsBy[a as string] ?? []).map((s) => ({ signature: s, err: null })),
    getTransaction: ([s]) => txs[s as string] ?? null,
  });
  const code = await checkPrograms([PROGRAM], { rpc, say: (l) => out.push(l), failOnWeak: true, waitFloor });
  return { code, out, control: out.find((l) => l.startsWith('CONTROL ')) ?? '' };
}

const gov = offKey('wait-team-governance');
/** A program held by a DAO with a wait of `own` seconds, on `program`, whose own accounts are `held`. */
const team = (program: string, held: Accounts, own = 86400, waitFloor = 0) => check({ ...prog(gov), ...held, [gov]: [program, Buffer.from(governanceAccount(own, 259200))] }, {}, {}, waitFloor);

describe('the wait of a DAO is the shorter of its own and that of the DAO behind its governance program', () => {
  it.each([COPY_A, COPY_B, COPY_C, GOV])('the real account behind %s reads, with no wait after its vote', (p) => {
    expect(parseGovernanceTimes(real(p))).toMatchObject({ holdUpSeconds: 0 });
  });
  it.each([COPY_A, COPY_B, COPY_C, GOV])('a DAO with a day of wait on %s: the shorter wait counts, and the reason says why', async (p) => {
    const by = controllerOf(p);
    const r = await team(p, { ...governanceProgram(p), [by.governance]: [by.program, real(p)] });
    expect(r.control).toMatch(/grade=dao_pda keys-to-take=none window=0s unproven=no/);
    expect(r.control).toContain('A DAO vote controls it, then a wait of 1 day. But another DAO can change the governance program it runs on, with no wait after its own vote.');
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PATH role=governance address=${gov} kind=dao_pda keys-to-take=none window=86400s grade=dao_pda unproven=no voting=259200s`);
    expect(r.out).toContain(`PATH role=governance-program address=${p} kind=dao_pda keys-to-take=none window=0s grade=dao_pda unproven=no`);
  });
  it('a program DAO with a shorter wait: that wait is printed and judged against the floor', async () => {
    const r = await team(COPY_A, governanceProgram(COPY_A, undefined, 3600));
    expect(r.control).toMatch(/window=3600s/);
    expect(r.control).toContain('after its own vote and a shorter wait of 1 hour. Who can vote');
    expect(r.code).toBe(0);
    expect((await team(COPY_A, governanceProgram(COPY_A, undefined, 3600), 86400, 7200)).code).toBe(1);
  });
  it('a program DAO with a longer or an equal wait changes nothing', async () => {
    for (const w of [86400, 604800]) {
      const r = await team(COPY_A, governanceProgram(COPY_A, undefined, w));
      expect(r.control).toMatch(/window=86400s/);
      expect(r.control).not.toContain('another DAO');
      expect(r.code).toBe(0);
    }
  });
  it('the account behind the pin is gone, cut, or owned by another program: the wait did not read, weak', async () => {
    const pin = GOVERNANCE_AUTHORITIES.get(COPY_A)!;
    const { [pin]: _gone, ...without } = governanceProgram(COPY_A);
    for (const held of [without, { ...without, [pin]: [COPY_A, real(COPY_A).subarray(0, 40)] }, { ...without, [pin]: [key('attacker-governance'), Buffer.from(governanceAccount(604800, 1))] }] as Accounts[]) {
      const r = await team(COPY_A, held);
      expect(r.control).toMatch(/grade=dao_pda keys-to-take=none window=none/);
      expect(r.control).toContain('the wait after that vote did not read');
      expect(r.code).toBe(1);
    }
  });
  it('a fourth copy of the program: its real account reads one day, so a DAO there with three days prints one', async () => {
    const by = controllerOf(COPY_D);
    expect(parseGovernanceTimes(Buffer.from(COPY_D_GOVERNANCE, 'base64'))).toEqual({ holdUpSeconds: 86400, votingSeconds: 345600 });
    const r = await team(COPY_D, { ...governanceProgram(COPY_D), [by.governance]: [by.program, Buffer.from(COPY_D_GOVERNANCE, 'base64')] }, 259200);
    expect(r.control).toMatch(/grade=dao_pda keys-to-take=none window=86400s/);
    expect(r.code).toBe(0);
  });
  it.each([1, 14, 16, 17])('the account behind the pin is another kind of account of the same program (type %i): no wait is read from it', async (type) => {
    const other = Buffer.from(governanceAccount(604800, 259200));
    other[0] = type;
    const r = await team(COPY_A, { ...governanceProgram(COPY_A), [GOVERNANCE_AUTHORITIES.get(COPY_A)!]: [COPY_A, other] });
    expect(r.control).toMatch(/window=none/);
    expect(r.code).toBe(1);
  });
  it('GovER5 or the copy behind it does not read: not proven, and the wait of the DAO itself is never printed', async () => {
    const all = governanceProgram(GOV) as Accounts;
    const datas = Object.keys(all).filter((a) => all[a]![0] === LOADER);
    expect(datas).toHaveLength(2);
    for (const gone of datas) {
      const { [gone]: _gone, ...rest } = all;
      expect((await team(GOV, rest)).control).toMatch(/grade=pda_other/);
    }
  });
  it('nobody can upgrade the governance program: the DAO keeps its own wait, and no such row is printed', async () => {
    const r = await team(COPY_A, governanceProgram(COPY_A, null));
    expect(r.control).toMatch(/window=86400s/);
    expect(r.out.join('\n')).not.toContain('role=governance-program');
  });
  it('one key took over the copy that the DAO behind GovER5 runs on: not a DAO any more', async () => {
    const by = controllerOf(GOV);
    const swapped = { ...governanceProgram(GOV) } as Accounts;
    const [data] = Object.entries(governanceProgram(GOV)).find(([a]) => !Object.keys({ ...governanceProgram(COPY_A), [by.governance]: 0 }).includes(a))!;
    swapped[data] = [LOADER, programDataAccount(key('one-key'))];
    expect((await team(GOV, swapped)).control).toMatch(/grade=pda_other/);
  });
  it('as the config authority of a Squads multisig, the shorter wait is judged too', async () => {
    const ms = offKey('wait-ms');
    const members = memberKeys('controller', 6).map((m): [string, number] => [m, 7]);
    const at = (held: Accounts) => check({ ...prog(ms), ...held, [ms]: [SQUADS_V4, squadsV4Multisig({ threshold: 4, timeLock: 86400, configAuthority: gov, members })], [gov]: [COPY_A, Buffer.from(governanceAccount(86400, 259200))] });
    expect((await at(governanceProgram(COPY_A))).code).toBe(0);
    expect((await at(governanceProgram(COPY_A, undefined, 0))).code).toBe(1);
  });
  it('through a native treasury on the default program, as most DAOs are', async () => {
    const governance = key('wait-governance');
    const treasury = nativeTreasury(governance, GOV);
    const by = controllerOf(GOV);
    const t = sig('wait-dao');
    const r = await check({ ...prog(treasury), ...governanceProgram(GOV), [by.governance]: [by.program, real(GOV)], [treasury]: [ZERO, Buffer.alloc(0)], [governance]: [GOV, governanceAccount(86400, 259200)] }, { [t]: txJson({ instructions: [{ program: GOV, accounts: [governance, treasury], data: Buffer.alloc(1) }] }) }, { [treasury]: [t] });
    expect(r.control).toMatch(/grade=dao_pda keys-to-take=none window=0s/);
    expect(r.code).toBe(1);
  });
});

describe('the list of governance programs', () => {
  it('each named controller signs as the pinned authority, by derivation', () => {
    expect([...GOVERNANCE_CONTROLLERS.keys()].map((p) => p.slice(0, 5))).toEqual(['GovER', 'dgov7', 'jtogv']);
    for (const [p, by] of GOVERNANCE_CONTROLLERS) expect(isNativeTreasuryOf(GOVERNANCE_AUTHORITIES.get(p)!, by.governance, by.program), p).toBe(true);
  });
  it('leaves out a program whose DAO has a single council token and no community tokens', () => {
    expect(GOVERNANCE_PROGRAMS.filter((p) => p.startsWith('G41fmJzd'))).toEqual([]);
  });
  it('the plain DAO reasons are unchanged when its own wait is the one that counts', () => {
    expect(reasonOf('dao_pda', null, 86400, false)).toBe('A DAO vote controls it, then a wait of 1 day before the change runs. Who can vote and how many votes it needs were not read.');
  });
});
