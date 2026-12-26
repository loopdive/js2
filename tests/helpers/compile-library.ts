// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file> [host] [library...]: a file that ends in .mjs is a module, any other a script. With
// `host`, programs on the library may ask theirs for the time. The source has the code of the libraries of js2 with these names.

import { readFileSync, writeFileSync } from "node:fs";
import { heldLibraries } from "../../src/compiler/global-libraries.js";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";

const [input, output, host, ...holds] = process.argv.slice(2);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    hostServices: host === "host",
    realmLibraries: heldLibraries(holds),
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
