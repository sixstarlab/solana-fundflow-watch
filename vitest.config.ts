// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 SixStar Lab
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
  },
});
