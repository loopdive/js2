#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9413) Whether a worker with `TEST262_REALM_LIBRARY=compiled` would find each realm library here, compiled by this
 * checkout's compiler bundle and undamaged. Exit code 1 if not: such a run would fail every file that needs one.
 */

import * as compiler from "./compiler-bundle.mjs";
import { compiledTest262Libraries } from "./test262-realm-libraries.mjs";
import { compiledSupplies } from "./test262-realm-library.mjs";

for (const supply of compiledSupplies(compiledTest262Libraries(compiler), compiler.decodeLibrary)) supply.load();
