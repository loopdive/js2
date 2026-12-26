// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9482 — the Temporal library compiles as a library of its own, the form in which the `js2` executable ships it.
import { expect, it } from "vitest";
import { withoutUnusedFunctions } from "../scripts/lib/temporal-library.mjs";
import { TEMPORAL_LIBRARY } from "../src/compiler/temporal-library.js";
import { storedLibrary } from "./helpers/stored-library.js";

it("leaves out the functions that nothing names, also those only such a function names", () => {
  const used = "function used() { return 1; }\nconst value = used();\n";
  const unused = "function inner() {}\nfunction outer() { inner(); }\n";
  expect(withoutUnusedFunctions(unused + used).trim()).toBe(used.trim());
  expect(withoutUnusedFunctions(used)).toBe(used);
});

it("compiles the library", { timeout: 480_000 }, async () => {
  expect((await storedLibrary(TEMPORAL_LIBRARY.text, "mjs")).length).toBeGreaterThan(0);
});
