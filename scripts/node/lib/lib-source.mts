// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Node's `lib/` from a checkout, and js2's part of Node from `runtime/`. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { LibraryFiles } from "../../../src/node/library/library-file.ts";

import { idnaBinding } from "./idna.mts";
import { rootsBinding } from "./root-certificates.mts";
import { stdlibBinding, stdlibBindings } from "./stdlib-bindings.mts";

export { COMPUTED_SPECIFIER, type LibraryFile, libraryFacts } from "../../../src/node/library/library-file.ts";

const ROOTS = "tls/bundled-roots";
const RUNTIME = fileURLToPath(new URL("runtime/", import.meta.url));
const WASI = fileURLToPath(new URL("../../wasi/node/", import.meta.url));

/** Keep the virtual binding names independent of the two source directories. */
const runtimePath = (name: string) =>
  name.startsWith("wasi/") ? join(WASI, name.slice("wasi/".length)) : join(RUNTIME, name);

const read = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

const scripts = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".js"))
    .map((path) => path.slice(0, -".js".length))
    .sort();

/** One value for the texts js2 has in place of a file of `lib/`. */
export function standInsHash(): string {
  const directory = join(RUNTIME, "lib");
  const hash = createHash("sha256");
  for (const id of scripts(directory)) hash.update(`${id}\n${read(join(directory, `${id}.js`))}\n`);
  return hash.digest("hex");
}

export class NodeLibrary extends LibraryFiles {
  constructor(readonly checkout: string) {
    super();
  }

  protected text(id: string, standIn: boolean): string | undefined {
    // Node bundles minimatch under deps/ and exposes it to its loader as an internal module.
    if (!standIn && id === "internal/deps/minimatch/index") return read(join(this.checkout, "deps/minimatch/index.js"));
    return read(join(standIn ? join(RUNTIME, "lib") : join(this.checkout, "lib"), `${id}.js`));
  }

  runtime(name: string): string | undefined {
    if (name === "bindings/idna") return idnaBinding();
    if (name === `bindings/${ROOTS}`) return rootsBinding(this.checkout);
    return read(runtimePath(`${name}.js`)) ?? stdlibBinding(name);
  }

  bindingNames(): string[] {
    return [...scripts(join(RUNTIME, "bindings")), "idna", ROOTS, ...stdlibBindings()];
  }

  /** The parts of js2 in the directory `path`. */
  partsIn(path: string): string[] {
    return scripts(runtimePath(path)).map((name) => path + name);
  }

  ids(): string[] {
    return scripts(join(this.checkout, "lib"));
  }

  primordialsSource(): string {
    return this.text("internal/per_context/primordials", false)!;
  }
}
