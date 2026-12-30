// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NPM_COMPAT_CATALOG } from "../../tests/dogfood/npm-compat-catalog.mjs";
import { packageEntryCompileOptions, packageEntryLimits } from "../../tests/dogfood/package-entry-harness.mjs";

// (#10048) Both inputs ran out of wall time or stack on these graphs. ESLint
// also needs several minutes once the driver sees the installed package.
const largeGraphs = new Set([
  // Both workers reached 120 s in Prepared code generation for each package (#10282).
  "esbuild",
  "ws",
  "eslint",
  "jest",
  "jsdom",
  "linkedom", // The worker needs 122 s for Prepared codegen alone, before wasm-opt (#10244).
  "lodash",
  "readable-stream", // Both drivers still in Prepared codegen at 120 s (#10278).
  "stylelint",
  "source-map", // Including the private fs graph reached 119.45 s before timing (#10279).
  "tailwindcss",
  "three",
  "typescript",
  "webpack",
  "zod", // Both drivers still in Prepared codegen at 120 s (#10278).
]);

/** One child covers the Prepared compile, wasm-opt and the timed operation. */
export function packagePerfLimits(name) {
  // The mime-db driver overflows the default stack lowering the JSON object, well inside the short budget (#10278).
  if (name === "mime-db") return { timeoutMs: 120_000, nodeArgs: ["--stack-size=4000"] };
  // Linking the private Node filesystem can exhaust the short worker before optimization (#10292, #10314).
  if (!largeGraphs.has(name) && packageEntryCompileOptions(name).privateFs !== true)
    return { timeoutMs: 120_000, nodeArgs: [] };
  return packageEntryLimits(NPM_COMPAT_CATALOG.find((item) => item.name === name));
}
