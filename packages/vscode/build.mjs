// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Bundles the extension and the language server, TypeScript included, so that neither needs an installation.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const common = { bundle: true, platform: "node", target: "node18", minify: true, keepNames: true, logLevel: "info" };

await Promise.all([
  build({
    ...common,
    entryPoints: [at("src/extension.ts")],
    outfile: at("dist/extension.cjs"),
    format: "cjs",
    external: ["vscode"],
  }),
  build({
    ...common,
    entryPoints: [at("src/server.ts")],
    outfile: at("dist/server.mjs"),
    format: "esm",
    external: ["binaryen", "typescript7", "typescript7/*"],
    // TypeScript is CommonJS and asks for these at run time.
    banner: {
      js: [
        'import { createRequire as js2CreateRequire } from "node:module";',
        'import { fileURLToPath as js2FileURLToPath } from "node:url";',
        "const require = js2CreateRequire(import.meta.url);",
        'const __filename = js2FileURLToPath(import.meta.url), __dirname = js2FileURLToPath(new URL(".", import.meta.url));',
      ].join("\n"),
    },
  }),
]);
copyFileSync(at("../../LICENSE"), at("LICENSE"));
