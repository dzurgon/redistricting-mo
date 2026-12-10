import { defineConfig } from "vite";
import { textEditor } from "./devtools/textEditorPlugin";

// Served from https://pustl.com/redistricting-mo/ — every asset and data URL
// must resolve under this prefix (root-level /data belongs to another project).
export default defineConfig({
  base: "/redistricting-mo/",
  build: { outDir: "dist", assetsInlineLimit: 0 },
  // Dev-only: "Edit text" button that saves prose edits back to index.html.
  plugins: [textEditor()],
});
