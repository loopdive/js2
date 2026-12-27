// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file> [host | linear | command]: a file that ends in .mjs is a module, any other a
// script. With `host`, programs on the library may ask theirs for the time; with `linear`, they can be for linear memory;
// with `command`, they are WASI commands.

import { readFileSync, writeFileSync } from "node:fs";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";

const [input, output, use] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    target: use === "command" ? "wasi" : "standalone",
    hostServices: use === "host",
    besideLinear: use === "linear",
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
