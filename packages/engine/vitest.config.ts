import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // The tectonic cubemap is 512. The first sample in a worker builds it, and
    // that exceeds Vitest's 5s default on a GitHub runner.
    testTimeout: 120_000,
  },
});
