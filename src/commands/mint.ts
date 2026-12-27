// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { PROGRAMS } from '../decode';
import { type ControlPath, ZERO_KEY, classifyAuthorityAddress, gradeOf } from '../keySafety';
import { type MintRole, ROLE_WORDS, fewestKeys, isTokenMultisigFor, parseMint, parseTokenMultisig } from '../mint';
import { type Rpc, accountBytes } from '../rpc';
import { durationWords, readAccount, readControl } from './program';

/**
 * `check mint <address>`: every key a token's mint names, what it can do, and who controls it, followed on the chain the same
 * way `check program` follows an upgrade authority. SPL Token and Token-2022.
 *
 * Every named key is checked, however many there are. A key that did not read is said and makes the exit code 2. A mint with
 * an extension this tool does not know says so, because that extension can hold one more key.
 *
 * Lines: MINT, KEY (one for each power), then CHECK.
 */

/** Who controls one named address, and what kind of holder that is. `words` replaces the plain sentence of the grade. */
interface Holder {
  readonly path: ControlPath;
  readonly via: 'key' | 'squads' | 'token-multisig' | 'dao' | 'program' | 'unknown';
  readonly words?: string;
}

const isPlainKey = (a: string): boolean => classifyAuthorityAddress(a).kind === 'one_key';

async function holderOf(rpc: Rpc, address: string, role: MintRole, mintProgram: string): Promise<Holder> {
  const plain = classifyAuthorityAddress(address);
  const acct = await readAccount(rpc, address);
  // A key needs no account of its own to sign.
  if (acct === null && plain.kind === 'one_key') return { path: plain, via: 'key' };
  // A token multisig works for the powers the token program itself checks; metadata, group and hook programs check a plain signature.
  if (acct !== null && !['metadata', 'group', 'transfer-hook-program'].includes(role) && isTokenMultisigFor(mintProgram, acct.owner, acct.bytes)) {
    const ms = parseTokenMultisig(acct.owner, acct.bytes);
    if (ms === null) return { path: { kind: 'unknown' }, via: 'token-multisig', words: 'The token program reads this address as a token multisig, and it is not set up, so this check cannot tell who can use the power.' };
    const real = [...new Set(ms.signers.filter((s) => s !== ZERO_KEY))];
    const keys = fewestKeys(ms, isPlainKey);
    if (keys === null) return { path: { kind: 'unknown' }, via: 'token-multisig', words: `A ${ms.m} of ${ms.signers.length} token multisig. Programs hold too many of its places to say how many keys can act.` };
    const voters = real.filter(isPlainKey).length;
    return { path: { kind: 'multisig', threshold: keys, voters, timeLockSeconds: 0, configAuthority: null, programVoters: keys > 1 ? real.length - voters : 0 }, via: 'token-multisig' };
  }
  // Any other address with a private key signs for itself, whatever is stored there: a signature is checked against the address
  // alone. A wallet that handed its own account to another program still holds the power.
  if (acct !== null && !acct.executable && plain.kind === 'one_key' && role !== 'transfer-hook-program') return { path: plain, via: 'key' };
  const r = await readControl(rpc, address);
  if (r === null) return { path: { kind: 'unknown' }, via: 'unknown', words: 'Nothing is stored at this address and it has no private key, so this check cannot tell who controls it.' };
  if (role === 'transfer-hook-program') {
    if (r.inputKind === 'program') return { path: r.root, via: 'program' };
    return { path: { kind: 'unknown' }, via: 'unknown', words: 'This address holds no program, so this check cannot tell what runs on a transfer.' };
  }
  // The address of a program or of a multisig account is not the vault that signs for it, so its control says nothing here.
  if (r.inputKind === 'program' || r.inputKind === 'multisig') return { path: { kind: 'unknown' }, via: 'unknown', words: `This is the address of a ${r.inputKind} itself, not of an account it signs with, so this check cannot tell who can use the power.` };
  const via = r.root.kind === 'multisig' ? 'squads' : r.root.kind === 'dao_pda' ? 'dao' : r.root.kind === 'one_key' ? 'key' : 'unknown';
  return { path: r.root, via };
}

/** Who controls the key, in one plain sentence. */
export function holderWords(h: Holder): string {
  if (h.words !== undefined) return h.words;
  const g = gradeOf(h.path);
  const wait = g.windowSeconds !== null && g.windowSeconds > 0 ? `after a wait of ${durationWords(g.windowSeconds)}` : 'with no waiting time';
  const base = ((): string => {
    switch (g.grade) {
      case 'immutable':
        return 'Nobody can change this program.';
      case 'one_key':
      case 'one_key_no_window':
        return `One key controls it, ${wait}.`;
      case 'few_keys_no_window':
      case 'few_keys_with_window':
      case 'council_no_window':
      case 'council_with_window':
        return `${g.keysToTake} keys together control it, ${wait}.`;
      case 'dao_pda':
        return `A DAO vote controls it, ${wait}. Who can vote was not read.`;
      case 'pda_other':
        return 'Another program controls it, and this check could not prove which one.';
      default:
        return 'This check could not tell who controls it.';
    }
  })();
  return g.unproven ? `${base} Part of that could not be proven, so it may take fewer keys.` : base;
}

/** Exit code 0 when every mint and every key it names was checked, 2 when one was not. */
export async function checkMints(mints: readonly string[], io: { rpc: Rpc; say: (l: string) => void }): Promise<0 | 2> {
  let unread = 0;
  for (const mint of mints) {
    let notRead = 0;
    try {
      const acct = await accountBytes(io.rpc, mint);
      const m = acct === null ? null : parseMint(acct.owner, acct.bytes);
      if (acct === null || m === null) {
        unread += 1;
        io.say(`NOT-CHECKED ${mint} ${acct === null ? 'no account' : 'not a Solana token mint this tool can read'}`);
        continue;
      }
      const none = m.authorities.length === 0 && !m.unknownExtensions ? ' says="No key can make more of this token, freeze it or change its rules."' : !m.authorities.some((a) => a.role === 'mint') ? ' says="No one can make more of this token."' : '';
      io.say(`MINT ${mint} program=${m.program} decimals=${m.decimals} supply=${m.supply} powers=${m.authorities.length} extensions=${m.extensions.join(',') || 'none'} all-extensions-known=${m.unknownExtensions ? 'no' : 'yes'}${none}`);
      if (m.unknownExtensions) io.say(`NOTE ${mint} This token uses a setting this tool does not know, so there may be more keys than are listed here.`);
      const mintProgram = m.program === 'token' ? PROGRAMS.splToken : PROGRAMS.token2022;
      const seen = new Map<string, Promise<Holder>>();
      for (const { role, address } of m.authorities) {
        // The two groups of roles read an address differently (see holderOf), so each asks once.
        const kind = role === 'transfer-hook-program' ? role : role === 'metadata' || role === 'group' ? 'metadata' : 'mint';
        const id = `${kind} ${address}`;
        try {
          if (!seen.has(id)) seen.set(id, holderOf(io.rpc, address, role, mintProgram));
          const h = await seen.get(id)!;
          const g = gradeOf(h.path);
          // A holder nobody could name is a key that was not checked. A program that could not be named is one as well.
          if (h.path.kind === 'unknown' || g.grade === 'pda_other') notRead += 1;
          io.say(`KEY power=${role} address=${address} via=${h.via} grade=${g.grade} keys-to-take=${g.keysToTake ?? 'none'} window=${g.windowSeconds === null ? 'none' : `${g.windowSeconds}s`} unproven=${g.unproven || g.grade === 'pda_other' || h.path.kind === 'unknown' ? 'yes' : 'no'} says=${JSON.stringify(`${ROLE_WORDS[role]}. ${holderWords(h)}`)}`);
        } catch (e) {
          notRead += 1;
          io.say(`KEY power=${role} address=${address} NOT-READ (${e instanceof Error ? e.message : String(e)}) says=${JSON.stringify(`${ROLE_WORDS[role]}.`)}`);
        }
      }
      if (m.unknownExtensions) notRead += 1;
    } catch (e) {
      notRead += 1;
      io.say(`NOT-CHECKED ${mint} ${e instanceof Error ? e.message : String(e)}`);
    }
    if (notRead > 0) unread += 1;
  }
  io.say(`CHECK mint: ${mints.length} asked, ${mints.length - unread} checked, ${unread} not checked in full`);
  return unread > 0 ? 2 : 0;
}
