#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3113 bars every dependency from IR to a higher layer. #10345 also
// prevents new direct dependencies on concrete backends. Compare individual
// file pairs so deleting one dependency cannot pay for a different one.
//
// Usage: node scripts/check-ir-layering.mjs [--src <dir> [--base-src <dir>]]
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { baseReferences, localImportPath, sourceReferences } from "./check-import-cycles.mjs";
import { resolveChangeBase } from "./lib/change-scope.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ABOVE_IR = /^((compiler|ir-option|isolate|link|native|run|test262)\/|(index|compiler|runtime|cli)\.ts$|cli-)/;

function layerEdges(refs) {
  const violations = [];
  const backend = new Map();
  for (const [file, imports] of refs) {
    const from = `ir/${file}`;
    for (const { specifier, typeOnly } of imports) {
      if (specifier === null) {
        violations.push(`src/${from} -> cannot determine the destination of a computed module reference`);
        continue;
      }
      const target = localImportPath(src, from, specifier)?.replace(/\.js$/, ".ts");
      if (target === undefined) continue;
      const pair = `src/${from} -> src/${target}`;
      if (ABOVE_IR.test(target)) violations.push(pair + (typeOnly ? " (type-only)" : ""));
      // One value use is enough to load a module, even with separate type imports.
      if (target === "backend" || target.startsWith("backend/"))
        backend.set(pair, (backend.get(pair) ?? true) && typeOnly);
    }
  }
  return { violations, backend };
}

const { values } = parseArgs({ options: { src: { type: "string" }, "base-src": { type: "string" } } });
const src = resolve(REPO_ROOT, values.src ?? "src");
const ir = resolve(src, "ir");
const refs = sourceReferences(ir);
if (!refs.size) throw new Error(`ir-layering gate: no TypeScript modules in ${ir}`);

function priorReferences() {
  // A standalone fixture without a comparison tree starts with zero allowed edges.
  if (values.src)
    return values["base-src"] ? sourceReferences(resolve(REPO_ROOT, values["base-src"], "ir")) : new Map();
  if (values["base-src"]) throw new Error("--base-src requires --src");
  const { base, how } = resolveChangeBase(REPO_ROOT);
  const previous = base && baseReferences(ir, REPO_ROOT, base, refs);
  if (!previous) throw new Error(`ir-layering gate: cannot compare backend imports against ${base ?? how}`);
  return previous;
}

const { violations, backend } = layerEdges(refs);
const before = layerEdges(priorReferences()).backend;
let types = 0;
for (const [pair, typeOnly] of backend) {
  if (typeOnly) types++;
  if (!before.has(pair) || (!typeOnly && before.get(pair))) violations.push(pair + (typeOnly ? " (type-only)" : ""));
}
if (violations.length) {
  console.error(
    `ir-layering gate: FAILED — ${violations.length} forbidden dependencies from src/ir:\n` +
      violations.map((line) => `    ${line}`).join("\n") +
      "\nMove shared definitions below both users (src/shared/ or src/ir/).",
  );
  process.exit(1);
}
console.log(
  `ir-layering gate: OK — ${refs.size} modules under src/ir, none imports a layer above it. ` +
    `Direct backend dependencies: ${backend.size - types} value, ${types} type-only. No new dependencies.`,
);
