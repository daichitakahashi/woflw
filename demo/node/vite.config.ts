import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("../client", import.meta.url)),
  define: { "import.meta.env.VITE_DEMO_RUNTIME": JSON.stringify("node") },
  esbuild: { jsx: "automatic" },
  build: {
    outDir: fileURLToPath(new URL("../../.woflw/client", import.meta.url)),
    emptyOutDir: true,
  },
});
