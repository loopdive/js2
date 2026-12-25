// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9267) Names a `var` pattern binds, used by a function declaration, before the pattern or outside its block.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const BODIES = {
  calledInside: `var { mk: make, twice } = factory; return g(i); function g(a) { return make(a) + twice(a); }`,
  readInside: `var { five } = factory; function g(a) { return five + a; } return g(i);`,
  literalSource: `var { a, b } = { a: i, b: "x" }; function g() { return a + b + typeof a; } b += "y"; return g();`,
  readBefore: `const early = g(); var { a, c: { b = 4 } } = { a: i, c: {} }; function g() { return typeof a + b; } return early + g();`,
  outsideItsBlock: `if (i) { var [a, ...rest] = [i, 2, 3]; } return a + "/" + rest;`,
  declaredTwice: `var { a } = { a: i }; var { a } = { a: i + 1 }; function g() { return a; } return g();`,
  loopHead: `for (var { a } = { a: i }; a < 4; a++); return a;`,
  defaultAndComputedKey: `let n = i; var { a = () => n, [n]: z } = [7, 8, 9]; function g() { n++; return a() + z; } return g() + g();`,
  defaultReadsALaterLeaf: `var { a = typeof b, b } = { b: i }; function g() { return a + b; } return g();`,
};

/** Patterns outside of any function: a `let` or `const` keeps its own rules. */
const TOP_LEVEL = `
let out = "";
{ const read = () => a; const { a } = { a: 1 }; out += read(); }
{ const sum = () => a + b; let { a, b } = { a: 1, b: 2 }; a++; out += sum(); }
for (let k = 0; k < 2; k++) { const sum = () => p + q; const [p, q] = [k, 5]; out += sum(); }
{ var { c } = { c: 7 }; } function readC() { return c; } out += readC();
console.log("top " + out);`;

it("#9267 gives Node's values", async () => {
  const functions = Object.entries(BODIES).map(([name, body]) => `function ${name}(i) { ${body} }`);
  const calls = Object.keys(BODIES).map((name) => `console.log("${name} " + ${name}(i));`);
  await modulesPrintAsNode({
    "entry.mjs": `const factory = { mk(a) { return a + 1; }, twice: (a) => a * 2, five: 5 };
${functions.join("\n")}
for (let i = 0; i < 3; i++) { ${calls.join(" ")} }
${TOP_LEVEL}`,
  });
});
