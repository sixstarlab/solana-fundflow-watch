// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { squadsMultisigConfig } from '../decode';
import { type Rpc, accountBytes } from '../rpc';
import { weakCouncilReasons } from '../rules';

/**
 * `check multisig <address...>`: each Squads v4 multisig's settings as they are NOW, judged by the weak council rule
 * (rules.ts `weakCouncilReasons`). Result: 0 when every multisig read and none is weak, 1 when one is weak, 2 when one
 * could not be read (a read failure is never reported as healthy).
 */
export async function checkMultisigs(addresses: readonly string[], io: { rpc: Rpc; say: (l: string) => void }): Promise<0 | 1 | 2> {
  let weak = 0;
  let unread = 0;
  for (const a of addresses) {
    try {
      const acct = await accountBytes(io.rpc, a);
      const c = acct ? squadsMultisigConfig(acct.owner, Uint8Array.from(acct.bytes)) : null;
      if (!c) {
        unread += 1;
        io.say(`MULTISIG ${a} NOT-READ (${acct ? `owner ${acct.owner}, not a Squads v4 multisig` : 'no account'})`);
        continue;
      }
      const reasons = weakCouncilReasons(c);
      if (reasons.length > 0) weak += 1;
      io.say(`MULTISIG ${a} threshold=${c.threshold} voters=${c.voters} members=${c.members} time-lock=${c.timeLock}s config-authority=${c.configAuthority ?? 'none'} weak=${reasons.length > 0 ? reasons.join(',') : 'no'}`);
    } catch (e) {
      unread += 1;
      io.say(`MULTISIG ${a} NOT-READ (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  io.say(`CHECK multisig: ${addresses.length} asked, ${addresses.length - unread} read, ${weak} weak, ${unread} not read`);
  return unread > 0 ? 2 : weak > 0 ? 1 : 0;
}
