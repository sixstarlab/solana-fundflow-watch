// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
//
// The tests are offline. Any attempt to reach the network fails the test that made it.
import net from 'node:net';
import tls from 'node:tls';

const refuse = (what: string) => () => {
  throw new Error(`network use in a test: ${what}`);
};
globalThis.fetch = refuse('fetch') as unknown as typeof fetch;
(net as unknown as { connect: unknown }).connect = refuse('net.connect');
(net as unknown as { createConnection: unknown }).createConnection = refuse('net.createConnection');
(tls as unknown as { connect: unknown }).connect = refuse('tls.connect');
