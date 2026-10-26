import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Every test file resets the same database, so files must not run in parallel.
    fileParallelism: false,
    testTimeout: 15_000,
  },
})
