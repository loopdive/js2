#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3113: `src/ir` imports nothing of what sits above it. The front door, the
// compile drivers, the CLI and the JavaScript host consume the IR; an import the
// other way, also a type-only one, ties the IR to one of its users.
//
// Not a ratchet and without a grant: what both sides need moves below both
// (`src/shared`, `src/ir`). The edges between `src/ir` and `src/backend`,
// `src/frontend` and `src/checker` are counted by check-import-cycles.mjs.
//
// Usage: node scripts/check-ir-layering.mjs [--src <dir>]
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "./check-import-cycles.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ABOVE_IR =
  /^((compiler|experimental|interp|ir-option|isolate|link|native|run|test262)\/|(index|compiler|runtime|cli)\.ts$|cli-)/;

const argv = process.argv.slice(2);
const at = argv.indexOf("--src");
const { refs } = buildGraph(resolve(REPO_ROOT, at < 0 ? "src" : argv[at + 1]));

const violations = [];
let modules = 0;
for (const [from, fileRefs] of refs) {
  if (!from.startsWith("ir/")) continue;
  modules++;
  for (const { specifier, typeOnly } of fileRefs) {
    if (!specifier?.startsWith(".")) continue;
    const target = join(dirname(from), specifier).replaceAll("\\", "/").replace(/\.js$/, ".ts");
    if (ABOVE_IR.test(target)) violations.push(`src/${from} -> src/${target}${typeOnly ? " (type-only)" : ""}`);
  }
}

if (violations.length > 0) {
  console.error(
    `ir-layering gate: FAILED — src/ir imports ${violations.length} time(s) from a layer above it:\n` +
      violations.map((line) => `    ${line}`).join("\n") +
      "\nMove what both sides need below both (src/shared/, src/ir/).",
  );
  process.exit(1);
}
console.log(`ir-layering gate: OK — ${modules} modules under src/ir, none imports a layer above it.`);
