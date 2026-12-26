// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The isolated compiler worker of the Test262 engine CLI, as the npm package ships it.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { inlineRealmLibraries } from "./inline-realm-libraries.mjs";

/** How esbuild makes a script of the package from one of `scripts/`. */
export const PACKAGE_SCRIPT = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node25",
  packages: "external",
  legalComments: "none",
  logLevel: "info",
};

const packageImports = {
  name: "test262-worker-package-imports",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\/(?:compiler|runtime)-bundle\.mjs$/ }, (args) => {
      const path = args.path === "./compiler-bundle.mjs" ? "./index.js" : "./runtime.js";
      return { path, external: true };
    });
    // #6794 — scripts/test262-import-object.mjs reaches the linked-provider
    // runtime through a DYNAMIC `import("../src/linked-provider-runtime.js")`
    // for the in-process lanes. esbuild bundles a literal dynamic import, and
    // that file imports src/runtime.ts, which pulls in the whole compiler: a
    // second 20 MB copy inside dist/test262-worker.js. The worker never takes
    // that branch (it passes its own `linkedRuntime`), so point it at the
    // packaged runtime entry instead of bundling it.
    buildApi.onResolve({ filter: /^\.\.\/src\/linked-provider-runtime\.js$/ }, () => ({
      path: "./runtime.js",
      external: true,
    }));
  },
};

// (#9559) Small and without imports of their own, so that the test262 scripts load them as they stand.
const SHARED_CONTRACTS = "src/shared/contracts/";

/** The worker loads the compiler from the package's own index.js and runtime.js, and never carries a copy of it. */
function assertNoBundledCompiler(inputs, outfile) {
  const leaked = inputs.filter((input) => input.startsWith("src/") && !input.startsWith(SHARED_CONTRACTS));
  if (leaked.length > 0) {
    throw new Error(
      `${outfile} bundles ${leaked.length} compiler source module(s) (e.g. ${leaked.slice(0, 3).join(", ")}); ` +
        "import them from the packaged ./index.js or ./runtime.js instead",
    );
  }
}

export async function bundleTest262Worker(outfile) {
  const { metafile } = await build({
    absWorkingDir: resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
    entryPoints: ["scripts/test262-worker.mjs"],
    outfile,
    ...PACKAGE_SCRIPT,
    plugins: [packageImports, inlineRealmLibraries()],
    metafile: true,
  });
  assertNoBundledCompiler(Object.keys(metafile.inputs), outfile);
}
