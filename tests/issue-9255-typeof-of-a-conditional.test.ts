// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9255) `typeof` of a value that starts as one of two kinds, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const BODIES = {
  textOrNumber: `const s = f ? "in" : 1; return typeof s;`,
  numberOrText: `const s = f ? 1 : "in"; return typeof s;`,
  booleanOrText: `const s = f ? true : "in"; return typeof s;`,
  written: `return typeof (f ? "in" : 1);`,
  compared: `const s = f ? "in" : 1; return typeof s === "string" ? "text" : "other";`,
  replacedByAThirdKind: `let s = f ? 1 : "in"; if (f > 1) s = true; return typeof s;`,
  replacedByAnObject: `let s = f ? 1 : "in"; if (f > 1) s = {}; return typeof s;`,
  replacedInsideAFunction: `let s = f ? 1 : "in"; const set = () => { s = undefined; }; if (f > 1) set(); return typeof s;`,
};

it("#9255 gives Node's kinds", async () => {
  const functions = Object.entries(BODIES).map(([name, body]) => `function ${name}(f) { ${body} }`);
  // A text, so that the program does not hold the console library.
  const calls = Object.keys(BODIES).map((name) => `console.log("${name} " + ${name}(i));`);
  await modulesPrintAsNode({
    "entry.mjs": `${functions.join("\n")}\nfor (let i = 0; i < 4; i++) { ${calls.join(" ")} }`,
  });
});
