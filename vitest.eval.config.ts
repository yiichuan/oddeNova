// vitest.eval.config.ts — the real-prompt eval (scripts/eval/real). Separate
// from the unit-test config so `npm test` never calls a model. Built by hand
// rather than with mergeConfig, which would concatenate the include lists.
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['scripts/eval/real/**/*.eval.ts'],
    testTimeout: 6 * 60 * 60_000,
    hookTimeout: 120_000,
  },
});
