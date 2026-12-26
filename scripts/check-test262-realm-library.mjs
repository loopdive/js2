#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9413) Whether a worker with `TEST262_REALM_LIBRARY=compiled` would find each realm library here, compiled by this
 * checkout's compiler bundle and undamaged. Exit code 1 if not: such a run would fail every file that needs one.
 */

import { decodeLibrary, TEMPORAL_LIBRARY, wholeIntlLibraryText } from "./compiler-bundle.mjs";
import { wholeRealmLibraries } from "./test262-whole-library.mjs";
import { compiledSupplies } from "./test262-realm-library.mjs";

for (const supply of compiledSupplies(
  await wholeRealmLibraries({ TEMPORAL_LIBRARY, wholeIntlLibraryText }),
  decodeLibrary,
))
  supply.load();
