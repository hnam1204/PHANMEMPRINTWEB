import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  "postgresql://test:test@127.0.0.1:5432/worker_test";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      miniflare: {
        bindings: {
          PAIR_CODE_SECRET: "test-only-pair-secret-with-at-least-32-characters",
          ENVIRONMENT: "development",
          D1_TEST_MODE: "true",
          CF_ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
          CF_ACCESS_AUD: "test-access-audience",
          ADMIN_EMAILS: "admin@example.test",
        },
      },
      wrangler: { configPath: "./wrangler.toml" },
    }),
  ],
  resolve: {
    alias: {
      pg: resolve(process.cwd(), "src/worker/pg-test-stub.ts"),
    },
  },
  test: {
    include: ["src/worker/**/*.test.ts", "src/shared/**/*.test.ts"],
    setupFiles: ["./src/worker/test-setup.ts"],
  },
});
