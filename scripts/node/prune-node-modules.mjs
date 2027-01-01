#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Reduce an installed node_modules (pnpm layout) to the named packages and everything they depend on:
//   node scripts/node/prune-node-modules.mjs <package>...
// The test262 runners cache the result. The full install is 1.6 GB, and most of its restore time goes to programs
// they never start (Deno, Bun, the playground's editor).
import { existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** Every package link in a node_modules folder, scoped packages included. */
function packageLinks(dir) {
  return readdirSync(dir)
    .filter((name) => !name.startsWith("."))
    .flatMap((name) => (name.startsWith("@") ? readdirSync(join(dir, name)).map((sub) => join(name, sub)) : [name]))
    .map((name) => join(dir, name));
}

/** The folders of `<root>/node_modules/.pnpm` that `packages` need. */
export function requiredStoreEntries(root, packages) {
  const store = join(realpathSync(root), "node_modules", ".pnpm");
  const required = new Set();
  const pending = packages.map((name) => join(root, "node_modules", name));
  for (let link = pending.pop(); link !== undefined; link = pending.pop()) {
    const entry = realpathSync(link)
      .slice(store.length + 1)
      .split(sep)[0];
    if (required.has(entry)) continue;
    required.add(entry);
    pending.push(...packageLinks(join(store, entry, "node_modules")).filter(existsSync));
  }
  return required;
}

export function pruneNodeModules(root, packages) {
  const modules = join(root, "node_modules");
  const store = join(modules, ".pnpm");
  const required = requiredStoreEntries(root, packages);
  const remove = (path) => rmSync(path, { recursive: true, force: true });
  for (const entry of readdirSync(store)) {
    if (entry !== "node_modules" && entry !== "lock.yaml" && !required.has(entry)) remove(join(store, entry));
  }
  // Links into a removed folder would resolve to nothing; drop them, so a missing package reads as "not found".
  for (const link of [...packageLinks(modules), ...packageLinks(join(store, "node_modules"))]) {
    if (!existsSync(link)) remove(link);
  }
  return required;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const packages = process.argv.slice(2);
  if (packages.length === 0) throw new Error("usage: prune-node-modules.mjs <package>...");
  const kept = pruneNodeModules(process.cwd(), packages);
  console.log(`node_modules reduced to ${kept.size} packages for: ${packages.join(", ")}`);
}
