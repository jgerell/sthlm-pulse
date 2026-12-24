import { defineConfig } from "vite";

export default defineConfig({
  // The one .env; only names that start with VITE_ reach the site.
  envDir: "../..",
  build: {
    // Mapbox and deck.gl are most of the bundle, and the map needs both at once.
    chunkSizeWarningLimit: 2000,
  },
  // Its worker is a file of its own, which Vite's bundling of dependencies loses.
  optimizeDeps: { exclude: ["mapbox-gl/esm", "mapbox-gl/dist/esm/hd.shared.js"] },
  worker: {
    format: "es",
    // The tile providers are modules that Mapbox's workers import, but Vite drops what a worker exports.
    plugins: () => [{ name: "keep-exports", options: (options) => ({ ...options, preserveEntrySignatures: "strict" }) }],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:4280",
    },
  },
});
