#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9694) Compiles what `js2` carries compiled into a folder, each library in a process of its own: they run side by side,
 * and what the compiler remembers of them does not get into the executable, where every start would load it.
 *
 * Usage: node --max-old-space-size=6144 --stack-size=4000 --import tsx scripts/compile-executable-libraries.mjs <folder> [name]
 */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { wholeIntlLibraryText } from "../src/compiler/intl-library.ts";
import { TEMPORAL_LIBRARY } from "../src/compiler/temporal-library.ts";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.ts";
import { compileRealmLibrary } from "../src/test262/compile-realm-library.ts";
import { EXECUTABLE_IMAGES, EXECUTABLE_LIBRARY } from "./lib/executable-libraries.mjs";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";

const [folder, only] = process.argv.slice(2);
const names = [...Object.keys(EXECUTABLE_IMAGES), EXECUTABLE_LIBRARY.name];

async function textOf(name) {
  if (name !== EXECUTABLE_LIBRARY.name) return EXECUTABLE_IMAGES[name].text;
  const [{ text }] = await wholeRealmLibraries({ TEMPORAL_LIBRARY, wholeIntlLibraryText });
  return text;
}

if (only) {
  setPreparedValidation(false);
  writeFileSync(join(folder, only), await compileRealmLibrary(await textOf(only)));
} else {
  mkdirSync(folder, { recursive: true });
  const command = [...process.execArgv, fileURLToPath(import.meta.url), folder];
  await Promise.all(names.map((name) => promisify(execFile)(process.execPath, [...command, name])));
}
