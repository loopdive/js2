// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — a script's `var` pattern over a fresh literal, as a statement or as a `for (;;)` head, behind test262's
// own harness: every leaf can be read, stored, returned and added to.

import { describe, it } from "vitest";
import { compileHarnessBody, runModuleInit } from "./helpers/harness-module-init.js";

const PROGRAMS: Record<string, string> = {
  copyToVar: "var [a] = [3];\nvar b = a;\nassert.sameValue(b, 3);",
  readBefore: "var r = a;\nvar { a } = { a: 1 };\nassert.sameValue(r, undefined);\nassert.sameValue(a, 1);",
  readBeforeHead:
    "var r = a;\nfor (var [a] = [1]; ; ) { break; }\nassert.sameValue(r, undefined);\nassert.sameValue(a, 1);",
  compoundInHead: "var s = 0, n = 0;\nfor (var [a] = [4]; n < 3; n++) { s += a; }\nassert.sameValue(s, 12);",
  returnRead: "var { a } = { a: 5 };\nfunction g() { return a; }\nassert.sameValue(g(), 5);",
  returnReadNoCaller: "var { a } = { a: 5 };\nfunction g() { return a; }",
  compoundLocal: "var { a } = { a: 5 };\nfunction m() { var s = 0; s += a; return s; }\nassert.sameValue(m(), 5);",
  booleanLeaf: "var { x } = { x: true };\nassert.sameValue(x, true);",
  additionToVar: "var [a] = [3];\nvar b = a + 1;\nassert.sameValue(b, 4);",
  assignment: "var b = 0;\nvar [a] = [3];\nb = a;\nassert.sameValue(b, 3);",
  stringSlot: 'var [a] = [3];\nvar t = "v" + a;\nassert.sameValue(t, "v3");',
  booleanSlot: "var f = false;\nvar [a] = [3];\nf = a === 3;\nassert.sameValue(f, true);",
  dynamicSlot: "var d;\nvar [a] = [3];\nd = a;\nassert.sameValue(d, 3);",
};

describe("#7106 a script's `var` patterns", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, body) => runModuleInit(await compileHarnessBody(body)));
});
