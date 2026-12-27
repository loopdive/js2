// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10034: a `var` that one clause of a `switch` declares is undefined in a later clause that runs without it. */
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const ROWS: readonly (readonly [string, string])[] = [
  ["a reference in a later clause", "switch (x) { case 2: var y = x; case 3: return y; } return 7;"],
  ["an object", "switch (x) { case 2: var y = { a: 1 }; case 3: return JSON.stringify(y); } return 7;"],
  ["a store in a later clause", `switch (x) { case 2: var y = "s"; case 3: return y; default: y = "d"; } return y;`],
  [
    "several names and `break`",
    "switch (x) { case 2: var y = [1], z = 4; break; case 3: z = 5; case 4: return [y, z]; } return [y, z];",
  ],
  ["a pattern in `default`", "switch (x) { default: var { q, r } = { q: 1, r: x }; case 3: return [q, r]; }"],
  [
    "a loop around it",
    "for (var i = 0; i < 3; i++) switch (i + x) { case 1: var k = i + 10; break; case 2: put(k); k++; } return k;",
  ],
  ["a block in a clause", "switch (x) { case 1: { var n = 1; } case 2: return typeof n; }"],
  [
    "a label around it",
    "L: switch (x) { case 1: if (x) break L; var w = 1; case 2: put(w); default: put(w); } return w;",
  ],
  ["a closure", "switch (x) { case 1: var v = x; case 2: return (function () { return v; })(); }"],
  ["an update in a later clause", "switch (x) { case 1: var n = 1; case 2: n++; case 3: n += 1; } return n;"],
  [
    "`try` and `finally`",
    "try { switch (x) { case 1: var v = x; case 2: return v; } } finally { put(typeof v); } return 7;",
  ],
  ["a call of the function itself", "switch (x) { case 1: var v = f(2); case 2: return [v, x]; case 3: return f(1); }"],
  [
    "a `let`, which a later clause cannot read",
    "switch (x) { case 1: let m = 5; case 2: try { return m; } catch (e) { return e.name; } }",
  ],
];

describe("#10034 a `var` of a skipped clause", () => {
  it.each(ROWS)(
    "%s",
    (_, body) =>
      agreesWithNode(
        `var out = ""; function put(v) { out += String(v) + ";"; }
function f(x) { ${body} }
for (var x = -1; x < 6; x++) put(f(x));`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    300_000,
  );
});
