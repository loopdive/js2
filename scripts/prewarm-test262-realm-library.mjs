#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8759) Build a realm library for a test262 run once, before its workers start. A worker cannot: the build takes about
 * as long as the runner allows for a whole file. Any failure ends with exit code 1. A run without the library would report
 * every file that needs it as a regression.
 *
 * Usage: node scripts/prewarm-test262-realm-library.mjs <name> <text file>
 *        e.g. temporal .tmp/temporal-library.js
 *
 * Until a compiled library can be stored (#8635) the file holds the library's text.
 */

import { readFileSync } from "node:fs";
import { buildRealmLibraryOnce, readRealmLibrary, realmLibraryPath } from "./test262-realm-library.mjs";

const [name, textFile] = process.argv.slice(2);
if (!name || !textFile) {
  console.error("Usage: node scripts/prewarm-test262-realm-library.mjs <name> <text file>");
  process.exit(2);
}
const text = readFileSync(textFile, "utf8");
const path = realmLibraryPath(name, text);
const built = await buildRealmLibraryOnce(path, () => Buffer.from(text));
console.log(`realm library ${name}: ${built ? "built" : "found"}, ${readRealmLibrary(path).length} bytes, ${path}`);
