// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file> [name]: a file that ends in .mjs is a module, any other a script. The
// name is that of the realm library that the source is.

import { readFileSync, writeFileSync } from "node:fs";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";

const [input, output, libraryName] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    libraryName,
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
