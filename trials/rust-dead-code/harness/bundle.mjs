// Bundles the capture with dropDeadCode wrapped; the compiler's sources stay as they are.
// usage: node bundle.mjs <out.mjs>
import { build } from "esbuild";
import fs from "node:fs";
const wrap = {
  name: "wrap-dead-code",
  setup(b) {
    b.onLoad({ filter: /src\/ir\/passes\/dead-code\.ts$/ }, ({ path }) => {
      const text = fs.readFileSync(path, "utf8");
      const name = "export function dropDeadCode(";
      if (!text.includes(name)) throw new Error("dead-code.ts has changed");
      return {
        loader: "ts",
        contents:
          text.replace(name, "function dropDeadCode0(") +
          `\nexport function dropDeadCode(packed: PackedFunction, registry?: AllocSiteRegistry): boolean {
  const hook = (globalThis as any).__DEAD_CODE;
  return hook ? hook(packed, registry, dropDeadCode0) : dropDeadCode0(packed, registry);
}\n`,
      };
    });
  },
};
await build({
  entryPoints: [new URL("./capture.mts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: process.argv[2],
  plugins: [wrap],
  external: ["typescript", "binaryen", "typescript7", "typescript7/*"],
  banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" },
});
