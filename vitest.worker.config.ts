import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Worker tests run inside the Workers runtime with a local KV stand-in; nothing reaches Cloudflare.
export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: "2026-07-01",
        compatibilityFlags: ["nodejs_compat"],
        kvNamespaces: ["CHAPTERS_KV"],
      },
    }),
  ],
  test: { include: ["worker/test/**/*.test.ts"] },
});
