// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9260) What a function inside sees of a variable that the function around it writes somewhere, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const BODIES = {
  declaredAgain: `var a = i; const read = () => a; var a = i + 1; return read();`,
  declaredAgainWithoutValue: `var a = i; const read = () => a; var a; return read();`,
  parameterDeclaredAgain: `const read = () => i; var i = 7; return read();`,
  sameNameInAnArrowOfAnArrow: `const cap = (x) => () => { function g() { var x = 5; return x; } return x + g(); }; return cap(i)();`,
  writtenByASibling: `let a = i; const read = () => a; const write = () => { a++; }; write(); return read();`,
  writtenOnlyInside: `let a = i; const next = () => ++a; next(); return next();`,
  sameNameInASibling: `let a = i; const read = () => a; const other = () => { let a = 5; a++; return a; }; return other() + read();`,
  sameNameInABlock: `let a = i; const read = () => a; { let a = 1; a = 2; } return read();`,
  loopHead: `const reads = []; for (let a = 0; a < i; a++) reads.push(() => a); return reads.map((read) => read()).join();`,
  destructured: `let a = i, b = 1; const read = () => a + "," + b; [a, b] = [b, a]; return read();`,
};

it("#9260 gives Node's values", async () => {
  const functions = Object.entries(BODIES).map(([name, body]) => `function ${name}(i) { ${body} }`);
  const calls = Object.keys(BODIES).map((name) => `console.log("${name} " + ${name}(i));`);
  await modulesPrintAsNode({
    "entry.mjs": `${functions.join("\n")}\nfor (let i = 0; i < 3; i++) { ${calls.join(" ")} }`,
  });
});
