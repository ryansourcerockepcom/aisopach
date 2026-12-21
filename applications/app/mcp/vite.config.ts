// Bundles the PayZone MCP server into one file people download: public/downloads/payzone-mcp.mjs.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    ssr: "mcp/payzone-mcp.ts",
    outDir: "public/downloads",
    emptyOutDir: false,
    minify: false,
    target: "node24",
    rollupOptions: { output: { entryFileNames: "payzone-mcp.mjs", format: "es" } },
  },
  ssr: { target: "node", noExternal: true },
});
