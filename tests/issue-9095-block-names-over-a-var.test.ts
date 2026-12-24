// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9095) A function's `var` whose name a block inside it declares lexically, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const FUNCTIONS: Record<string, string> = {
  "a const in the other arm": `(e) => { var n; if (e) { n = 1; } else { const n = 2; e = n; } return [e, n]; }`,
  "an initialized var, read after the block": `(e) => { var n = 5; { let n = e; n++; e = n; } return [e, n]; }`,
  "closures over both": `(e) => { var n = 5; const outer = () => n; let inner; { const n = e; inner = () => n; } n++; return [outer(), inner()]; }`,
  "a class": `(e) => { var n = 5; { class n { static v = 7; } e = n.v; } return [e, n]; }`,
  "loop heads": `(e) => { var n = 5; for (let n = 0; n < 2; n++) e += n; for (const n of [3, 4]) e += n; for (const n in { a: 1 }) e += n; return [e, n]; }`,
  "a pattern": `(e) => { var n = 5; { const { n } = { n: e }; e = n + 1; } return [e, n]; }`,
  "a nested var beside a const": `(e) => { var n = 5; { var n = 6; { const n = 7; e = n; } } return [e, n]; }`,
  "a read before the block's own declaration": `(e) => { var n = 5; try { { e = n; const n = 6; } } catch (error) { e = error.name; } return [e, n]; }`,
};

it.each(Object.entries(FUNCTIONS))("#9095 %s", async (_what, text) => {
  await modulesPrintAsNode({ "entry.mjs": `const f = ${text};\nconsole.log(JSON.stringify([f(0), f(1)]));` });
});
