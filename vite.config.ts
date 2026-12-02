import { defineConfig } from "vite";

// Served from https://pustl.com/redistricting-mo/ — every asset and data URL
// must resolve under this prefix (root-level /data belongs to another project).
export default defineConfig({
  base: "/redistricting-mo/",
  build: { outDir: "dist", assetsInlineLimit: 0 },
});
