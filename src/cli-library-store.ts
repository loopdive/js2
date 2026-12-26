// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9580) The library store of the command line: the compiled libraries that ship with it, and a directory for the others.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { openCacheDirectory } from "./cli-cache-directory.js";
import type { LibraryStore } from "./ir-option/compiled-library-store.js";

/** Where the compiled library of `text` ships, below the directory of the command line. */
export const shippedLibraryFile = (text: string): string =>
  join("libraries", `${createHash("sha256").update(text).digest("hex")}.wasm.br`);

/** `beside` is the directory of the command line: a build of the package makes both, so they are from one compiler. */
export function openLibraryStore(cacheDir: string, beside = dirname(fileURLToPath(import.meta.url))): LibraryStore {
  const { read, write } = openCacheDirectory(cacheDir, "libraries");
  return {
    read(text) {
      const shipped = join(beside, shippedLibraryFile(text));
      return existsSync(shipped) ? brotliDecompressSync(readFileSync(shipped)) : read(text);
    },
    write,
  };
}
