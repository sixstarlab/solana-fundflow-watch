// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { createHash } from 'node:crypto';
import { base58Decode, base58Encode } from '../src/base58';
import type { Rpc } from '../src/rpc';

/** A made-up 32 byte address, the same for the same label. Never a real account. */
export const key = (label: string): string => base58Encode(createHash('sha256').update(`key:${label}`).digest());

/** A made-up 64 byte signature, the same for the same label. Never a real transaction. */
export const sig = (label: string): string =>
  base58Encode(Buffer.concat([createHash('sha256').update(`sig-a:${label}`).digest(), createHash('sha256').update(`sig-b:${label}`).digest()]));

export const disc = (name: string): Buffer => createHash('sha256').update(name).digest().subarray(0, 8);

export const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
export const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
export const u64 = (n: bigint | number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
export const i64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
export const str = (s: string): Buffer => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s, 'utf8')]);
export const keyBytes = (k: string): Buffer => {
  const b = base58Decode(k);
  if (!b || b.length !== 32) throw new Error(`not a key: ${k}`);
  return Buffer.from(b);
};

export interface Ix {
  readonly program: string;
  readonly accounts: readonly string[];
  readonly data: Uint8Array;
}

/** A `getTransaction` answer in the json encoding, built from instructions. `inner` holds inner instructions per top index. */
export function txJson(o: { slot?: number; blockTime?: number | null; err?: unknown; signer?: string; signers?: readonly string[]; instructions: readonly Ix[]; inner?: Readonly<Record<number, readonly Ix[]>>; meta?: Record<string, unknown> }): Record<string, unknown> {
  const signerList: readonly string[] = o.signers ?? [o.signer ?? key('fee-payer')];
  const keys: string[] = [...signerList];
  const at = (k: string): number => {
    let i = keys.indexOf(k);
    if (i < 0) {
      keys.push(k);
      i = keys.length - 1;
    }
    return i;
  };
  const enc = (ix: Ix) => ({ programIdIndex: at(ix.program), accounts: ix.accounts.map(at), data: base58Encode(ix.data) });
  const instructions = o.instructions.map(enc);
  const innerInstructions = Object.entries(o.inner ?? {}).map(([i, list]) => ({ index: Number(i), instructions: list.map(enc) }));
  return {
    slot: o.slot ?? 1000,
    blockTime: o.blockTime === undefined ? 1775059200 : o.blockTime,
    transaction: { message: { header: { numRequiredSignatures: signerList.length, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 }, accountKeys: keys, instructions }, signatures: ['x'] },
    meta: { err: o.err ?? null, innerInstructions, ...(o.meta ?? {}) },
  };
}

/** An RPC answered from a table of handlers. Any method without a handler throws, so a test sees every call it did not expect. */
export function fakeRpc(handlers: Record<string, (params: readonly unknown[]) => unknown>): Rpc & { calls: string[] } {
  const calls: string[] = [];
  const rpc = (async (method: string, params: readonly unknown[]) => {
    calls.push(method);
    const h = handlers[method];
    if (!h) throw new Error(`unexpected RPC method ${method}`);
    return h(params);
  }) as Rpc & { calls: string[] };
  rpc.calls = calls;
  return rpc;
}

/** An account answer as getAccountInfo gives it in base64. */
export const accountInfo = (owner: string, bytes: Uint8Array) => ({ context: { slot: 1 }, value: { owner, data: [Buffer.from(bytes).toString('base64'), 'base64'], lamports: 1, executable: false } });
