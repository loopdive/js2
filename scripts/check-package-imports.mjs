#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/check-package-imports.mjs — holds the imports between this repository's packages to their manifests
// (#10820).
//
// A package is a folder with a `package.json` and a link in `packages/node_modules/`. Its manifest says which packages
// it uses (`dependencies`) and which of its modules others may use (`exports`). This check reads every import in every
// package's sources and fails on one that
//
//   - goes to a package that the importer's manifest does not list,
//   - goes to a module that its package does not export,
//   - reaches into another package by a path although the importer can name it, or
//   - leaves a package below `packages/` for a file that is in no package.
//
// What is still in `src/` is a package too. Its files import a package's file by its path, because a name resolves
// below `packages/` only (`canNamePackages`).

import { readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { references } from "./check-compiler-boundaries.mjs";
import { listSources } from "./lib/sources.mjs";
import {
  canNamePackages,
  exportsModule,
  packageOf,
  pathOfModule,
  workspacePackages,
} from "./lib/workspace-packages.mjs";

/** Every import that the manifests do not allow, as `file:line: what is wrong with it`. */
export function packageImportFaults(repoRoot) {
  const packages = workspacePackages(repoRoot);
  const faults = [];
  for (const path of listSources(repoRoot)) {
    const from = packageOf(packages, path);
    if (!from) continue;
    const file = ts.createSourceFile(path, readFileSync(join(repoRoot, path), "utf8"), ts.ScriptTarget.Latest, true);
    for (const { specifier, line } of references(file, {})) {
      const named = specifier && pathOfModule(packages, specifier);
      const module = named ?? (specifier?.startsWith(".") ? posix.join(posix.dirname(path), specifier) : undefined);
      const to = module && packageOf(packages, module);
      if (!module || to === from) continue;
      const fault = !to
        ? canNamePackages(path) && `leaves its package for ${module}, which is in no package`
        : !from.dependencies.includes(to.name)
          ? `imports ${to.name}, which ${from.folder}/package.json does not list`
          : !exportsModule(to, posix.relative(to.modules, module))
            ? `imports ${specifier}, which ${to.name} does not export`
            : canNamePackages(path) && !named && `reaches into ${to.name} by a path: name the package`;
      if (fault) faults.push(`${path}:${line}: ${fault}`);
    }
  }
  return faults;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const faults = packageImportFaults(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  for (const fault of faults) console.error(fault);
  if (faults.length) {
    console.error(`check:package-imports FAILED: ${faults.length} import(s) that the packages' manifests do not allow`);
    process.exit(1);
  }
  console.log("check:package-imports OK: every import between packages is one that their manifests allow");
}
