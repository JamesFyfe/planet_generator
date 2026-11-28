import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Chunk tests build a planet, which fills the 512 tectonic cubemap.
    testTimeout: 120_000,
  },
});
