import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      miniflare: {
        bindings: {
          PRINTER_ADMIN_CODE: "test-only-code",
          PAIR_CODE_SECRET: "test-only-pair-secret-with-at-least-32-characters",
          ENVIRONMENT: "development",
          CF_ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
          CF_ACCESS_AUD: "test-access-audience",
          ADMIN_EMAILS: "admin@example.test",
        },
      },
      wrangler: { configPath: "./wrangler.toml" },
    }),
  ],
  test: {
    include: ["src/**/*.test.ts"],
    setupFiles: ["./src/worker/test-setup.ts"],
  },
});
