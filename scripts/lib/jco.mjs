// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Where the installed `@bytecodealliance/jco` is, which bundles `wasm-tools` and the Preview-1 adapters.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the installed `@bytecodealliance/jco` package programmatically.
 *
 * jco ships as a *transitive* dependency (via `componentize-js`) with no
 * top-level `node_modules/@bytecodealliance/jco` symlink and an `exports` map
 * that forbids the `./package.json` subpath, so `require.resolve(...)` does not
 * find it. We instead walk up from `startDir` looking for either a hoisted
 * layout or the pnpm virtual store (`node_modules/.pnpm/@bytecodealliance+jco@*`).
 *
 * @param {string} [startDir] directory to begin the upward search (default: this file's dir)
 * @returns {{ cli: string, api: string, adapterCommand: string, adapterReactor: string, dir: string } | null}
 */
export function resolveJco(startDir = dirname(fileURLToPath(import.meta.url))) {
  let dir = startDir;
  for (let i = 0; i < 10; i++) {
    // Hoisted / plain layout.
    const plain = join(dir, "node_modules", "@bytecodealliance", "jco");
    if (existsSync(join(plain, "lib", "wasi_snapshot_preview1.command.wasm"))) {
      return jcoPaths(plain);
    }
    // pnpm virtual store.
    const pnpmDir = join(dir, "node_modules", ".pnpm");
    if (existsSync(pnpmDir)) {
      const entries = readdirSync(pnpmDir)
        .filter((e) => e.startsWith("@bytecodealliance+jco@"))
        .sort()
        .reverse(); // prefer the highest version directory
      for (const e of entries) {
        const base = join(pnpmDir, e, "node_modules", "@bytecodealliance", "jco");
        if (existsSync(join(base, "lib", "wasi_snapshot_preview1.command.wasm"))) {
          return jcoPaths(base);
        }
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function jcoPaths(base) {
  return {
    dir: base,
    cli: join(base, "src", "jco.js"),
    api: join(base, "src", "api.js"),
    adapterCommand: join(base, "lib", "wasi_snapshot_preview1.command.wasm"),
    adapterReactor: join(base, "lib", "wasi_snapshot_preview1.reactor.wasm"),
  };
}
