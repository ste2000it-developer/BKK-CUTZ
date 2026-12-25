import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node",
    include: ["acceptance/flow.acceptance.ts"],
    testTimeout: 180000,
    hookTimeout: 30000,
    fileParallelism: false,
  }
});
