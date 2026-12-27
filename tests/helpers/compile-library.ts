// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file> [host] [linear]: a file that ends in .mjs is a module, any other a
// script. With `host`, programs on the library may ask theirs for the time; with `linear`, they can be for linear memory.

import { readFileSync, writeFileSync } from "node:fs";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";

const [input, output, ...uses] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    hostServices: uses.includes("host"),
    besideLinear: uses.includes("linear"),
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
