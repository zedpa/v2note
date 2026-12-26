import { defineConfig } from "vitest/config";
import path from "path";

const secretScanModules = new Set([
  path.resolve(__dirname, "scripts/check-secrets.mjs"),
  path.resolve(__dirname, "scripts/check-secrets.test.mjs"),
]);

export default defineConfig({
  plugins: [{
    name: "secret-scan-hashbang",
    enforce: "pre",
    transform(source, id) {
      if (secretScanModules.has(path.normalize(id.split("?")[0])) && source.startsWith("#!")) {
        // The module runner wraps the source, where a hashbang is no longer valid.
        return source.replace(/^#!/, "//");
      }
    },
  }],
  test: {
    globals: true,
    environment: "jsdom",
    include: ["features/**/*.test.{ts,tsx}", "shared/**/*.test.{ts,tsx}", "components/**/*.test.{ts,tsx}", "app/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    setupFiles: [],

    // 超时设置
    testTimeout: 10000,

    // 详细输出（CI 友好）
    reporters: ["verbose"],

    // 覆盖率配置
    coverage: {
      provider: "v8",
      reporter: ["text", "text-summary"],
      include: ["features/**/*.ts", "features/**/*.tsx", "shared/**/*.ts"],
      exclude: [
        "**/*.d.ts",
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/types.ts",
        "**/index.ts",
      ],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
