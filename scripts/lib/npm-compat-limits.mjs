// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NPM_COMPAT_CATALOG } from "../../tests/dogfood/npm-compat-catalog.mjs";
import { packageEntryLimits } from "../../tests/dogfood/package-entry-harness.mjs";

// (#10048) Both inputs ran out of wall time or stack on these graphs. ESLint
// also needs several minutes once the driver sees the installed package.
// Packages with a limit of their own in the catalog need no line here.
const largeGraphs = new Set([
  // Both workers reached 120 s in Prepared code generation for each package (#10282).
  "esbuild",
  "eslint",
  "find-up", // The linked private Node library exceeds 1.5 GiB during Prepared codegen (#10292).
  "glob", // With Node's file modules the codegen alone needs over 120 s (#10693).
  "iconv-lite", // As postcss, the static driver ran out of its 120 s in codegen (#10693).
  "isexe", // With Node's file modules the codegen alone takes 150 to 200 s (#10753).
  "linkedom", // The worker needs 122 s for Prepared codegen alone, before wasm-opt (#10244).
  "lodash",
  "postcss",
  "prettier", // Without wasm-opt the compile took 340 s beside two others (#11085).
  "readable-stream", // Both drivers still in Prepared codegen at 120 s (#10278).
  "stylelint",
  "source-map", // Including the private fs graph reached 119.45 s before timing (#10279).
  "tailwindcss",
  "three",
  "which",
  "zod", // Both drivers still in Prepared codegen at 120 s (#10278).
]);

const catalogEntry = (name) => NPM_COMPAT_CATALOG.find((item) => item.name === name);

/**
 * How the speed tests build a package. With `tightHeap`, one target alone takes most of a CI runner's memory (#10484).
 * `prefer` is as for its entry, whose optimizers do not finish on a very large graph (#11100).
 */
export function packageBuild(name) {
  const { tightHeap = false, prefer } = catalogEntry(name) ?? {};
  return { tightHeap, prefer };
}

/** One child covers the Prepared compile, wasm-opt and the timed operation. */
export function packagePerfLimits(name) {
  // The mime-db driver overflows the default stack lowering the JSON object, well inside the short budget (#10278).
  if (name === "mime-db") return { timeoutMs: 120_000, nodeArgs: ["--stack-size=4000"] };
  // With Node's https and all that it rests on, one driver took 11 minutes on four cores (#10778).
  if (name === "ws") return packageEntryLimits({ timeoutMs: 1_800_000 });
  const entry = catalogEntry(name);
  if (!entry?.timeoutMs && !largeGraphs.has(name)) return { timeoutMs: 120_000, nodeArgs: [] };
  return packageEntryLimits(entry);
}
