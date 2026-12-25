// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Node's `lib/` from a checkout, and js2's part of Node from `runtime/`. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { LibraryFiles } from "../../src/node-library/library-file.ts";

export { COMPUTED_SPECIFIER, type LibraryFile, libraryFacts } from "../../src/node-library/library-file.ts";

const RUNTIME = fileURLToPath(new URL("runtime/", import.meta.url));

const read = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

const scripts = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".js"))
    .map((path) => path.slice(0, -".js".length))
    .sort();

export class NodeLibrary extends LibraryFiles {
  constructor(readonly checkout: string) {
    super();
  }

  protected text(id: string, standIn: boolean): string | undefined {
    return read(join(standIn ? join(RUNTIME, "lib") : join(this.checkout, "lib"), `${id}.js`));
  }

  runtime(name: string): string | undefined {
    return read(join(RUNTIME, `${name}.js`));
  }

  bindingNames(): string[] {
    return scripts(join(RUNTIME, "bindings"));
  }

  ids(): string[] {
    return scripts(join(this.checkout, "lib"));
  }

  primordialsSource(): string {
    return this.text("internal/per_context/primordials", false)!;
  }
}
