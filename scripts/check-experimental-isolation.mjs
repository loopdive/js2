#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8180 — `src/experimental/` holds code no shipped entry point reaches (side backends kept on purpose). The folder's
// one rule: nothing else under `src/` imports from it, also not as a type, so the product cannot start to depend on
// it unnoticed. Not a ratchet and without a grant: code that becomes part of the product moves out of the folder in
// the change that wires it.
//
// Usage: node scripts/check-experimental-isolation.mjs [--src <dir>]
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "./check-import-cycles.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPERIMENTAL = "experimental/";

function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--src");
  const srcDir = resolve(REPO_ROOT, at < 0 ? "src" : argv[at + 1]);
  const { refs } = buildGraph(srcDir);

  const violations = [];
  for (const [from, fileRefs] of refs) {
    if (from.startsWith(EXPERIMENTAL)) continue;
    for (const { specifier, typeOnly } of fileRefs) {
      if (!specifier?.startsWith(".")) continue;
      const target = normalize(join(dirname(from), specifier))
        .split("\\")
        .join("/");
      if (target.startsWith(EXPERIMENTAL)) violations.push(`${from} -> ${target}${typeOnly ? " (type-only)" : ""}`);
    }
  }

  if (violations.length > 0) {
    console.error(
      `experimental-isolation gate: FAILED — ${violations.length} import(s) of src/experimental/ from outside it:\n` +
        violations.map((line) => `    ${line}`).join("\n") +
        "\nCode under src/experimental/ is not part of the product. Move what the product needs to its real home " +
        "in the change that wires it (src/experimental/README.md).",
    );
    process.exit(1);
  }
  console.log(`experimental-isolation gate: OK — ${refs.size} modules, none outside src/experimental/ imports it.`);
}

main();
