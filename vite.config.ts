// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// Never set ssr.external or resolve.external: the Worker has no runtime module resolution, so
// the build fails. Never add compression (compressPublicAssets, vite-plugin-compression):
// hosting already compresses at the edge.
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { ProxyOptions } from "vite";
import { loadEnv } from "vite";

// Express API origin used by the dev proxy. Set VITE_API_BASE_URL in .env to
// override; otherwise the local Express server port is assumed.
const apiTarget =
  loadEnv(process.env["NODE_ENV"] ?? "development", process.cwd(), "")["VITE_API_BASE_URL"] ||
  "http://localhost:4000";

/**
 * Dev-only proxy entry for an Express-owned API prefix. The Origin header is
 * stripped so the backend treats the call as same-origin (it explicitly allows
 * origin-less requests), which avoids needing the dev port in CORS_ORIGINS.
 */
function apiProxy(): ProxyOptions {
  return {
    target: apiTarget,
    changeOrigin: true,
    configure(proxy) {
      proxy.on("proxyReq", (proxyRequest) => {
        proxyRequest.removeHeader("origin");
        proxyRequest.removeHeader("referer");
      });
    },
  };
}

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  vite: {
    server: {
      // Only the Express-owned API prefixes are proxied to the Node backend.
      // TanStack's own /api/plans and /api/remove-background routes stay served
      // by the app, so they are deliberately left out of the proxy map.
      proxy: {
        "/api/auth": apiProxy(),
        "/api/credits": apiProxy(),
        "/api/processing": apiProxy(),
        "/api/ai": apiProxy(),
        "/api/health": apiProxy(),
      },
    },
  },
});
