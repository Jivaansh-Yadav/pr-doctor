import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dashboard only ever calls /api/public/*. In development that is proxied to `wrangler dev`
// on 8787; in production the Worker serves the same routes.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    host: "0.0.0.0",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 3000,
    host: "0.0.0.0",
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
  },
});
