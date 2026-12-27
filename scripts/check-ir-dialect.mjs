#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3954 phase 2 — the core <-> JS-dialect boundary gate. The split of the IR's instructions into a language-neutral
// core and a JavaScript dialect (`src/ir/core/dialect/js.ts`) holds only as long as a gate enforces it.
//
//   R1  Only `src/ir/core/nodes.ts` imports the dialect, for its types: it assembles the `IrInstr` union. All of `src/`
//       is scanned (#4552). Core files may name dialect kinds, since verifiers and lowerers dispatch over the union.
//   R2  `nodes.ts` re-exports every name the dialect declares.
//
// Which instruction kinds belong in the dialect is the question of `scripts/check-ir-kind-neutrality.mjs` (#4551).
//
// `--src <dir>` checks another tree.

import { checkCanonicalIrDialect } from "./lib/check-canonical-ir-dialect.mjs";

const srcArg = process.argv.indexOf("--src");
const sourceRoot = srcArg === -1 ? "src" : process.argv[srcArg + 1];
const { failures, declarations } = checkCanonicalIrDialect(sourceRoot);
if (failures.length > 0) {
  console.error(`IR dialect gate: FAILED\n\n${failures.join("\n")}\n`);
  process.exit(1);
}
console.log(
  `IR dialect gate: OK — ${declarations} canonical dialect declarations; no other file under ${sourceRoot}/ imports the dialect.`,
);
