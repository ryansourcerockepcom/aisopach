import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Output goes to dist/, which the phase 3 deploy uploads to the app bucket behind app.aisopach.com.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
});
