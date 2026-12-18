import react from "@vitejs/plugin-react";
import { defineConfig, searchForWorkspaceRoot } from "vite";

// Output goes to dist/, which the deploy uploads to the app bucket behind app.aisopach.com. The sign-in client is
// the shared Authentication module's own (services/lambdas/shared-auth/ui/src), so the dev server may read it too.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot("."),
        "../../services/lambdas/shared-auth/ui/src",
      ],
    },
  },
});
