#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8759) Compile the realm libraries of a test262 run once, before its workers start with `TEST262_REALM_LIBRARY=compiled`.
 * A worker cannot: the build takes longer than the runner allows for a whole file. Any failure ends with exit code 1. A
 * run without the library would report every file that needs it as a regression.
 *
 * Usage: node --max-old-space-size=6144 --stack-size=4000 scripts/prewarm-test262-realm-library.mjs
 */

import {
  compileRealmLibrary,
  decodeLibrary,
  setPreparedValidation,
  TEMPORAL_LIBRARY,
  wholeIntlLibraryText,
} from "./compiler-bundle.mjs";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";
import { buildRealmLibraryOnce, realmLibraryPath } from "./test262-realm-library.mjs";

/** `library` without code, for the library itself: its text names its own globals, which would bring them a second time. */
const holding = (library) => ({ library, kind: "source", text: "export {};\n" });

setPreparedValidation(false);
for (const { library, text } of await wholeRealmLibraries({ TEMPORAL_LIBRARY, wholeIntlLibraryText })) {
  const path = realmLibraryPath(library.name, text);
  const built = await buildRealmLibraryOnce(
    path,
    () => compileRealmLibrary(text, { besideLinear: true, realmLibraries: [holding(library)] }),
    decodeLibrary,
  );
  console.log(`realm library ${library.name}: ${built ? "built" : "found"}, ${path}`);
}
