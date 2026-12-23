// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file>

import { readFileSync, writeFileSync } from "node:fs";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileLibrary } from "./program-on-library.js";

const [input, output] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(output!, await compileLibrary(readFileSync(input!, "utf8")));
