// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file>: a file that ends in .mjs is a module, any other a script

import { readFileSync, writeFileSync } from "node:fs";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";

const [input, output] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
