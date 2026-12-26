#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9580) Compile the libraries that ship with the command line into `dist/libraries`, after `pnpm run build` has made
 * the rest of `dist`. A library is only good for the compiler that made it, so nothing else may write them there.
 *
 * Usage: pnpm run build:compiled-libraries (Node's library, #9294, takes 6 minutes and 10 GB of memory)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { shippedLibraryFile } from "../src/cli-library-store.js";
import { WHOLE_CONSOLE } from "../src/compiler/console-library.js";
import { nodeImage } from "../src/compiler/node-image.js";
import { compileForStore } from "../src/ir-option/compiled-library-store.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const DIST = join(import.meta.dirname, "../dist");

setPreparedValidation(false);
for (const [name, text] of [
  ["console", WHOLE_CONSOLE],
  ["node", nodeImage().text],
] as const) {
  const compiled = await compileForStore(text);
  const shipped = brotliCompressSync(compiled, { params: { [constants.BROTLI_PARAM_LGWIN]: 24 } });
  const file = join(DIST, shippedLibraryFile(text));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, shipped);
  console.log(`${name} library: ${compiled.length} bytes, ${shipped.length} in ${file}`);
}
