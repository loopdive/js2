// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// compile-library.ts <source file> <output file> <uses>: a file that ends in .mjs is a module, any other a script. The uses
// are the JSON of `LibraryUses` (stored-library.ts).

import { readFileSync, writeFileSync } from "node:fs";
import { heldLibraries } from "../../src/compiler/global-libraries.js";
import { setPreparedValidation } from "../../src/shared/contracts/prepared-validation.js";
import { compileRealmLibrary } from "../../src/test262/compile-realm-library.js";
import type { LibraryUses } from "./stored-library.js";

const [input, output, uses] = process.argv.slice(2);
const { asksHost, besideLinear, isForCommands, holds = [] }: LibraryUses = JSON.parse(uses!);
setPreparedValidation(false);
writeFileSync(
  output!,
  await compileRealmLibrary(readFileSync(input!, "utf8"), {
    fileName: "test.js",
    target: isForCommands ? "wasi" : "standalone",
    hostServices: asksHost,
    besideLinear,
    realmLibraries: heldLibraries(holds),
    scriptGoal: !input!.endsWith(".mjs"),
  }),
);
