import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/start.ts", "src/lib/page-protocol-document.worker.ts", "src/lib/page-export.worker.ts"],
  outDir: "dist",
  format: ["esm"],
  dts: false,
  clean: true,
  sourcemap: false,
  exports: false,
});
