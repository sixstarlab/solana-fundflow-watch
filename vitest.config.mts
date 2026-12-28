// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    // A slow Windows machine took 18 s for a test that takes half a second elsewhere (28 December 2026).
    testTimeout: 60_000,
  },
});
