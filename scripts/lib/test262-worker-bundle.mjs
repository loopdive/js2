// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The isolated compiler worker of the Test262 engine CLI, as the npm package ships it.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { isInSources } from "./workspace-packages.mjs";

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
    buildApi.onResolve({ filter: /^\.\/compiler-bundle\.mjs$/ }, () => ({
      path: "./test262-compiler.js",
      external: true,
    }));
  },
};

// (#9559) Small and without imports of their own, so that the test262 scripts load them as they stand.
const SHARED_CONTRACTS = "src/shared/contracts/";

/** The worker loads the compiler from the package's own test262-compiler.js, and never carries a copy of it. */
function assertNoBundledCompiler(inputs, outfile) {
  const leaked = inputs.filter((input) => isInSources(input) && !input.startsWith(SHARED_CONTRACTS));
  if (leaked.length > 0) {
    throw new Error(
      `${outfile} bundles ${leaked.length} compiler source module(s) (e.g. ${leaked.slice(0, 3).join(", ")}); ` +
        "import them from the packaged ./test262-compiler.js instead",
    );
  }
}

export async function bundleTest262Worker(outfile) {
  const { metafile } = await build({
    absWorkingDir: resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
    entryPoints: ["scripts/test262-worker.mjs"],
    outfile,
    ...PACKAGE_SCRIPT,
    plugins: [packageImports],
    metafile: true,
  });
  assertNoBundledCompiler(Object.keys(metafile.inputs), outfile);
}
