// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// `check proposals` says which waiting proposals leave a weak council together. Here a second, slower way of working that
// out tries every order of every choice of them, on made-up councils, and both must agree.
import { describe, expect, it } from 'vitest';
import type { SquadsAction } from '../src/decode';
import { judgeTogether, settingsChanges } from '../src/squads/judge';
import type { Council } from '../src/squads/state';

let seed = 20261227;
/** mulberry32: the same made-up councils on every run. */
const random = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const upTo = (n: number): number => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[upTo(list.length)]!;
const KEYS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

const action = (v3: boolean): SquadsAction => {
  const all: readonly (() => SquadsAction)[] = [
    () => ({ what: 'AddMember', member: pick(KEYS), permissions: v3 ? 7 : pick([7, 7, 2, 1, 5]) }),
    () => ({ what: 'RemoveMember', member: pick(KEYS) }),
    () => ({ what: 'ChangeThreshold', threshold: 1 + upTo(5) }),
    () => ({ what: 'RemoveSpendingLimit', spendingLimit: 'x' }),
    () => ({ what: 'SetTimeLock', timeLock: pick([0, 60, 3600, 86400]) }),
  ];
  return pick(v3 ? all.slice(0, 4) : all)();
};
const touches = (a: SquadsAction): boolean => a.what !== 'RemoveSpendingLimit';

/** One change, as the two Squads programs make it. */
function step(c: Council, a: SquadsAction): Council {
  const voters = new Set(c.voters);
  if (a.what === 'AddMember' && (a.permissions & 2) !== 0) voters.add(a.member);
  if (a.what === 'RemoveMember') voters.delete(a.member);
  const asked = a.what === 'ChangeThreshold' ? a.threshold : c.threshold;
  const threshold = c.squads === 'v3' ? Math.min(asked, Math.max(1, voters.size)) : asked;
  return { ...c, voters: [...voters], threshold, timeLock: a.what === 'SetTimeLock' ? a.timeLock : c.timeLock };
}
const weak = (c: Council, floor: number): boolean => (c.timeLock === 0 || c.timeLock < floor) && (c.threshold === 1 || c.threshold * 2 < c.voters.length);
/** The voters who are not voters today can approve without the others. */
const taken = (c: Council, now: Council): boolean => c.voters.filter((v) => !now.voters.includes(v)).length >= c.threshold;
const orders = (list: readonly number[]): number[][] => (list.length < 2 ? [[...list]] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

describe('waiting proposals, against every order tried one by one', () => {
  it('3,000 made-up councils', () => {
    let marked = 0;
    let clean = 0;
    for (let n = 0; n < 3000; n += 1) {
      const v3 = random() < 0.4;
      const size = 1 + upTo(6);
      const now: Council = { squads: v3 ? 'v3' : 'v4', threshold: 1 + upTo(size), timeLock: v3 ? 0 : pick([0, 60, 3600, 86400]), voters: KEYS.slice(0, size), members: size };
      const floor = pick([0, 3600]);
      const items = Array.from({ length: 1 + upTo(4) }, () => {
        const actions = Array.from({ length: upTo(4) }, () => action(v3));
        return { isConfig: !v3 && random() < 0.4, actions, changes: settingsChanges(actions, now, floor) };
      });
      const got = judgeTogether(items, now, floor);
      items.forEach((it, i) => {
        if (!it.actions.some(touches)) return;
        // A v4 config proposal runs only before anything else has changed the settings, so at most one runs, and first.
        const others = items.map((_, j) => j).filter((j) => j !== i && !items[j]!.isConfig);
        const firsts = it.isConfig ? [[i]] : [[], ...items.map((_, j) => j).filter((j) => j !== i && items[j]!.isConfig).map((j) => [j])];
        let want = false;
        for (let mask = 0; mask < 1 << others.length && !want; mask += 1) {
          const chosen = others.filter((_, k) => ((mask >> k) & 1) === 1);
          for (const order of orders(it.isConfig ? chosen : [...chosen, i])) for (const first of firsts) {
            const end = [...first, ...order].flatMap((j) => items[j]!.actions).reduce(step, now);
            want ||= weak(end, floor) || taken(end, now);
          }
        }
        const has = got[i]!.some((c) => 'leaves-threshold' in c.detail);
        expect(has, JSON.stringify({ now, floor, items, i })).toBe(want);
        if (want) marked += 1;
        else clean += 1;
      });
    }
    expect(Math.min(marked, clean)).toBeGreaterThan(1000);
  });
});
