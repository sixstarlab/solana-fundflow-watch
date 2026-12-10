// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const schema = JSON.parse(readFileSync(path.join(__dirname, '..', 'schema', 'evidence-pack-v0.1.schema.json'), 'utf8')) as Record<string, unknown>;

function walk(v: unknown, visit: (o: Record<string, unknown>) => void): void {
  if (Array.isArray(v)) v.forEach((x) => walk(x, visit));
  else if (v && typeof v === 'object') {
    visit(v as Record<string, unknown>);
    Object.values(v).forEach((x) => walk(x, visit));
  }
}

describe('evidence pack schema v0.1', () => {
  it('every $ref points at a definition that exists', () => {
    const defs = schema.$defs as Record<string, unknown>;
    walk(schema, (o) => {
      if (typeof o.$ref === 'string') expect(Object.keys(defs)).toContain(o.$ref.replace('#/$defs/', ''));
    });
  });
  it('every required field is a declared property', () => {
    walk(schema, (o) => {
      if (Array.isArray(o.required)) for (const r of o.required) expect(Object.keys(o.properties as object)).toContain(r);
    });
  });
  it('has the six parts, the incident block, and calls the signature chain of custody', () => {
    expect(schema.required).toEqual(['pack', 'rpcSnapshots', 'transfers', 'manifest', 'custody', 'incident']);
    const p = schema.properties as Record<string, { properties: Record<string, { const?: string; enum?: string[] }> }>;
    expect(p.custody!.properties.meaning!.const).toBe('chain-of-custody');
    expect(p.custody!.properties.signatureAlgorithm!.const).toBe('ed25519');
    expect(Object.keys(p.incident!.properties)).toEqual(['filledBy', 'filledUtc', 'stillMoving', 'safeHarborStatus', 'warRoomContact', 'caseReference']);
  });
});
