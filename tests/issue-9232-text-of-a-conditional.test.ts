// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9232) A local that starts as one of several texts (or as `undefined`) and is stored into later, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const BODIES = {
  appended: `let s = f ? "in" : "out"; if (f > 1) s += "!"; return s;`,
  appendedInALoop: `let s = f === 0 ? "a" : f === 1 ? "b" : ""; for (let i = 0; i < f; i++) s += i; return s;`,
  replaced: `let s = f ? "in" : "out"; if (f > 1) s = s + "!" + s.length; return s;`,
  replacedByANumber: `let s = f ? "in" : "out"; if (f > 1) s = f; return typeof s + s;`,
  textOrUndefined: `let s = f ? "in" : undefined; if (f > 1) s += "!"; return String(s);`,
  changedByAFunctionInside: `let s = f ? "in" : "out"; const add = () => { s += "!"; }; add(); return s;`,
};

it("#9232 gives Node's texts", async () => {
  const functions = Object.entries(BODIES).map(([name, body]) => `function ${name}(f) { ${body} }`);
  // A text, so that the program does not hold the console library.
  const calls = Object.keys(BODIES).map((name) => `console.log("${name} " + ${name}(i));`);
  await modulesPrintAsNode({
    "entry.mjs": `${functions.join("\n")}\nfor (let i = 0; i < 4; i++) { ${calls.join(" ")} }`,
  });
});
