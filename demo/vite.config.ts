import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("./client", import.meta.url)),
  plugins: [
    cloudflare({
      persistState: {
        path: fileURLToPath(new URL("../.wrangler/state", import.meta.url)),
      },
      configPath: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
    }),
  ],
  esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: {
    outDir: fileURLToPath(new URL("../dist", import.meta.url)),
    emptyOutDir: true,
  },
});
