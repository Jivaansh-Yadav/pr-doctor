import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const resolve = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@repo-doctor/core": resolve("./packages/core/src/index.ts"),
      "@repo-doctor/rules": resolve("./packages/rules/src/index.ts"),
      "@repo-doctor/github": resolve("./packages/github/src/index.ts"),
      "@repo-doctor/node": resolve("./packages/node/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: [
      "packages/**/test/**/*.test.{ts,tsx}",
      "apps/**/test/**/*.test.{ts,tsx}",
      "bench/**/*.test.ts",
    ],
    coverage: {
      provider: "v8",
      include: ["packages/core/src/**/*.ts", "packages/rules/src/**/*.ts"],
      exclude: ["**/*.d.ts"],
      reporter: ["text", "lcov"],
    },
  },
});
