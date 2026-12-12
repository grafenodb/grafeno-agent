import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * The web interface (phase E3), built into dist/ui and served by
 * `grafeno-agent web`. Files only, no inline script or style: the server's
 * Content-Security-Policy allows nothing else.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/",
  build: {
    outDir: fileURLToPath(new URL("../dist/ui", import.meta.url)),
    emptyOutDir: true,
    // Never inlined as data: URLs, which the policy would refuse for scripts.
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
