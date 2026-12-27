#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8176 — the PREPARED-PATH CLOSURE gate.
//
// WHY THIS GATE EXISTS. The Prepared whole-program compile runs in the test262 worker, in the browser and in the
// warm CLI process. What its driver imports is loaded there each time, so the JavaScript host, the interpreter, the
// CLI and the code around the driver stay out of its closure.
//
// WHAT IS MEASURED. The value-import graph of `src/` (`buildGraph` of check-import-cycles.mjs, so both gates
// agree on what an edge is: static and dynamic imports and re-exports count, type-only references do not, because
// they are erased and load nothing). The closure is everything reachable from the path's entry modules (ROOTS).
//
// GATE SEMANTICS. Not a ratchet: the closure holds no module that FORBIDDEN matches, and one that enters it FAILS.
// There is no grant. A module both sides need moves below both (`src/shared/`, `src/ir/`), as #8176 did.
//
// Usage:
//   node scripts/check-prepared-closure.mjs            # gate
//   node scripts/check-prepared-closure.mjs --verbose  # also list the closure per directory
//   node scripts/check-prepared-closure.mjs --src <dir> [--root <file>]...   # alternate tree (tests)

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "./check-import-cycles.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The Prepared path's entry modules: the driver transaction and its public presentation. The presentation imports
 * the driver today; both are named so the gate does not depend on that.
 */
const ROOTS = ["compiler/ir-program-driver.ts", "compiler/ir-program-presentation.ts"];

const FORBIDDEN =
  /^((experimental|interp|ir-option|isolate|link|native|run|test262)\/|(index|compiler|runtime|cli)\.ts$|cli-)/;

function values(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === name) out.push(argv[i + 1]);
  return out;
}

/** Every module reachable from `roots` over value imports, with the importer that first reached it. */
export function preparedClosure(adj, roots) {
  const reachedFrom = new Map(roots.map((root) => [root, undefined]));
  const queue = [...roots];
  while (queue.length > 0) {
    const from = queue.shift();
    for (const to of adj.get(from) ?? []) {
      if (reachedFrom.has(to)) continue;
      reachedFrom.set(to, from);
      queue.push(to);
    }
  }
  return reachedFrom;
}

/** The shortest import chain from a root to `file`, root first. */
function chain(reachedFrom, file) {
  const out = [];
  for (let at = file; at !== undefined; at = reachedFrom.get(at)) out.unshift(at);
  return out;
}

/** Every import of a module in `violations` by a closure module outside it: the edges a fix has to cut. */
function entryImports(adj, reachedFrom, violations) {
  const inside = new Set(violations);
  return [...reachedFrom.keys()]
    .filter((importer) => !inside.has(importer))
    .sort()
    .flatMap((importer) => (adj.get(importer) ?? []).filter((to) => inside.has(to)).map((to) => [importer, to]));
}

function main() {
  const argv = process.argv.slice(2);
  const srcDir = resolve(REPO_ROOT, values(argv, "--src")[0] ?? "src");
  const roots = values(argv, "--root").length > 0 ? values(argv, "--root") : ROOTS;
  const { adj } = buildGraph(srcDir);

  const missing = roots.filter((root) => !adj.has(root));
  if (missing.length > 0) {
    console.error(`prepared-closure gate: FAILED — entry module(s) not found under ${srcDir}: ${missing.join(", ")}`);
    process.exit(2);
  }

  const reachedFrom = preparedClosure(adj, roots);
  const violations = [...reachedFrom.keys()].filter((file) => FORBIDDEN.test(file)).sort();

  if (argv.includes("--verbose")) {
    const perDirectory = new Map();
    for (const file of reachedFrom.keys()) {
      const directory = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "(root)";
      perDirectory.set(directory, (perDirectory.get(directory) ?? 0) + 1);
    }
    for (const [directory, count] of [...perDirectory].sort())
      console.log(`  ${String(count).padStart(5)}  ${directory}`);
  }

  if (violations.length === 0) {
    console.log(`prepared-closure gate: OK — ${reachedFrom.size} modules, none that its users own.`);
    return;
  }
  // What a violation imports in turn is a consequence, not a cause: report the imports that enter the set.
  const entries = entryImports(adj, reachedFrom, violations);
  console.error(
    `prepared-closure gate: FAILED — the Prepared path loads ${violations.length} module(s) from above it ` +
      `through ${entries.length} import(s):`,
  );
  for (const [importer, to] of entries) console.error(`  ${[...chain(reachedFrom, importer), to].join("\n    -> ")}`);
  console.error(
    "Move what the path needs below both sides (src/shared/, src/ir/). " +
      "See the header of scripts/check-prepared-closure.mjs.",
  );
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
